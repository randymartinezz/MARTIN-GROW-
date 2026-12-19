"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { install, call } = require("./redis-mock");

const mock = install();
const store = require("../api/_lib/store");
const fin = require("../api/_lib/finance");
const finApi = require("../api/admin/finance");
const usersApi = require("../api/admin/users");
const configApi = require("../api/config");

async function staff(username, role, finance) {
  await store.saveUser(username, { username, role, passwordHash: "x", disabled: false, finance });
  const token = "tok-" + username;
  await store.createSession(token, { username, role }, 3600);
  return "mg_admin_session=" + token;
}

test.beforeEach(() => mock.reset());

test("money is parsed to integer cents and DOP converts with the recorded rate", () => {
  assert.equal(fin.parseMoney("1,234.56"), 123456);
  assert.equal(fin.parseMoney("0.1"), 10);
  assert.equal(fin.parseMoney(19.99), 1999);
  assert.equal(fin.parseMoney("0"), null);
  assert.equal(fin.parseMoney("-5"), null);
  assert.equal(fin.parseMoney("1.234"), null);
  assert.equal(fin.parseMoney("abc"), null);
  assert.equal(fin.parseRate("58.75"), 58.75);
  assert.equal(fin.parseRate("0"), null);
});

test("only the owner and explicitly granted accounts reach Finanzas", async () => {
  const owner = await staff("randy", "owner");
  const mgr = await staff("ventas1", "manager");
  const sales = await staff("vendedor", "sales");
  assert.equal((await call(finApi, { query: { r: "me" } })).status, 401);
  assert.equal((await call(finApi, { query: { r: "me" }, cookie: mgr })).status, 403);
  assert.equal((await call(finApi, { query: { r: "expenses" }, cookie: sales })).status, 403);
  const me = await call(finApi, { query: { r: "me" }, cookie: owner });
  assert.equal(me.status, 200);
  assert.equal(me.data.permissions.owner, true);
  assert.equal(me.data.categories.length, 8);
  assert.equal(me.data.categories[0].name, "Inteligencia artificial");

  // Owner grants read-only to the manager.
  const g = await call(usersApi, { method: "PATCH", body: { username: "ventas1", finance: { ver: true, gastos: false, extra: true } }, cookie: owner });
  assert.equal(g.status, 200);
  assert.deepEqual(g.data.finance, { ver: true, gastos: false, ingresos: false, proyecciones: false, planificar: false });
  assert.equal((await store.getUser("ventas1")).disabled, false, "granting must not touch the account state");
  assert.equal((await call(finApi, { query: { r: "expenses" }, cookie: mgr })).status, 200);
  const write = await call(finApi, { method: "POST", query: { r: "expense" }, body: { name: "x", amount: "10", category: "ia", date: "2026-12-01" }, cookie: mgr });
  assert.equal(write.status, 403);
  assert.equal((await call(finApi, { query: { r: "audit" }, cookie: mgr })).status, 403);
  // A manager can't grant permissions (users API is owner-only).
  assert.equal((await call(usersApi, { method: "PATCH", body: { username: "vendedor", finance: { ver: true } }, cookie: mgr })).status, 403);
  // Nothing financial in the public config.
  const cfg = await call(configApi);
  assert.ok(!/fin|expense|gasto/i.test(JSON.stringify(cfg.data)));
});

