"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { install, call } = require("./redis-mock");

const mock = install();
const store = require("../api/_lib/store");
const fin = require("../api/_lib/finance");
const cfo = require("../api/_lib/cfo");
const api = require("../api/admin/cfo");
const finApi = require("../api/admin/finance");
const crmApi = require("../api/admin/crm");
const file = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

const month = fin.currentMonth();
const today = new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10);
const plus = (n) => new Date(Date.parse(today + "T12:00:00Z") + n * 86400e3).toISOString().slice(0, 10);

async function staff(username, role, finance) {
  await store.saveUser(username, { username, role, passwordHash: "x", disabled: false, finance });
  await store.createSession("tok-" + username, { username, role }, 3600);
  return "mg_admin_session=tok-" + username;
}
const get = (cookie, m) => call(api, { cookie, query: m ? { month: m } : {} });
const post = (cookie, body) => call(api, { method: "POST", cookie, body });
const finance = (cookie, r, body, method) => call(finApi, { method: method || "POST", query: { r }, body, cookie });
const ind = (res, id) => res.data.report.indicators.find((i) => i.id === id);

let seq = 0;
async function sale(cookie, company, price, terms) {
  seq += 1;
  const contact = await call(crmApi, { method: "POST", cookie, query: { r: "contact" }, body: { name: "Ana", company, email: "ana" + seq + "@example.com", phone: "+1809555010" + seq } });
  const id = contact.data.contact.id;
  const opp = await call(crmApi, { method: "POST", cookie, query: { r: "opp" }, body: { contactId: id, title: company, value: price, currency: "USD" } });
  const o = opp.data.opp || opp.data.opportunity;
  const won = await call(crmApi, { method: "PATCH", cookie, query: { r: "opp" }, body: { id: o.id, version: o.version, stage: "ganado" } });
  assert.equal(won.status, 200, JSON.stringify(won.data));
  if (terms) {
    const saved = await require("../api/_lib/crm-pipeline").getOpp(o.id);
    const t = await finance(cookie, "terms", Object.assign({ oppId: o.id, version: saved.version, price: String(price), discountType: "none", downPayment: "0" }, terms), "PATCH");
    assert.equal(t.status, 200, JSON.stringify(t.data));
  }
  return o.id;
}

test.beforeEach(() => { mock.reset(); delete process.env.CFO_AI; delete process.env.ANTHROPIC_API_KEY; cfo.setClientFactory(null); });

test("only accounts with the finance permission reach the CFO, and only 'gastos' confirms expenses", async () => {
  assert.equal((await get()).status, 401);
  assert.equal((await get(await staff("vendedor", "sales"))).status, 403);
  assert.equal((await get(await staff("cobros", "manager", { ingresos: true }))).status, 403);
  const reader = await staff("lector", "manager", { ver: true });
  const res = await get(reader);
  assert.equal(res.status, 200);
  assert.equal(res.data.canConfirm, false);
  assert.equal((await post(reader, { action: "expenses", month, complete: true })).status, 403);
  assert.equal((await post(await staff("vendedor2", "sales"), { action: "prepare", question: "x" })).status, 403);
  assert.equal((await call(api, { method: "DELETE", cookie: reader })).status, 405);
  assert.equal((await get(reader, "2099-01")).data.error, "invalid_month");
});

