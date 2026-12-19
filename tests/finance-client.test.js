"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { install, call } = require("./redis-mock");

const mock = install();
const store = require("../api/_lib/store");
const fin = require("../api/_lib/finance");
const finApi = require("../api/admin/finance");
const crmApi = require("../api/admin/crm");
const crmLib = require("../api/_lib/crm");
const pipeline = require("../api/_lib/crm-pipeline");
const calc = require("../admin/finance-calc.js");
const { buildProject } = require("../api/_lib/project-create");

async function staff(username, role, finance) {
  await store.saveUser(username, { username, role, passwordHash: "x", disabled: false, finance });
  const token = "tok-" + username;
  await store.createSession(token, { username, role }, 3600);
  return "mg_admin_session=" + token;
}

// A sanitized stand-in for the existing portal project: same id, a fake
// account, no real client data.
async function existingProject() {
  const built = buildProject("verano-desert", { businessName: "VERANO DESERT®", startDate: "2026-12-01" }, "randy");
  await store.saveProject("verano-desert", built.project);
  await store.addClientIdToIndex("verano-desert");
  await store.saveClientUser("socio-prueba", { username: "socio-prueba", passwordHash: "hash-prueba", clientId: "verano-desert", disabled: false, createdAt: "2026-12-01T00:00:00Z" });
  await store.addClientAccountToProject("verano-desert", "socio-prueba");
  return built.project;
}

const WRITES = /^(set|del|sadd|srem|zadd|zrem|lpush|ltrim|incr|expire|hset)$/i;

test.beforeEach(() => mock.reset());

test("commercial terms: a discount by amount or by percentage gives the same contract", () => {
  const a = calc.commercialTerms({ priceCents: 250000, discountType: "monto", discountCents: 10000, downPaymentCents: 100000 });
  assert.equal(a.discountPct, 4);
  assert.equal(a.finalCents, 240000);
  const b = calc.commercialTerms({ priceCents: 250000, discountType: "porcentaje", discountPct: 4 });
  assert.equal(b.discountCents, 10000);
  assert.equal(b.finalCents, 240000);
  assert.equal(calc.commercialTerms({ priceCents: 250000, discountCents: 300000 }).error, "invalid_discount");
  assert.equal(calc.commercialTerms({ priceCents: 250000, discountCents: 0, downPaymentCents: 260000 }).error, "invalid_down_payment");
  assert.equal(calc.commercialTerms({ priceCents: 0 }).error, "invalid_price");
  const p = calc.paymentProgress(240000, 100000);
  assert.equal(p.paidPct, 41.67);
  assert.equal(p.outstandingPct, 58.33);
  assert.equal(p.balanceCents, 140000);
  assert.equal(p.status, "parcial");
});