test("expenses: create, DOP conversion, validation, edit with version, archive, audit", async () => {
  const owner = await staff("randy", "owner");
  const post = (body) => call(finApi, { method: "POST", query: { r: "expense" }, body, cookie: owner });
  assert.equal((await post({ name: "", amount: "10", category: "ia", date: "2026-12-01" })).data.error, "name_required");
  assert.equal((await post({ name: "A", amount: "-1", category: "ia", date: "2026-12-01" })).data.error, "invalid_amount");
  assert.equal((await post({ name: "A", amount: "10", category: "nope", date: "2026-12-01" })).data.error, "invalid_category");
  assert.equal((await post({ name: "A", amount: "10", category: "ia", date: "2026-02-30" })).data.error, "invalid_date");
  assert.equal((await post({ name: "A", amount: "10", currency: "DOP", category: "ia", date: "2026-12-01" })).data.error, "fx_rate_required");
  assert.equal((await post({ name: "A", amount: "10", currency: "DOP", fxRate: "60", category: "ia", date: "2026-12-01" })).data.error, "fx_date_required");
  assert.equal((await post({ name: "A", amount: "10", category: "ia", date: "2026-12-01", receiptUrl: "javascript:alert(1)" })).data.error, "invalid_receipt_url");
  assert.equal((await post({ name: "A", amount: "10", category: "ia", date: "2026-12-01", projectId: "no-existe" })).data.error, "invalid_project");

  const a = await post({ name: "Claude", amount: "100.00", category: "ia", vendor: "Anthropic", date: "2026-12-03", status: "pagado", paidAt: "2026-12-03", kind: "fijo" });
  assert.equal(a.status, 200);
  assert.equal(a.data.expense.amountUsdCents, 10000);
  const b = await post({ name: "Contador", amount: "11,750", currency: "DOP", fxRate: "58.75", fxDate: "2026-12-05", category: "administracion", date: "2026-12-05", status: "pendiente", kind: "variable" });
  assert.equal(b.data.expense.amountCents, 1175000);
  assert.equal(b.data.expense.amountUsdCents, 20000);
  await post({ name: "Anuncios", amount: "50", category: "marketing", date: "2026-12-20", status: "planificado", kind: "variable" });
  await post({ name: "Noviembre", amount: "999", category: "otros", date: "2026-11-30" });

  const list = await call(finApi, { query: { r: "expenses", month: "2026-12" }, cookie: owner });
  assert.equal(list.data.expenses.length, 3);
  const t = list.data.totals;
  assert.equal(t.totalUsdCents, 35000);
  assert.equal(t.paidUsdCents, 10000);
  assert.equal(t.unpaidUsdCents, 20000);
  assert.equal(t.plannedUsdCents, 5000);
  assert.equal(t.fixedUsdCents, 10000);
  assert.equal(t.variableUsdCents, 25000);
  assert.equal(t.byCategory.administracion, 20000);

  const patch = (body) => call(finApi, { method: "PATCH", query: { r: "expense" }, body, cookie: owner });
  const id = b.data.expense.id;
  assert.equal((await patch({ id, version: 9, status: "pagado" })).status, 409);
  const paid = await patch({ id, version: 1, status: "pagado", paidAt: "2026-12-10" });
  assert.equal(paid.data.expense.status, "pagado");
  assert.equal(paid.data.expense.amountUsdCents, 20000, "the frozen USD value stays");
  // Changing the rate recomputes the USD value of that record only.
  const rate = await patch({ id, version: 2, fxRate: "50", fxDate: "2026-12-10" });
  assert.equal(rate.data.expense.amountUsdCents, 23500);
  const arch = await patch({ id, version: 3, archived: true });
  assert.equal(arch.data.expense.archived, true);
  assert.equal((await patch({ id, version: 4, name: "x" })).data.error, "archived");
  const after = await call(finApi, { query: { r: "expenses", month: "2026-12" }, cookie: owner });
  assert.equal(after.data.totals.totalUsdCents, 15000, "archived expenses are left out");
  assert.equal(after.data.archivedCount, 1);

  const auditLog = await call(finApi, { query: { r: "audit" }, cookie: owner });
  const actions = auditLog.data.entries.map((e) => e.action);
  assert.ok(actions.includes("expense_created") && actions.includes("expense_updated") && actions.includes("expense_archived"));
  const upd = auditLog.data.entries.find((e) => e.action === "expense_updated" && e.changes.fxRate);
  assert.deepEqual(upd.changes.fxRate, [58.75, 50]);
});