test("profit, margin and break-even wait until a person confirms the month's expenses, and it can be undone", async () => {
  const owner = await staff("randy", "owner");
  const oppId = await sale(owner, "Café Playa", 1000);
  assert.equal((await finance(owner, "payment", { oppId, type: "anticipo", amount: "400", currency: "USD", date: today, method: "stripe", reference: "ch_1" })).status, 200);
  assert.equal((await finance(owner, "expense", { name: "Hosting", amount: "100", category: "infraestructura", date: today, status: "pagado", paidAt: today, kind: "fijo" })).status, 200);

  let res = await get(owner);
  for (const id of ["utilidad", "resultado_cobrado", "margen", "equilibrio"]) assert.deepEqual([ind(res, id).status, ind(res, id).usdCents], ["pendiente", null], id);
  assert.deepEqual([ind(res, "margen").ratio, ind(res, "equilibrio").sales], [null, null], "no figure leaks while pending");
  assert.deepEqual([ind(res, "contratado").usdCents, ind(res, "cobrado").usdCents, ind(res, "por_cobrar").usdCents, ind(res, "gastos").usdCents, ind(res, "flujo").usdCents], [100000, 40000, 60000, 10000, 30000]);
  assert.match(ind(res, "cobrado").note, /Todo confirmado por Stripe/);
  assert.equal((await finance(owner, "summary", undefined, "GET")).data.expensesConfirmed, false);

  assert.equal((await post(owner, { action: "expenses", month, complete: true })).status, 200);
  res = await get(owner);
  assert.deepEqual([ind(res, "utilidad").status, ind(res, "utilidad").usdCents], ["provisional", 90000]);
  assert.equal(ind(res, "resultado_cobrado").usdCents, 30000);
  assert.equal(ind(res, "margen").ratio, 0.9);
  assert.equal(ind(res, "equilibrio").sales, 1);
  assert.deepEqual([res.data.report.expenses.confirmed, res.data.report.expenses.by], [true, "randy"]);
  assert.equal((await finance(owner, "summary", undefined, "GET")).data.expensesConfirmed, true);

  await post(owner, { action: "expenses", month, complete: false });
  assert.equal(ind(await get(owner), "utilidad").status, "pendiente");
  const actions = (await fin.listAudit(50)).map((e) => e.action);
  assert.ok(actions.includes("expenses_confirmed") && actions.includes("expenses_reopened"));
});

test("what the CRM doesn't keep is reported as not available, and the closing is never final", async () => {
  const res = await get(await staff("randy", "owner"));
  for (const id of ["facturado", "reconocido", "banco"]) assert.deepEqual([ind(res, id).status, ind(res, id).usdCents], ["no_disponible", null], id);
  assert.equal(res.data.report.closing, "provisional");
  assert.ok(res.data.report.missing.some((m) => /banco/.test(m)));
  assert.ok(res.data.report.indicators.every((i) => i.source && /^\d{4}-\d{2}-\d{2}$/.test(i.cutoff)));
});

test("receivables: late, due and undated balances are told apart, and only dated ones count as expected cash", async () => {
  const owner = await staff("randy", "owner");
  await sale(owner, "Atrasado", 500, { condition: "fecha", conditionDate: plus(-40) });
  await sale(owner, "Futuro", 300, { condition: "fecha", conditionDate: plus(45) });
  await sale(owner, "Entrega", 2000, { condition: "contra_entrega" });
  const r = (await get(owner)).data.report;
  assert.deepEqual([r.receivables.totalUsdCents, r.receivables.dueUsdCents, r.receivables.lateUsdCents], [280000, 50000, 50000]);
  assert.deepEqual(r.receivables.aging, { d1_30: 0, d31_60: 50000, d61_90: 0, d90: 0 });
  assert.equal(r.receivables.rows[0].daysLate, 40);
  assert.deepEqual(r.movements.horizons.map((h) => h.contractualInUsdCents), [50000, 80000, 80000]);
  assert.equal(r.movements.undatedInUsdCents, 200000);
  assert.ok(r.alerts.some((a) => /Entrega concentra el 71%/.test(a.text)));
});

