"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { install, call } = require("./redis-mock");

const mock = install();
const store = require("../api/_lib/store");
const fin = require("../api/_lib/finance");
const rev = require("../api/_lib/finance-revenue");
const finApi = require("../api/admin/finance");
const crmLib = require("../api/_lib/crm");
const pipeline = require("../api/_lib/crm-pipeline");
const commercial = require("../api/_lib/finance-commercial");

// Stripe is faked: requests to api.stripe.com get these pages, anything
// else goes to the Redis mock. Only GETs are allowed: the import never
// writes to Stripe.
const redisFetch = global.fetch;
let stripeTxns = [];
let stripeStatus = 200;
const stripeCalls = [];
global.fetch = async (url, opts) => {
  if (String(url).startsWith("https://api.stripe.com/")) {
    stripeCalls.push({ url: String(url), method: (opts && opts.method) || "GET", auth: opts.headers.Authorization });
    if (stripeStatus !== 200) return { ok: false, status: stripeStatus, json: async () => ({ error: {} }) };
    const q = new URL(url).searchParams;
    const gte = Number(q.get("created[gte]") || 0);
    const data = stripeTxns.filter((t) => t.created >= gte).sort((a, b) => b.created - a.created);
    return { ok: true, status: 200, json: async () => ({ object: "list", data, has_more: false }) };
  }
  return redisFetch(url, opts);
};

const T0 = Math.floor(Date.parse("2026-12-10T15:00:00Z") / 1000);
function charge(id, amount, fee, created, extra) {
  const ch = Object.assign({ id: "ch_" + id, object: "charge", description: "Pago", metadata: {}, billing_details: { email: null, name: "Cliente" }, receipt_email: null }, extra || {});
  return { id: "txn_" + id, object: "balance_transaction", type: "charge", amount, fee, net: amount - fee, currency: "usd", created, source: ch };
}
function refund(id, chId, amount, created) {
  return { id: "txn_" + id, object: "balance_transaction", type: "refund", amount: -amount, fee: 0, net: -amount, currency: "usd", created,
    source: { id: "re_" + id, object: "refund", charge: { id: chId, object: "charge", metadata: {}, billing_details: {} } } };
}

async function staff(username, role, finance) {
  await store.saveUser(username, { username, role, passwordHash: "x", disabled: false, finance });
  await store.createSession("tok-" + username, { username, role }, 3600);
  return "mg_admin_session=tok-" + username;
}

async function wonDeal(name, value, email) {
  const c = await crmLib.createManualContact({ name, company: name + " SRL", email }, "randy");
  return (await pipeline.createOpp(c.contact.id, { title: name, stage: "ganado", value, currency: "USD" }, "randy")).opp;
}

test.beforeEach(() => {
  mock.reset();
  stripeTxns = [];
  stripeStatus = 200;
  stripeCalls.length = 0;
  process.env.STRIPE_RESTRICTED_KEY = "rk_test_fake";
  process.env.VERCEL_ENV = "preview";
});

test("without a key nothing is called; a live key is refused outside Production", async () => {
  const randy = await staff("randy", "owner");
  delete process.env.STRIPE_RESTRICTED_KEY;
  let r = await call(finApi, { method: "POST", query: { r: "stripe" }, body: { action: "sync", from: "2026-12-01" }, cookie: randy });
  assert.equal(r.status, 503);
  process.env.STRIPE_RESTRICTED_KEY = "rk_live_fake";
  r = await call(finApi, { method: "POST", query: { r: "stripe" }, body: { action: "sync", from: "2026-12-01" }, cookie: randy });
  assert.equal(r.status, 403);
  assert.equal(r.data.error, "live_key_outside_production");
  assert.equal(stripeCalls.length, 0);
  const g = await call(finApi, { query: { r: "stripe" }, cookie: randy });
  assert.equal(g.data.status.blocked, "live_key_outside_production");
  assert.ok(!JSON.stringify(g.data).includes("rk_live_fake"), "the key never reaches the browser");
});