test("recurring expenses generate one record per month and edits never rewrite history", async (t) => {
  const owner = await staff("randy", "owner");
  const cur = fin.currentMonth();
  const prev = fin.monthFromIndex(fin.monthIndex(cur) - 1);
  const next = fin.monthFromIndex(fin.monthIndex(cur) + 1);
  const start = fin.monthFromIndex(fin.monthIndex(cur) - 2);
  const created = await call(finApi, { method: "POST", query: { r: "recurring" }, cookie: owner, body: {
    name: "Vercel Pro", amount: "20", category: "infraestructura", kind: "fijo", frequency: "mensual", startMonth: start, dayOfMonth: 31,
  } });
  assert.equal(created.status, 200);
  const rec = created.data.template;
  const get = (month) => call(finApi, { query: { r: "expenses", month }, cookie: owner });

  // Reading the same month twice, or concurrently, creates one record.
  const [a, b] = await Promise.all([get(prev), get(prev)]);
  await get(prev);
  const prevList = (await get(prev)).data.expenses.filter((e) => e.recurringId === rec.id);
  assert.equal(prevList.length, 1);
  assert.equal(prevList[0].amountUsdCents, 2000);
  assert.ok(/-(28|29|30|31)$/.test(prevList[0].date), "day clamps to the month's last day");
  assert.ok(a.status === 200 && b.status === 200);
  // Current month generated; future month only shown as upcoming.
  assert.equal((await get(cur)).data.expenses.filter((e) => e.recurringId === rec.id).length, 1);
  const fut = await get(next);
  assert.equal(fut.data.expenses.length, 0);
  assert.equal(fut.data.upcoming.length, 1);

  // Edit the price: applies from the first month not generated (next).
  const upd = await call(finApi, { method: "PATCH", query: { r: "recurring" }, cookie: owner, body: { id: rec.id, version: 1, amount: "35" } });
  assert.equal(upd.status, 200);
  assert.equal(upd.data.appliesFrom, next);
  assert.equal((await get(prev)).data.expenses.find((e) => e.recurringId === rec.id).amountUsdCents, 2000);
  assert.equal((await get(cur)).data.expenses.find((e) => e.recurringId === rec.id).amountUsdCents, 2000);
  assert.equal((await get(next)).data.upcoming[0].amountUsdCents, 3500);
  // An edit dated in the past is refused.
  assert.equal((await call(finApi, { method: "PATCH", query: { r: "recurring" }, cookie: owner, body: { id: rec.id, version: 2, amount: "1", from: prev } })).data.error, "from_in_past");

  // Quarterly template only lands every third month.
  const q = await call(finApi, { method: "POST", query: { r: "recurring" }, cookie: owner, body: {
    name: "Dominio", amount: "15", category: "infraestructura", kind: "fijo", frequency: "trimestral", startMonth: start,
  } });
  assert.equal((await get(start)).data.expenses.filter((e) => e.recurringId === q.data.template.id).length, 1);
  assert.equal((await get(prev)).data.expenses.filter((e) => e.recurringId === q.data.template.id).length, 0);

  // Archiving stops future generation but keeps existing records.
  await call(finApi, { method: "PATCH", query: { r: "recurring" }, cookie: owner, body: { id: rec.id, version: 2, archived: true } });
  assert.equal((await get(next)).data.upcoming.filter((u) => u.recurringId === rec.id).length, 0);
  assert.equal((await get(prev)).data.expenses.filter((e) => e.recurringId === rec.id).length, 1);
  // Older month generated late still uses the version valid back then.
  assert.equal((await get(start)).data.expenses.find((e) => e.recurringId === rec.id).amountUsdCents, 2000);
});