test("VERANO DESERT®: dry run writes nothing, registration links the existing project once", async () => {
  const owner = await staff("randy", "owner");
  const manager = await staff("seretusol", "manager");
  const before = await existingProject();

  // Owner, or an account with income and planning access (seretusol by
  // default); not an account with income access only.
  const cashier = await staff("caja", "manager", { ver: true, ingresos: true });
  assert.equal((await call(finApi, { query: { r: "register" }, cookie: cashier })).status, 403);
  assert.equal((await call(finApi, { query: { r: "register" }, cookie: manager })).status, 200);

  mock.calls.length = 0;
  const dry = await call(finApi, { query: { r: "register", client: "verano-desert" }, cookie: owner });
  assert.equal(dry.status, 200);
  assert.equal(dry.data.plan.blocking, null);
  assert.deepEqual(dry.data.plan.steps.map((s) => s.action), ["create", "create", "set", "link", "create"]);
  const writes = mock.calls.filter((c) => WRITES.test(c[0]) && !String(c[1]).startsWith("session"));
  assert.deepEqual(writes, [], "the dry run writes nothing");

  assert.equal((await call(finApi, { method: "POST", query: { r: "register" }, cookie: owner, body: { client: "verano-desert" } })).data.error, "confirmation_required");
  const run = await call(finApi, { method: "POST", query: { r: "register" }, cookie: owner, body: { client: "verano-desert", confirm: "REGISTRAR" } });
  assert.equal(run.status, 200);
  assert.deepEqual(run.data.created, ["contact", "opportunity", "terms", "project_link", "down_payment"]);
  assert.equal(run.data.plan.done, true);

  // Running it again creates nothing.
  const again = await call(finApi, { method: "POST", query: { r: "register" }, cookie: owner, body: { client: "verano-desert", confirm: "REGISTRAR" } });
  assert.equal(again.data.alreadyRegistered, true);
  assert.equal((await crmLib.listContacts()).length, 1);
  assert.equal((await pipeline.listOpps()).length, 1);

  // The portal project, its account and its data are untouched; only the
  // CRM link was added.
  const after = await store.getProject("verano-desert");
  const { crm: link, ...rest } = after;
  assert.deepEqual(rest, before);
  assert.equal(link.opportunityId, run.data.oppId);
  assert.deepEqual(await store.listClientAccountsForProject("verano-desert"), ["socio-prueba"]);
  assert.equal((await store.getClientUser("socio-prueba")).passwordHash, "hash-prueba");

  // The deal: won, worth the final contracted value.
  const opp = await pipeline.getOpp(run.data.oppId);
  assert.equal(opp.stage, "ganado");
  assert.equal(opp.value, 2400);
  assert.equal(opp.projectClientId, "verano-desert");
  assert.equal(opp.terms.clientNumber, "001");
  assert.equal(opp.terms.condition, "contra_entrega");

  // Client profile.
  const prof = (await call(finApi, { query: { r: "client", oppId: opp.id }, cookie: manager })).data.profile;
  assert.equal(prof.terms.priceCents, 250000);
  assert.equal(prof.terms.discountCents, 10000);
  assert.equal(prof.terms.discountPct, 4);
  assert.equal(prof.contractUsdCents, 240000);
  assert.equal(prof.downPaymentReceivedUsdCents, 100000);
  assert.equal(prof.collectedUsdCents, 100000);
  assert.equal(prof.balanceUsdCents, 140000);
  assert.equal(prof.paidPct, 41.67);
  assert.equal(prof.outstandingPct, 58.33);
  assert.equal(prof.status, "parcial");
  assert.equal(prof.overdue, false, "contra entrega is never overdue");
  assert.equal(prof.payments.length, 1);
  assert.equal(prof.payments[0].date, null, "the payment date isn't invented");
  assert.equal(prof.payments[0].method, "por_confirmar");

  // Same numbers everywhere.
  const month = fin.currentMonth();
  const s = (await call(finApi, { query: { r: "summary", month }, cookie: owner })).data;
  assert.equal(s.current.contractedUsdCents, 240000);
  assert.equal(s.current.collectedUsdCents, 0, "an undated payment isn't put in a month");
  assert.equal(s.undatedCollectedUsdCents, 100000);
  assert.equal(s.receivableUsdCents, 140000);
  const ov = (await call(crmApi, { query: { r: "overview", period: "month" }, cookie: owner })).data;
  assert.deepEqual(ov.executive.wonValue, { USD: 2400 });
  assert.deepEqual(ov.wonPosition, { contractedUsdCents: 240000, collectedUsdCents: 100000, balanceUsdCents: 140000 });
  const pipe = (await call(crmApi, { query: { r: "pipeline" }, cookie: owner })).data.opportunities;
  assert.equal(pipe[0].stage, "ganado");
  assert.equal(pipe[0].value, 2400);
  const dir = (await call(finApi, { query: { r: "clients" }, cookie: owner })).data.clients["verano-desert"];
  assert.equal(dir.contractUsdCents, 240000);
  assert.equal(dir.collectedUsdCents, 100000);
  assert.equal(dir.balanceUsdCents, 140000);
  assert.equal(dir.clientNumber, "001");

  // Recording the final payment: collected and balance move, the contract
  // and the closed sales don't.
  const tooMuch = await call(finApi, { method: "POST", query: { r: "payment" }, cookie: manager, body: { oppId: opp.id, type: "final", amount: "1500", date: "2026-12-20", method: "transferencia" } });
  assert.equal(tooMuch.data.error, "exceeds_balance");
  assert.equal(tooMuch.data.balanceUsdCents, 140000);
  const fin2 = await call(finApi, { method: "POST", query: { r: "payment" }, cookie: manager, body: { oppId: opp.id, type: "final", amount: "1400", date: "2026-12-20", method: "transferencia" } });
  assert.equal(fin2.status, 200);
  const prof2 = (await call(finApi, { query: { r: "client", oppId: opp.id }, cookie: owner })).data.profile;
  assert.equal(prof2.status, "pagado");
  assert.equal(prof2.balanceUsdCents, 0);
  assert.equal(prof2.contractUsdCents, 240000);
  assert.equal((await pipeline.getOpp(opp.id)).value, 2400);
  const ov2 = (await call(crmApi, { query: { r: "overview", period: "month" }, cookie: owner })).data;
  assert.deepEqual(ov2.executive.wonValue, { USD: 2400 }, "payments are never counted as more sales");
});