test("reading the report writes nothing, and counts recurring expenses the way Finanzas does", async () => {
  const owner = await staff("randy", "owner");
  await fin.createTemplate({ name: "Claude", amount: "100", currency: "USD", category: "ia", kind: "fijo", frequency: "mensual", startMonth: month, dayOfMonth: 1 }, "randy");
  mock.calls.length = 0;
  const before = await get(owner);
  const writes = mock.calls.filter((c) => !/^(get|smembers|zrange|zrangebyscore|zrevrange|lrange|scard|zcard|exists)$/i.test(c[0]));
  assert.deepEqual(writes.filter((c) => /^fin:|^crm:/.test(c[1])), []);
  assert.equal(ind(before, "gastos").usdCents, 10000);
  assert.deepEqual(before.data.report.movements.horizons.map((h) => h.recurringOutUsdCents >= 10000), [true, true, true]);
  await finance(owner, "expenses", undefined, "GET"); // Finanzas creates the record
  assert.equal(ind(await get(owner), "gastos").usdCents, 10000);
});

test("a prepared question carries the prompt and the figures, no contact data, and is logged", async () => {
  const owner = await staff("randy", "owner");
  await sale(owner, "Café | Playa\n<b>", 1000);
  assert.equal((await post(owner, { action: "prepare", question: "  " })).data.error, "empty_question");
  const res = await post(owner, { action: "prepare", question: "¿Cómo estamos?" });
  assert.equal(res.status, 200);
  assert.ok(res.data.text.startsWith("MVRTIN GROW® | CORPORATE CFO\n"));
  assert.match(res.data.text, /\| Utilidad operativa proyectada \| PENDIENTE \| — \|/);
  assert.match(res.data.text, /Pregunta:\n¿Cómo estamos\?$/);
  assert.doesNotMatch(res.data.text.split("<informe>\n")[1], /@example\.com|809555|<b>/);
  const log = (await get(owner)).data.log;
  assert.deepEqual([log[0].by, log[0].mode, log[0].question], ["randy", "prepare", "¿Cómo estamos?"]);
});

test("answers in the CRM are off by default; when on, Claude gets no tools and there is a daily limit", async () => {
  const owner = await staff("randy", "owner");
  let sent = null, reply = { stop_reason: "end_turn", model: "claude-opus-5-6", content: [{ type: "thinking", thinking: "" }, { type: "text", text: "## CFO ASSESSMENT" }] };
  cfo.setClientFactory(() => ({ beta: { messages: { create: async (p) => { sent = p; if (reply instanceof Error) throw reply; return reply; } } } }));
  process.env.ANTHROPIC_API_KEY = "test";
  assert.deepEqual([(await get(owner)).data.ai, (await post(owner, { action: "ask", question: "x" })).data.error, sent], [false, "ai_off", null]);

  process.env.CFO_AI = "on";
  const ok = await post(owner, { action: "ask", question: "¿Contrato a alguien?" });
  assert.equal(ok.data.entry.answer, "## CFO ASSESSMENT");
  assert.deepEqual([ok.data.entry.by, ok.data.entry.promptVersion], ["randy", 1]);
  assert.equal(sent.tools, undefined);
  assert.match(sent.messages[0].content, /<informe>[\s\S]+¿Contrato a alguien\?$/);

  reply = { stop_reason: "refusal", content: [] };
  assert.equal((await post(owner, { action: "ask", question: "x" })).data.error, "ai_refused");
  reply = new Error("boom");
  assert.deepEqual([(await post(owner, { action: "ask", question: "x" })).status, (await get(owner)).data.log.length], [502, 1]);
  for (let i = 3; i < cfo.ASKS_PER_DAY; i++) await post(owner, { action: "ask", question: "x" });
  assert.equal((await post(owner, { action: "ask", question: "x" })).status, 429);
});

test("the page has the CFO tab, and Resumen hides profit and margin while they are pending", () => {
  const html = file("admin/index.html"), js = file("admin/admin.js");
  assert.match(html, /data-fin-tab="cfo"/);
  assert.match(html, /data-fin-panel="cfo"/);
  assert.match(js, /if \(p\.ver\) tabs\.push\("cfo"\)/);
  assert.match(js, /kpiCard\("Utilidad operativa", null, "Pendiente"/);
  assert.match(js, /kpiCard\("Margen operativo", null, "Pendiente"/);
});