test("categories: owner renames and archives, never deletes; old expenses stay valid", async () => {
  const owner = await staff("randy", "owner");
  const mgr = await staff("ventas1", "manager", { gastos: true });
  await call(finApi, { method: "POST", query: { r: "expense" }, cookie: owner, body: { name: "Bono", amount: "10", category: "otros", date: "2026-12-01" } });
  const me = await call(finApi, { query: { r: "me" }, cookie: owner });
  const cats = me.data.categories.filter((c) => c.id !== "otros").map((c) => (c.id === "ia" ? { id: "ia", name: "IA y modelos" } : c));
  cats.push({ name: "Viajes" });
  const reader = await staff("lector", "manager", { ver: true });
  assert.equal((await call(finApi, { method: "PATCH", query: { r: "categories" }, cookie: reader, body: { version: 0, categories: cats } })).status, 403);
  // Anyone who manages expenses can add categories by hand.
  const r = await call(finApi, { method: "PATCH", query: { r: "categories" }, cookie: mgr, body: { version: 0, categories: cats } });
  assert.equal(r.status, 200);
  assert.equal(r.data.categories.find((c) => c.id === "ia").name, "IA y modelos");
  assert.equal(r.data.categories.find((c) => c.id === "otros").archived, true);
  assert.ok(r.data.categories.some((c) => c.name === "Viajes"));
  // New expenses can't use an archived category.
  const bad = await call(finApi, { method: "POST", query: { r: "expense" }, cookie: mgr, body: { name: "x", amount: "1", category: "otros", date: "2026-12-02" } });
  assert.equal(bad.data.error, "invalid_category");
  // The manager with "gastos" can still edit the old one.
  const list = await call(finApi, { query: { r: "expenses", month: "2026-12" }, cookie: mgr });
  const e = list.data.expenses[0];
  const ok = await call(finApi, { method: "PATCH", query: { r: "expense" }, cookie: mgr, body: { id: e.id, version: e.version, notes: "ok" } });
  assert.equal(ok.status, 200);
});

test("seretusol has full finance access from the start until the owner changes it", async () => {
  const owner = await staff("randy", "owner");
  const shared = await staff("seretusol", "manager");
  const me = await call(finApi, { query: { r: "me" }, cookie: shared });
  assert.equal(me.status, 200);
  assert.deepEqual(me.data.permissions, { owner: false, ver: true, gastos: true, ingresos: true, proyecciones: true, planificar: true });
  const list = await call(usersApi, { cookie: owner });
  assert.deepEqual(list.data.users.find((u) => u.username === "seretusol").finance, { ver: true, gastos: true, ingresos: true, proyecciones: true, planificar: true });
  // Explicit permissions set by the owner win.
  await call(usersApi, { method: "PATCH", body: { username: "seretusol", finance: { ver: true } }, cookie: owner });
  const after = await call(finApi, { query: { r: "me" }, cookie: shared });
  assert.equal(after.data.permissions.gastos, false);
  // Other managers stay closed by default.
  const other = await staff("otro", "manager");
  assert.equal((await call(finApi, { query: { r: "me" }, cookie: other })).status, 403);
});

test("concepts list the line items already used, once each", async () => {
  const owner = await staff("randy", "owner");
  const post = (body) => call(finApi, { method: "POST", query: { r: "expense" }, body, cookie: owner });
  await post({ name: "FB & IG Ads", amount: "150", category: "marketing", date: "2026-12-01", kind: "variable" });
  await post({ name: "fb & ig ads ", amount: "150", category: "marketing", date: "2026-12-15", kind: "variable" });
  await post({ name: "Sueldo Alejandro", amount: "300", category: "equipo", date: "2026-12-01" });
  const r = await call(finApi, { query: { r: "concepts" }, cookie: owner });
  const names = r.data.concepts.map((c) => c.name.toLowerCase());
  assert.equal(names.filter((n) => n === "fb & ig ads").length, 1);
  assert.ok(names.includes("sueldo alejandro"));
});

/* ---------------- Phase 2 and 3 ---------------- */
const crmLib = require("../api/_lib/crm");
const pipeline = require("../api/_lib/crm-pipeline");
const calc = require("../admin/finance-calc.js");

async function wonDeal(name, value, currency) {
  const c = await crmLib.createManualContact({ name, company: name + " SRL", email: name.toLowerCase().replace(/\s/g, "") + "@ejemplo.test" }, "randy");
  const r = await pipeline.createOpp(c.contact.id, { title: name, stage: "ganado", value, currency: currency || "USD" }, "randy");
  return r.opp;
}

