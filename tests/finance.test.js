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
  assert.deepEqual(g.data.finance, { ver: true, gastos: false, ingresos: false, proyecciones: false });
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
  assert.equal((await call(finApi, { method: "PATCH", query: { r: "categories" }, cookie: mgr, body: { version: 0, categories: cats } })).status, 403);
  const r = await call(finApi, { method: "PATCH", query: { r: "categories" }, cookie: owner, body: { version: 0, categories: cats } });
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