test("payments are matched by metadata or email, fees become expenses, and a second sync adds nothing", async () => {
  const randy = await staff("randy", "owner");
  const a = await wonDeal("Alfa", 2400, "alfa@ejemplo.test");
  const b = await wonDeal("Beta", 1000, "beta@ejemplo.test");
  const t = await commercial.setTerms(b.id, { price: "1000", discountType: "monto", discount: "0", downPayment: "0", condition: "contra_entrega", clientNumber: "007" }, b.version, "randy");
  assert.ok(!t.error, JSON.stringify(t.error));
  stripeTxns = [
    charge("a1", 100000, 3230, T0, { metadata: { opp_id: a.id } }),
    charge("b1", 40000, 1190, T0 + 60, { metadata: { client_no: "007" } }),
    charge("a2", 140000, 4090, T0 + 120, { billing_details: { email: "ALFA@ejemplo.test", name: "Alfa" } }),
    charge("x1", 5000, 175, T0 + 180, { billing_details: { email: "desconocido@ejemplo.test" } }),
    { id: "txn_po", type: "payout", amount: -100000, fee: 0, net: -100000, currency: "usd", created: T0 + 200, source: { id: "po_1", object: "payout" } },
  ];
  const r = await call(finApi, { method: "POST", query: { r: "stripe" }, body: { action: "sync", from: "2026-12-01" }, cookie: randy });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.counts, { imported: 4, recorded: 3, pending: 1, fees: 4, skipped: 1 });
  assert.ok(stripeCalls.every((c) => c.method === "GET" && c.auth === "Bearer rk_test_fake"));

  const pa = (await rev.paymentsForOpp(a.id)).sort((x, y) => x.amountUsdCents - y.amountUsdCents);
  assert.deepEqual(pa.map((p) => [p.type, p.amountUsdCents, p.method, p.reference, p.date]),
    [["anticipo", 100000, "stripe", "ch_a1", "2026-12-10"], ["final", 140000, "stripe", "ch_a2", "2026-12-10"]]);
  assert.equal((await pipeline.getOpp(a.id)).payment.status, "pagado");
  assert.equal((await pipeline.getOpp(b.id)).payment.status, "parcial");
  assert.equal((await pipeline.getOpp(a.id)).stage, "ganado", "the sales stage is untouched");

  const exps = await fin.listExpensesInMonth("2026-12");
  assert.equal(exps.length, 4);
  assert.equal(exps.reduce((s, e) => s + e.amountUsdCents, 0), 3230 + 1190 + 4090 + 175);
  assert.ok(exps.every((e) => e.vendor === "Stripe" && e.status === "pagado" && e.kind === "variable"));

  const again = await call(finApi, { method: "POST", query: { r: "stripe" }, body: { action: "sync", from: "2026-12-01" }, cookie: randy });
  assert.equal(again.data.counts.imported, 0);
  assert.equal((await rev.paymentsForOpp(a.id)).length, 2);
  assert.equal((await fin.listExpensesInMonth("2026-12")).length, 4);

  const ov = await call(finApi, { query: { r: "stripe" }, cookie: randy });
  assert.equal(ov.data.pending.length, 1);
  assert.equal(ov.data.pending[0].txnId, "txn_x1");
  assert.equal(ov.data.pending[0].reason, "no_match");
});

test("an unmatched payment is assigned by hand; its refund follows it; the balance is respected", async () => {
  const randy = await staff("randy", "owner");
  const sere = await staff("seretusol", "manager");
  const vend = await staff("vendedor", "sales");
  const a = await wonDeal("Gamma", 500, "gamma@ejemplo.test");
  stripeTxns = [charge("g1", 30000, 900, T0), refund("g1r", "ch_g1", 10000, T0 + 600)];
  await call(finApi, { method: "POST", query: { r: "stripe" }, body: { action: "sync", from: "2026-12-01" }, cookie: sere });
  let ov = (await call(finApi, { query: { r: "stripe" }, cookie: sere })).data;
  assert.equal(ov.pending.length, 2);
  assert.equal(ov.pending.find((i) => i.kind === "refund").reason, "original_not_assigned");

  assert.equal((await call(finApi, { method: "POST", query: { r: "stripe" }, body: { action: "assign", txnId: "txn_g1", oppId: a.id }, cookie: vend })).status, 403);
  const tooMuch = await wonDeal("Delta", 100, "delta@ejemplo.test");
  const over = await call(finApi, { method: "POST", query: { r: "stripe" }, body: { action: "assign", txnId: "txn_g1", oppId: tooMuch.id }, cookie: sere });
  assert.equal(over.data.error, "exceeds_balance");

  const ok = await call(finApi, { method: "POST", query: { r: "stripe" }, body: { action: "assign", txnId: "txn_g1", oppId: a.id }, cookie: sere });
  assert.equal(ok.status, 200);
  const pays = await rev.paymentsForOpp(a.id);
  assert.deepEqual(pays.map((p) => p.type).sort(), ["anticipo", "reembolso"]);
  assert.equal(await rev.collectedForOpp(a.id), 20000);
  ov = (await call(finApi, { query: { r: "stripe" }, cookie: randy })).data;
  assert.equal(ov.pending.length, 0);
  // Assigned items stay listed as history, with the deal they went to.
  assert.equal(ov.recorded.length, 2);
  assert.ok(ov.recorded.every((i) => i.oppId === a.id && i.dealLabel));
  const again = await call(finApi, { method: "POST", query: { r: "stripe" }, body: { action: "assign", txnId: "txn_g1", oppId: a.id }, cookie: sere });
  assert.equal(again.status, 409);
});

test("a Stripe error is reported, not swallowed, and nothing is half-imported", async () => {
  const randy = await staff("randy", "owner");
  stripeStatus = 403;
  const r = await call(finApi, { method: "POST", query: { r: "stripe" }, body: { action: "sync", from: "2026-12-01" }, cookie: randy });
  assert.equal(r.data.error, "stripe_permission_missing");
  const ov = (await call(finApi, { query: { r: "stripe" }, cookie: randy })).data;
  assert.equal(ov.state.lastError, "stripe_permission_missing");
  assert.equal(ov.recent.length, 0);
});