test("payments: contracted and collected stay separate, refunds subtract, status follows payments", async () => {
  const owner = await staff("randy", "owner");
  const reader = await staff("lector", "manager", { ver: true });
  const opp = await wonDeal("Cafe Uno", 2000);
  const pay = (body, cookie) => call(finApi, { method: "POST", query: { r: "payment" }, body, cookie: cookie || owner });
  const month = fin.currentMonth();
  const today = new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10);

  // Nothing collected yet: contracted counts, collected does not.
  let s = await call(finApi, { query: { r: "summary", month }, cookie: owner });
  assert.equal(s.status, 200);
  assert.equal(s.data.current.contractedUsdCents, 200000);
  assert.equal(s.data.current.collectedUsdCents, 0);
  assert.equal(s.data.receivableUsdCents, 200000);
  assert.equal(s.data.history.length, 6);

  assert.equal((await pay({ oppId: opp.id, type: "anticipo", amount: "500", date: today }, reader)).status, 403, "ver alone can't record payments");
  assert.equal((await pay({ oppId: "nope", type: "anticipo", amount: "500", date: today })).data.error, "invalid_opportunity");
  const a = await pay({ oppId: opp.id, type: "anticipo", amount: "800", date: today, method: "transferencia", reference: "TRX-1" });
  assert.equal(a.status, 200);
  assert.equal((await pipeline.getOpp(opp.id)).payment.status, "parcial");
  assert.equal((await pipeline.getOpp(opp.id)).stage, "ganado", "payments never change the sales stage");
  // The same transfer reference is recorded once.
  const dup = await pay({ oppId: opp.id, type: "parcial", amount: "800", date: today, method: "transferencia", reference: "trx-1" });
  assert.equal(dup.status, 409);
  assert.equal(dup.data.error, "duplicate_reference");

  await pay({ oppId: opp.id, type: "final", amount: "1200", date: today, method: "transferencia", reference: "TRX-2" });
  assert.equal((await pipeline.getOpp(opp.id)).payment.status, "pagado");
  s = await call(finApi, { query: { r: "summary", month }, cookie: owner });
  assert.equal(s.data.current.collectedUsdCents, 200000);
  assert.equal(s.data.current.contractedUsdCents, 200000, "collected is never added to contracted");
  assert.equal(s.data.receivableUsdCents, 0);

  const refund = await pay({ oppId: opp.id, type: "reembolso", amount: "300", date: today, method: "transferencia" });
  s = await call(finApi, { query: { r: "summary", month }, cookie: owner });
  assert.equal(s.data.current.collectedUsdCents, 170000);
  assert.equal(s.data.current.refundsUsdCents, 30000);
  assert.equal(s.data.receivableUsdCents, 30000);
  assert.equal((await pipeline.getOpp(opp.id)).payment.status, "parcial");

  // Voiding a payment stops it counting; the reference stays reserved.
  const voided = await call(finApi, { method: "PATCH", query: { r: "payment" }, cookie: owner, body: { id: refund.data.payment.id, version: 1, archived: true } });
  assert.equal(voided.data.payment.archived, true);
  s = await call(finApi, { query: { r: "summary", month }, cookie: owner });
  assert.equal(s.data.current.collectedUsdCents, 200000);

  const rec = await call(finApi, { query: { r: "receivables" }, cookie: reader });
  assert.equal(rec.data.deals[0].balanceUsdCents, 0);
  const audit = await call(finApi, { query: { r: "audit" }, cookie: owner });
  assert.ok(audit.data.entries.some((e) => e.action === "payment_voided"));
});

test("DOP contracts need a recorded rate before they count in USD", async () => {
  const owner = await staff("randy", "owner");
  const opp = await wonDeal("Tienda Dos", 120000, "DOP");
  const month = fin.currentMonth();
  let s = await call(finApi, { query: { r: "summary", month }, cookie: owner });
  assert.equal(s.data.current.contractedUsdCents, 0);
  assert.equal(s.data.current.contractedWithoutValue, 1);
  assert.equal(s.data.dealsWithoutRate, 1);
  const r = await call(finApi, { method: "PATCH", query: { r: "contract" }, cookie: owner, body: { oppId: opp.id, fxRate: "60", fxDate: "2026-12-01" } });
  assert.equal(r.status, 200);
  s = await call(finApi, { query: { r: "summary", month }, cookie: owner });
  assert.equal(s.data.current.contractedUsdCents, 200000);
});