test("registration reuses the client's existing contact and open deal", async () => {
  const owner = await staff("randy", "owner");
  await existingProject();
  const c = await crmLib.createManualContact({ name: "Socio", company: "Verano Desert", email: "socio@ejemplo.test" }, "randy");
  const o = await pipeline.createOpp(c.contact.id, { title: "Verano", stage: "negociacion" }, "randy");
  const plan = (await call(finApi, { query: { r: "register", client: "verano-desert" }, cookie: owner })).data.plan;
  assert.equal(plan.steps[0].action, "reuse");
  assert.equal(plan.steps[1].action, "move_to_won");
  const run = await call(finApi, { method: "POST", query: { r: "register" }, cookie: owner, body: { client: "verano-desert", confirm: "REGISTRAR" } });
  assert.deepEqual(run.data.created, ["stage_won", "terms", "project_link", "down_payment"]);
  assert.equal(run.data.oppId, o.opp.id);
  assert.equal((await crmLib.listContacts()).length, 1);
});

test("registration stops when the portal project doesn't exist", async () => {
  const owner = await staff("randy", "owner");
  const run = await call(finApi, { method: "POST", query: { r: "register" }, cookie: owner, body: { client: "verano-desert", confirm: "REGISTRAR" } });
  assert.equal(run.data.error, "project_not_found");
  assert.equal((await pipeline.listOpps()).length, 0);
  assert.equal((await crmLib.listContacts()).length, 0);
});

test("terms: validated, unique client number, never below what was collected; finance access required", async () => {
  const owner = await staff("randy", "owner");
  const sales = await staff("vendedor", "sales");
  const reader = await staff("lector", "manager", { ver: true });
  const c = await crmLib.createManualContact({ name: "Cliente", company: "Cliente SRL", email: "c@ejemplo.test" }, "randy");
  const opp = (await pipeline.createOpp(c.contact.id, { title: "Cliente", stage: "ganado" }, "randy")).opp;
  const terms = (body, cookie) => call(finApi, { method: "PATCH", query: { r: "terms" }, cookie: cookie || owner, body: Object.assign({ oppId: opp.id }, body) });

  assert.equal((await terms({ version: opp.version, price: "2500" }, reader)).status, 403);
  assert.equal((await call(finApi, { query: { r: "client", oppId: opp.id }, cookie: sales })).status, 403);
  assert.equal((await terms({ version: opp.version, price: "2500", discount: "3000" })).data.error, "invalid_discount");
  assert.equal((await terms({ version: opp.version, price: "2500", condition: "fecha" })).data.error, "condition_date_required");

  const ok = await terms({ version: opp.version, price: "2500", discountType: "porcentaje", discountPct: "10", downPayment: "500", clientNumber: "002" });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.opp.value, 2250);
  assert.equal(ok.data.opp.terms.discountCents, 25000);
  assert.equal(ok.data.opp.terms.condition, "contra_entrega", "contra entrega is the default");

  const c2 = await crmLib.createManualContact({ name: "Otro", company: "Otro SRL", email: "o@ejemplo.test" }, "randy");
  const opp2 = (await pipeline.createOpp(c2.contact.id, { title: "Otro", stage: "ganado" }, "randy")).opp;
  const taken = await call(finApi, { method: "PATCH", query: { r: "terms" }, cookie: owner, body: { oppId: opp2.id, version: opp2.version, price: "2500", clientNumber: "002" } });
  assert.equal(taken.data.error, "client_number_taken");

  await call(finApi, { method: "POST", query: { r: "payment" }, cookie: owner, body: { oppId: opp.id, type: "anticipo", amount: "1000", date: "2026-12-10", method: "efectivo" } });
  const cur = await pipeline.getOpp(opp.id);
  const below = await terms({ version: cur.version, price: "900" });
  assert.equal(below.data.error, "below_collected");

  // A dated condition that has passed with a balance is overdue.
  const past = await terms({ version: cur.version, price: "2500", condition: "fecha", conditionDate: "2026-01-15" });
  assert.equal(past.status, 200);
  const prof = (await call(finApi, { query: { r: "client", oppId: opp.id }, cookie: owner })).data.profile;
  assert.equal(prof.overdue, true);
});