test("the first import starts at the chosen day, and a payment already recorded by hand is not doubled", async () => {
  const randy = await staff("randy", "owner");
  const a = await wonDeal("Epsilon", 2400, "eps@ejemplo.test");
  const manual = await rev.createPayment({ oppId: a.id, type: "anticipo", amount: "1000", currency: "USD", date: "2026-12-10", method: "transferencia" }, "randy");
  assert.ok(!manual.error);
  stripeTxns = [
    charge("old", 50000, 1500, T0 - 40 * 86400, { metadata: { opp_id: a.id } }),
    charge("e1", 100000, 3230, T0, { metadata: { opp_id: a.id } }),
  ];
  const r = await call(finApi, { method: "POST", query: { r: "stripe" }, body: { action: "sync", from: "2026-12-01" }, cookie: randy });
  assert.equal(r.data.counts.imported, 1, "history before the chosen day is left out");
  assert.equal(r.data.counts.pending, 1);
  const ov = (await call(finApi, { query: { r: "stripe" }, cookie: randy })).data;
  assert.equal(ov.pending[0].reason, "possible_duplicate");
  assert.equal(ov.pending[0].suggestedOppId, a.id);
  assert.equal(await rev.collectedForOpp(a.id), 100000, "still only the manual payment");
  const ig = await call(finApi, { method: "POST", query: { r: "stripe" }, body: { action: "ignore", txnId: "txn_e1" }, cookie: randy });
  assert.equal(ig.data.item.status, "ignorado");
});

test("a payment set aside by mistake can be restored and is matched again", async () => {
  const randy = await staff("randy", "owner");
  const a = await wonDeal("Zeta", 1000, "zeta@ejemplo.test");
  stripeTxns = [charge("z1", 40000, 1200, T0, { billing_details: { email: "nadie@ejemplo.test" } })];
  await call(finApi, { method: "POST", query: { r: "stripe" }, body: { action: "sync", from: "2026-12-01" }, cookie: randy });
  // Pretend it had matched by metadata: set aside first, then restored.
  await call(finApi, { method: "POST", query: { r: "stripe" }, body: { action: "ignore", txnId: "txn_z1" }, cookie: randy });
  let ov = (await call(finApi, { query: { r: "stripe" }, cookie: randy })).data;
  assert.equal(ov.ignored.length, 1);
  assert.equal(ov.pending.length, 0);
  const again = await call(finApi, { method: "POST", query: { r: "stripe" }, body: { action: "sync" }, cookie: randy });
  assert.equal(again.data.counts.imported, 0, "a new sync doesn't bring it back");
  const r = await call(finApi, { method: "POST", query: { r: "stripe" }, body: { action: "ignore", txnId: "txn_z1", ignored: false }, cookie: randy });
  assert.equal(r.data.item.status, "por_asignar", "no match: back in 'por asignar'");
  ov = (await call(finApi, { query: { r: "stripe" }, cookie: randy })).data;
  assert.equal(ov.ignored.length, 0);
  assert.equal(ov.pending.length, 1);

  // With metadata, restoring records it right away.
  stripeTxns = [charge("z2", 30000, 900, T0 + 60, { metadata: { opp_id: a.id } })];
  await call(finApi, { method: "POST", query: { r: "stripe" }, body: { action: "sync" }, cookie: randy });
  const before = await rev.collectedForOpp(a.id);
  assert.equal(before, 30000);
  // an item recorded can't be set aside
  assert.equal((await call(finApi, { method: "POST", query: { r: "stripe" }, body: { action: "ignore", txnId: "txn_z2" }, cookie: randy })).status, 409);
});

test("restoring re-runs metadata matching", async () => {
  const randy = await staff("randy", "owner");
  const a = await wonDeal("Eta", 1000, "eta@ejemplo.test");
  // A charge whose deal wasn't won yet when imported: it waits, gets set aside, the deal is won, then restored.
  const c = await crmLib.createManualContact({ name: "Theta", company: "Theta SRL", email: "theta@ejemplo.test" }, "randy");
  const open = (await pipeline.createOpp(c.contact.id, { title: "Theta", stage: "negociacion", value: 500, currency: "USD" }, "randy")).opp;
  stripeTxns = [charge("t1", 20000, 600, T0, { metadata: { opp_id: open.id } })];
  await call(finApi, { method: "POST", query: { r: "stripe" }, body: { action: "sync", from: "2026-12-01" }, cookie: randy });
  await call(finApi, { method: "POST", query: { r: "stripe" }, body: { action: "ignore", txnId: "txn_t1" }, cookie: randy });
  const fresh = await pipeline.getOpp(open.id);
  await pipeline.updateOpp(open.id, { stage: "ganado" }, fresh.version, "randy", ["randy"]);
  const r = await call(finApi, { method: "POST", query: { r: "stripe" }, body: { action: "ignore", txnId: "txn_t1", ignored: false }, cookie: randy });
  assert.equal(r.data.item.status, "registrado");
  assert.equal(await rev.collectedForOpp(open.id), 20000);
  assert.equal(await rev.collectedForOpp(a.id), 0);
});