test("summary figures: profit, cash flow and margin follow their definitions", async () => {
  const owner = await staff("randy", "owner");
  const opp = await wonDeal("Estudio Tres", 1000);
  const month = fin.currentMonth();
  const today = new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10);
  await call(finApi, { method: "POST", query: { r: "expense" }, cookie: owner, body: { name: "Ads", amount: "300", category: "marketing", date: today, status: "pagado", kind: "variable" } });
  await call(finApi, { method: "POST", query: { r: "expense" }, cookie: owner, body: { name: "Sueldo", amount: "200", category: "equipo", date: today, status: "pendiente" } });
  await call(finApi, { method: "POST", query: { r: "payment" }, cookie: owner, body: { oppId: opp.id, type: "anticipo", amount: "400", date: today } });
  const s = (await call(finApi, { query: { r: "summary", month }, cookie: owner })).data.current;
  assert.equal(s.expensesUsdCents, 50000);
  assert.equal(s.projectedProfitUsdCents, 100000 - 50000);
  assert.equal(s.cashFlowUsdCents, 40000 - 30000);
  assert.equal(s.marginRatio, 0.5);
});

test("break-even: whole sales, additional sales and non-positive margins", () => {
  const be = calc.breakEven({ fixedCents: 100000, ticketCents: 30000, variableCents: 5000, commissionPct: 10, processingPct: 3.5, salesSoFar: 1 });
  // 300 - 50 - 300*13.5% = 209.50 per sale; 1000 / 209.5 = 4.77 -> 5
  assert.equal(be.contributionCents, 20950);
  assert.equal(be.salesNeeded, 5);
  assert.equal(be.additionalSales, 4);
  const neg = calc.breakEven({ fixedCents: 100000, ticketCents: 10000, variableCents: 12000 });
  assert.equal(neg.reachable, false);
  assert.equal(neg.salesNeeded, null);
  const zero = calc.breakEven({ fixedCents: 100000, ticketCents: 0, variableCents: 0 });
  assert.equal(zero.reachable, false);
  assert.equal(calc.breakEven({ fixedCents: 0, ticketCents: 1000, variableCents: 0 }).salesNeeded, 0);
  const sim = calc.simulate({ priceCents: 50000, volume: 4, fixedCents: 100000, variableCents: 10000 });
  assert.equal(sim.revenueCents, 200000);
  assert.equal(sim.profitCents, 4 * 40000 - 100000);
  const tp = calc.targetProgress(500000, 200000, 100000);
  assert.equal(tp.remaining, 300000);
  assert.equal(tp.salesNeeded, 3);
});

test("budgets, targets and rates need the planificar grant; projections read real records without writing", async () => {
  const owner = await staff("randy", "owner");
  const mgr = await staff("ventas1", "manager", { ver: true, gastos: true, ingresos: true, proyecciones: true });
  const month = fin.currentMonth();
  const today = new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10);
  await call(finApi, { method: "POST", query: { r: "expense" }, cookie: owner, body: { name: "Ads", amount: "450", category: "marketing", date: today, kind: "variable" } });
  await call(finApi, { method: "POST", query: { r: "recurring" }, cookie: owner, body: { name: "Hosting", amount: "50", category: "infraestructura", frequency: "mensual", startMonth: fin.monthFromIndex(fin.monthIndex(month) + 1) } });

  assert.equal((await call(finApi, { method: "PATCH", query: { r: "budget" }, cookie: mgr, body: { month, version: 0, amounts: { marketing: "400" } } })).status, 403);
  const b = await call(finApi, { method: "PATCH", query: { r: "budget" }, cookie: owner, body: { month, version: 0, amounts: { marketing: "400", equipo: "1000" } } });
  assert.equal(b.status, 200);
  const view = (await call(finApi, { query: { r: "budget", month }, cookie: mgr })).data;
  const mk = view.rows.find((x) => x.category === "marketing");
  assert.equal(mk.plannedUsdCents, 40000);
  assert.equal(mk.actualUsdCents, 45000);
  assert.equal(mk.remainingUsdCents, -5000);
  assert.equal(mk.varianceUsdCents, 5000);
  assert.ok(Math.abs(mk.consumedRatio - 1.125) < 1e-9);
  assert.equal(view.plannedUsdCents, 140000);
  // Next month: the recurring hosting shows as upcoming in the estimate.
  const nextView = (await call(finApi, { query: { r: "budget", month: fin.monthFromIndex(fin.monthIndex(month) + 1) }, cookie: owner })).data;
  assert.equal(nextView.upcomingUsdCents, 5000);
  assert.equal(nextView.estimatedMonthEndUsdCents, 5000);

  assert.equal((await call(finApi, { method: "PATCH", query: { r: "target" }, cookie: mgr, body: { month, revenue: "5000" } })).status, 403);
  assert.equal((await call(finApi, { method: "PATCH", query: { r: "rates" }, cookie: mgr, body: { commissionPct: "1", processingPct: "1" } })).status, 403);
  const planner = await staff("seretusol", "manager");
  const pt = await call(finApi, { method: "PATCH", query: { r: "target" }, cookie: planner, body: { month: fin.monthFromIndex(fin.monthIndex(month) + 2), revenue: "100" } });
  assert.equal(pt.status, 200);
  await call(finApi, { method: "PATCH", query: { r: "target" }, cookie: owner, body: { month, revenue: "5000", profit: "1000" } });
  assert.equal((await call(finApi, { method: "PATCH", query: { r: "rates" }, cookie: owner, body: { commissionPct: "10", processingPct: "120" } })).data.error, "invalid_percent");
  await call(finApi, { method: "PATCH", query: { r: "rates" }, cookie: owner, body: { commissionPct: "10", processingPct: "3.5" } });

  const opp = await wonDeal("Cliente Cuatro", 1500);
  const callsBefore = mock.calls.length;
  const p = await call(finApi, { query: { r: "projections", month }, cookie: mgr });
  assert.equal(p.status, 200);
  assert.equal(p.data.progress.revenue.target, 500000);
  assert.equal(p.data.suggested.commissionPct, 10);
  assert.equal(p.data.suggested.ticketCents, 150000);
  assert.ok(p.data.breakEven.reachable);
  assert.equal(p.data.figures.contractedUsdCents, 150000);
  const writes = mock.calls.slice(callsBefore).filter((c) => /^(set|zadd|sadd|lpush|del|incr)$/i.test(String(c[0])));
  assert.deepEqual(writes, [], "projections never write");
  const noProj = await staff("lector2", "manager", { ver: true });
  assert.equal((await call(finApi, { query: { r: "projections", month }, cookie: noProj })).status, 403);
  assert.ok(opp);
});

test("project profitability: direct costs only, contract and collected from the linked deal", async () => {
  const owner = await staff("randy", "owner");
  const { buildProject } = require("../api/_lib/project-create");
  const proj = buildProject("cliente-cinco", { businessName: "Cliente Cinco", startDate: "2026-12-01" }, "randy").project;
  await store.saveProject("cliente-cinco", proj);
  await store.addClientIdToIndex("cliente-cinco");
  const opp = await wonDeal("Cliente Cinco", 3000);
  await store.cmd(["set", "crm:projectopp:cliente-cinco", opp.id]);
  const today = new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10);
  await call(finApi, { method: "POST", query: { r: "expense" }, cookie: owner, body: { name: "Fotos", amount: "400", category: "produccion", date: today, kind: "variable", projectId: "cliente-cinco" } });
  await call(finApi, { method: "POST", query: { r: "expense" }, cookie: owner, body: { name: "Oficina", amount: "900", category: "administracion", date: today } });
  await call(finApi, { method: "POST", query: { r: "payment" }, cookie: owner, body: { oppId: opp.id, type: "anticipo", amount: "1000", date: today } });
  const r = await call(finApi, { query: { r: "profitability" }, cookie: owner });
  const row = r.data.projects.find((x) => x.clientId === "cliente-cinco");
  assert.equal(row.contractUsdCents, 300000);
  assert.equal(row.directCostsUsdCents, 40000, "company overhead is not a project cost");
  assert.equal(row.contributionUsdCents, 260000);
  assert.equal(row.collectedUsdCents, 100000);
});
