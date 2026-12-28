"use strict";

/* ====================================================================
   Finanzas — internal financial management (Phase 1: base + expenses).

   Money
     Every amount is stored as integer cents. USD is the reporting
     currency. A DOP amount needs the exchange rate (DOP per 1 USD) and
     the date of that rate; its USD value is computed once, when the
     record is saved, and stays fixed. No live rate is ever fetched.

   Keys (same Redis as the CRM, own fin:* namespace)
     fin:settings                 categories, commission %, processing %
     fin:exp:<id>                 one expense
     fin:exps                     zset of expense ids, score = expense
                                  date (ms, noon UTC)
     fin:rec:<id>                 a recurring expense template, with its
                                  versions ("vigente desde" a month)
     fin:recs                     set of template ids
     fin:rec:<id>:gen:<YYYY-MM>   SET NX -> expense id: one generated
                                  record per template and month
     fin:expenses-done:<YYYY-MM>  a person confirmed that the month's
                                  expenses are complete { complete, by, at }
     fin:audit                    list, newest first (capped)

   Recurring expenses are generated for a month the first time that
   month is read, and never for a month after the current one (future
   months are shown as upcoming, not stored). Generation is idempotent:
   the month key is reserved with NX before the record is written, and
   a reserved key whose record is missing is completed with the same id.
   Editing a template adds a version that applies from a month on; months
   already generated keep their records, which are edited one by one.

   Access (see access()): owner has everything; any other staff account
   has only the finance permissions the owner granted it on its user
   record (user.finance). Nothing here is reachable by client accounts
   or from a public endpoint.
   ==================================================================== */

const crypto = require("crypto");
const store = require("./store");

const { cmd } = store;

const PERMISSIONS = ["ver", "gastos", "ingresos", "proyecciones", "planificar"];
const DEFAULT_CATEGORIES = [
  ["ia", "Inteligencia artificial"],
  ["infraestructura", "Infraestructura tecnológica"],
  ["marketing", "Marketing y publicidad"],
  ["equipo", "Equipo y salarios"],
  ["comisiones", "Comisiones comerciales"],
  ["produccion", "Producción"],
  ["administracion", "Administración"],
  ["otros", "Otros gastos"],
];
const DEFAULT_GRANTS = ["seretusol"];
const CURRENCIES = ["USD", "DOP"];
const EXPENSE_STATUSES = ["planificado", "pendiente", "pagado"];
const KINDS = ["fijo", "variable"];
const FREQUENCIES = { mensual: 1, trimestral: 3, anual: 12 };
const MAX_CENTS = 100000000000; // 1,000 millones
const AUDIT_CAP = 5000;
const HISTORY_CAP = 50;
const TZ_OFFSET = "-04:00"; // America/Santo_Domingo, no DST

/* ---------- small helpers ---------- */

function genId(prefix) {
  return prefix + "-" + Date.now().toString(36) + "-" + crypto.randomBytes(4).toString("hex");
}

function clean(v, max) {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function cleanMultiline(v, max) {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

// "1,234.56", "1234.5", 1234.56 -> 123456. Null when not a valid amount.
function parseMoney(v) {
  if (typeof v === "number") v = String(v);
  if (typeof v !== "string") return null;
  const s = v.replace(/[,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac] = s.split(".");
  const cents = Number(whole) * 100 + Number(((frac || "") + "00").slice(0, 2));
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > MAX_CENTS) return null;
  return cents;
}

// DOP per 1 USD, up to 4 decimals, kept as a number.
function parseRate(v) {
  if (typeof v === "number") v = String(v);
  if (typeof v !== "string") return null;
  const s = v.replace(/[,\s]/g, "");
  if (!/^\d+(\.\d{1,4})?$/.test(s)) return null;
  const n = Number(s);
  return n > 0 && n < 100000 ? n : null;
}

function isDate(v) {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + "T12:00:00Z");
  return !isNaN(d) && d.toISOString().slice(0, 10) === v;
}

function isMonth(v) {
  return typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
}

function localToday() {
  return new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10);
}

function currentMonth() {
  return localToday().slice(0, 7);
}

function monthIndex(m) {
  const [y, mo] = m.split("-").map(Number);
  return y * 12 + (mo - 1);
}

function monthFromIndex(i) {
  return Math.floor(i / 12) + "-" + String((i % 12) + 1).padStart(2, "0");
}

function monthRange(m) {
  const start = Date.parse(m + "-01T00:00:00" + TZ_OFFSET);
  const end = Date.parse(monthFromIndex(monthIndex(m) + 1) + "-01T00:00:00" + TZ_OFFSET);
  return [start, end];
}

function dateScore(d) {
  return Date.parse(d + "T12:00:00" + TZ_OFFSET);
}

function lastDayOfMonth(m) {
  const [y, mo] = m.split("-").map(Number);
  return new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

function usdCents(cents, currency, rate) {
  return currency === "DOP" ? Math.round(cents / rate) : cents;
}

async function getJson(key) {
  const raw = await cmd(["get", key]);
  return raw ? JSON.parse(raw) : null;
}

async function setJson(key, value) {
  await cmd(["set", key, JSON.stringify(value)]);
}

/* ---------- settings, categories, access ---------- */

async function getSettings() {
  const s = await getJson("fin:settings");
  if (s) return s;
  return {
    categories: DEFAULT_CATEGORIES.map(([id, name]) => ({ id, name, archived: false })),
    commissionPct: 0,
    processingPct: 0,
    version: 0,
  };
}

// Owner only (checked by the caller). Categories can be renamed, added
// or archived, never deleted, so old expenses keep a valid category.
async function updateCategories(list, version, by) {
  const s = await getSettings();
  if (Number(version) !== s.version) return { error: "version_conflict" };
  if (!Array.isArray(list) || !list.length || list.length > 40) return { error: "invalid_categories" };
  const next = [];
  const seen = {};
  for (const c of list) {
    const name = clean(c && c.name, 60);
    if (!name) return { error: "invalid_categories" };
    let id = c.id && s.categories.some((o) => o.id === c.id) ? c.id : null;
    if (!id) id = "cat-" + crypto.randomBytes(3).toString("hex");
    if (seen[id]) return { error: "invalid_categories" };
    seen[id] = true;
    next.push({ id, name, archived: c.archived === true });
  }
  // Existing categories that were left out stay, archived.
  for (const o of s.categories) if (!seen[o.id]) next.push(Object.assign({}, o, { archived: true }));
  if (!next.some((c) => !c.archived)) return { error: "invalid_categories" };
  const before = s.categories;
  s.categories = next;
  s.version += 1;
  await setJson("fin:settings", s);
  await audit(by, "categories_updated", "settings", "categories", { categories: [before.map((c) => c.name), next.map((c) => c.name)] });
  return { settings: s };
}

// What a staff account may do here. Owner: everything. Anyone else:
// only what the owner granted on the account (user.finance).
function access(user) {
  if (!user || user.disabled) return { any: false };
  if (user.role === "owner") {
    return { any: true, owner: true, ver: true, gastos: true, ingresos: true, proyecciones: true, planificar: true };
  }
  // Accounts the owner authorized from the start (Randy, 19 Dec 2026):
  // full finance access until the owner sets their permissions by hand.
  const f = user.finance || (DEFAULT_GRANTS.indexOf(String(user.username || "").toLowerCase()) !== -1
    ? { ver: true, gastos: true, ingresos: true, proyecciones: true, planificar: true }
    : {});
  const a = { owner: false };
  PERMISSIONS.forEach((p) => { a[p] = f[p] === true; });
  // Managing expenses implies seeing them.
  a.any = PERMISSIONS.some((p) => a[p]);
  return a;
}

// The permissions an account has now (explicit, or the default grant).
function permissionsOf(user) {
  const a = access(user);
  const out = {};
  PERMISSIONS.forEach((p) => { out[p] = !!a[p]; });
  return out;
}

function cleanPermissions(input) {
  const out = {};
  PERMISSIONS.forEach((p) => { out[p] = !!(input && input[p] === true); });
  return out;
}

/* ---------- audit ---------- */

async function audit(by, action, entity, id, changes) {
  const entry = { at: new Date().toISOString(), by, action, entity, id, changes: changes || null };
  await cmd(["lpush", "fin:audit", JSON.stringify(entry)]);
  await cmd(["ltrim", "fin:audit", "0", String(AUDIT_CAP - 1)]);
}

async function listAudit(limit) {
  const raw = (await cmd(["lrange", "fin:audit", "0", String(Math.min(limit || 200, 500) - 1)])) || [];
  return raw.map((r) => JSON.parse(r));
}

function diff(before, after, fields) {
  const out = {};
  fields.forEach((f) => {
    const a = before[f] === undefined ? null : before[f];
    const b = after[f] === undefined ? null : after[f];
    if (JSON.stringify(a) !== JSON.stringify(b)) out[f] = [a, b];
  });
  return out;
}

/* ---------- validation shared by expenses and templates ---------- */

const EXPENSE_FIELDS = ["name", "description", "amountCents", "currency", "fxRate", "fxDate", "amountUsdCents",
  "category", "vendor", "date", "dueDate", "status", "paidAt", "kind", "projectId", "receiptUrl", "notes", "archived"];

async function validProject(projectId) {
  if (!projectId) return true;
  if (!/^[a-z0-9-]{2,64}$/.test(projectId)) return false;
  return Boolean(await store.getProject(projectId));
}

// Builds the money + descriptive part of an expense or template from
// input over a base. Returns {error} or {value}.
async function buildCommon(input, base, settings) {
  const v = Object.assign({}, base);
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k);
  if (has("name") || !base.name) {
    v.name = clean(input.name, 120);
    if (!v.name) return { error: "name_required" };
  }
  if (has("description")) v.description = cleanMultiline(input.description, 500);
  if (has("amount") || base.amountCents === undefined) {
    const c = parseMoney(input.amount);
    if (c === null) return { error: "invalid_amount" };
    v.amountCents = c;
  }
  if (has("currency") || !base.currency) {
    if (CURRENCIES.indexOf(input.currency || "USD") === -1) return { error: "invalid_currency" };
    v.currency = input.currency || "USD";
  }
  if (v.currency === "DOP") {
    if (has("fxRate") || !base.fxRate) {
      const r = parseRate(input.fxRate);
      if (r === null) return { error: "fx_rate_required" };
      v.fxRate = r;
    }
    if (has("fxDate") || !base.fxDate) {
      if (!isDate(input.fxDate)) return { error: "fx_date_required" };
      v.fxDate = input.fxDate;
    }
  } else {
    v.fxRate = null;
    v.fxDate = null;
  }
  v.amountUsdCents = usdCents(v.amountCents, v.currency, v.fxRate);
  if (has("category") || !base.category) {
    const cat = settings.categories.find((c) => c.id === input.category);
    // An archived category stays valid on a record that already has it.
    if (!cat || (cat.archived && base.category !== cat.id)) return { error: "invalid_category" };
    v.category = cat.id;
  }
  if (has("vendor")) v.vendor = clean(input.vendor, 120);
  if (has("kind") || !base.kind) {
    if (KINDS.indexOf(input.kind || "fijo") === -1) return { error: "invalid_kind" };
    v.kind = input.kind || "fijo";
  }
  if (has("projectId")) {
    const p = clean(input.projectId, 64) || null;
    if (!(await validProject(p))) return { error: "invalid_project" };
    v.projectId = p;
  }
  if (has("notes")) v.notes = cleanMultiline(input.notes, 1000);
  return { value: v };
}

/* ---------- expenses ---------- */

async function getExpense(id) {
  if (typeof id !== "string" || !/^[a-z]+-[a-z0-9-]+$/.test(id)) return null;
  return getJson("fin:exp:" + id);
}

async function saveExpense(e) {
  await setJson("fin:exp:" + e.id, e);
  await cmd(["zadd", "fin:exps", String(dateScore(e.date)), e.id]);
}

async function applyExpenseFields(input, base, settings, isNew) {
  const r = await buildCommon(input, base, settings);
  if (r.error) return r;
  const v = r.value;
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k);
  if (has("date") || isNew) {
    if (!isDate(input.date)) return { error: "invalid_date" };
    v.date = input.date;
  }
  if (has("dueDate")) {
    if (input.dueDate && !isDate(input.dueDate)) return { error: "invalid_due_date" };
    v.dueDate = input.dueDate || null;
  }
  if (has("status") || isNew) {
    const st = input.status || "pendiente";
    if (EXPENSE_STATUSES.indexOf(st) === -1) return { error: "invalid_status" };
    if (st === "pagado" && v.status !== "pagado") {
      const paidAt = input.paidAt || localToday();
      if (!isDate(paidAt)) return { error: "invalid_paid_at" };
      v.paidAt = paidAt;
    } else if (st === "pagado" && has("paidAt")) {
      if (!isDate(input.paidAt)) return { error: "invalid_paid_at" };
      v.paidAt = input.paidAt;
    } else if (st !== "pagado") {
      v.paidAt = null;
    }
    v.status = st;
  }
  if (has("receiptUrl")) {
    const u = clean(input.receiptUrl, 500);
    if (u && !/^https:\/\/[^\s]+$/i.test(u)) return { error: "invalid_receipt_url" };
    v.receiptUrl = u || null;
  }
  return { value: v };
}

async function createExpense(input, by) {
  const settings = await getSettings();
  const base = { description: "", vendor: "", dueDate: null, projectId: null, receiptUrl: null, notes: "", paidAt: null };
  const r = await applyExpenseFields(input || {}, base, settings, true);
  if (r.error) return r;
  const now = new Date().toISOString();
  const e = Object.assign(r.value, {
    id: genId("exp"),
    recurringId: null,
    recurringMonth: null,
    archived: false,
    version: 1,
    createdAt: now,
    createdBy: by,
    updatedAt: now,
    updatedBy: by,
    history: [{ at: now, by, action: "created" }],
  });
  await saveExpense(e);
  await audit(by, "expense_created", "expense", e.id, { name: [null, e.name], amountUsdCents: [null, e.amountUsdCents], date: [null, e.date] });
  return { expense: e };
}

async function updateExpense(id, input, version, by) {
  const e = await getExpense(id);
  if (!e) return { error: "not_found" };
  if (Number(version) !== e.version) return { error: "version_conflict" };
  const before = Object.assign({}, e);
  let next;
  if (Object.prototype.hasOwnProperty.call(input, "archived") && Object.keys(input).length === 1) {
    next = Object.assign({}, e, { archived: input.archived === true });
  } else {
    if (e.archived) return { error: "archived" };
    const settings = await getSettings();
    const r = await applyExpenseFields(input, e, settings, false);
    if (r.error) return r;
    next = r.value;
  }
  const changes = diff(before, next, EXPENSE_FIELDS);
  if (!Object.keys(changes).length) return { expense: e };
  const now = new Date().toISOString();
  next.version = e.version + 1;
  next.updatedAt = now;
  next.updatedBy = by;
  next.history = [{ at: now, by, action: "updated", fields: Object.keys(changes) }].concat(e.history || []).slice(0, HISTORY_CAP);
  await saveExpense(next);
  await audit(by, changes.archived ? (next.archived ? "expense_archived" : "expense_restored") : "expense_updated", "expense", id, changes);
  return { expense: next };
}

async function listExpensesInMonth(month) {
  const [start, end] = monthRange(month);
  const ids = (await cmd(["zrangebyscore", "fin:exps", String(start), "(" + end])) || [];
  const list = await Promise.all(ids.map((i) => getExpense(i)));
  return list.filter(Boolean);
}

function totals(expenses) {
  const t = { totalUsdCents: 0, paidUsdCents: 0, unpaidUsdCents: 0, plannedUsdCents: 0, fixedUsdCents: 0, variableUsdCents: 0, byCategory: {}, count: 0 };
  expenses.forEach((e) => {
    if (e.archived) return;
    const c = e.amountUsdCents;
    t.count += 1;
    t.totalUsdCents += c;
    if (e.status === "pagado") t.paidUsdCents += c;
    else if (e.status === "pendiente") t.unpaidUsdCents += c;
    else t.plannedUsdCents += c;
    if (e.kind === "variable") t.variableUsdCents += c;
    else t.fixedUsdCents += c;
    t.byCategory[e.category] = (t.byCategory[e.category] || 0) + c;
  });
  return t;
}

// Distinct concepts (expense names) already used, newest first, so the
// same line item is written the same way every month.
async function listConcepts() {
  const ids = (await cmd(["zrevrange", "fin:exps", "0", "399"])) || [];
  const list = (await Promise.all(ids.map((i) => getExpense(i)))).filter(Boolean);
  const templates = await listTemplates();
  const seen = {};
  const out = [];
  const add = (name, category) => {
    const k = name.trim().toLowerCase();
    if (!k || seen[k]) return;
    seen[k] = true;
    out.push({ name: name.trim(), category });
  };
  templates.forEach((t) => { const v = t.versions[t.versions.length - 1]; add(v.name, v.category); });
  list.forEach((e) => add(e.name, e.category));
  return out.slice(0, 300);
}

/* ---------- the month's expenses are complete, says a person ---------- */

async function expensesConfirmation(month) {
  const c = await getJson("fin:expenses-done:" + month);
  return c && c.complete ? c : null;
}

async function confirmExpenses(month, complete, by) {
  if (!isMonth(month) || monthIndex(month) > monthIndex(currentMonth())) return { error: "invalid_month" };
  const before = await expensesConfirmation(month);
  if (Boolean(before) === complete) return { confirmation: before };
  const value = { complete, by, at: new Date().toISOString() };
  await setJson("fin:expenses-done:" + month, value);
  await audit(by, complete ? "expenses_confirmed" : "expenses_reopened", "month", month, null);
  return { confirmation: complete ? value : null };
}

/* ---------- recurring templates ---------- */

async function getTemplate(id) {
  if (typeof id !== "string" || !/^rec-[a-z0-9-]+$/.test(id)) return null;
  return getJson("fin:rec:" + id);
}

async function listTemplates() {
  const ids = (await cmd(["smembers", "fin:recs"])) || [];
  const list = await Promise.all(ids.map((i) => getTemplate(i)));
  return list.filter(Boolean).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}

const TEMPLATE_FIELDS = ["name", "description", "amountCents", "currency", "fxRate", "fxDate", "amountUsdCents",
  "category", "vendor", "kind", "projectId", "notes", "dayOfMonth"];

function templateDue(t, month) {
  const i = monthIndex(month);
  const s = monthIndex(t.startMonth);
  if (i < s) return false;
  if (t.endMonth && i > monthIndex(t.endMonth)) return false;
  return (i - s) % FREQUENCIES[t.frequency] === 0;
}

function versionFor(t, month) {
  let v = null;
  t.versions.forEach((ver) => { if (monthIndex(ver.from) <= monthIndex(month)) v = ver; });
  return v;
}

async function createTemplate(input, by) {
  input = input || {};
  const settings = await getSettings();
  const r = await buildCommon(input, { description: "", vendor: "", projectId: null, notes: "" }, settings);
  if (r.error) return r;
  if (!FREQUENCIES[input.frequency]) return { error: "invalid_frequency" };
  if (!isMonth(input.startMonth)) return { error: "invalid_start_month" };
  if (input.endMonth && (!isMonth(input.endMonth) || monthIndex(input.endMonth) < monthIndex(input.startMonth))) return { error: "invalid_end_month" };
  const day = Number(input.dayOfMonth || 1);
  if (!Number.isInteger(day) || day < 1 || day > 31) return { error: "invalid_day" };
  const now = new Date().toISOString();
  const fields = Object.assign(r.value, { dayOfMonth: day });
  const t = {
    id: genId("rec"),
    frequency: input.frequency,
    startMonth: input.startMonth,
    endMonth: input.endMonth || null,
    archived: false,
    versions: [Object.assign({ from: input.startMonth }, fields)],
    version: 1,
    createdAt: now,
    createdBy: by,
    updatedAt: now,
    updatedBy: by,
  };
  await setJson("fin:rec:" + t.id, t);
  await cmd(["sadd", "fin:recs", t.id]);
  await audit(by, "recurring_created", "recurring", t.id, { name: [null, fields.name], amountUsdCents: [null, fields.amountUsdCents], frequency: [null, t.frequency], startMonth: [null, t.startMonth] });
  return { template: t };
}

// Changes apply from `from` (default: the first month not generated
// yet, never before the current month). Generated months keep their
// records. endMonth / archived end the series; nothing is deleted.
async function updateTemplate(id, input, version, by) {
  const t = await getTemplate(id);
  if (!t) return { error: "not_found" };
  if (Number(version) !== t.version) return { error: "version_conflict" };
  input = input || {};
  const before = { endMonth: t.endMonth, archived: t.archived };
  const now = new Date().toISOString();
  const changes = {};
  if (Object.prototype.hasOwnProperty.call(input, "archived")) t.archived = input.archived === true;
  if (Object.prototype.hasOwnProperty.call(input, "endMonth")) {
    if (input.endMonth && (!isMonth(input.endMonth) || monthIndex(input.endMonth) < monthIndex(t.startMonth))) return { error: "invalid_end_month" };
    t.endMonth = input.endMonth || null;
  }
  Object.assign(changes, diff(before, t, ["endMonth", "archived"]));
  const fieldKeys = ["name", "description", "amount", "currency", "fxRate", "fxDate", "category", "vendor", "kind", "projectId", "notes", "dayOfMonth"];
  const touched = fieldKeys.filter((k) => Object.prototype.hasOwnProperty.call(input, k));
  let appliesFrom = null;
  if (touched.length) {
    if (t.archived) return { error: "archived" };
    const cur = currentMonth();
    let from = input.from || cur;
    if (!isMonth(from)) return { error: "invalid_from" };
    if (monthIndex(from) < monthIndex(cur)) return { error: "from_in_past" };
    // Skip months already generated: their records don't change.
    while (await cmd(["get", "fin:rec:" + id + ":gen:" + from])) from = monthFromIndex(monthIndex(from) + 1);
    const latest = versionFor(t, from) || t.versions[0];
    const settings = await getSettings();
    const r = await buildCommon(input, Object.assign({}, latest), settings);
    if (r.error) return r;
    const day = Object.prototype.hasOwnProperty.call(input, "dayOfMonth") ? Number(input.dayOfMonth) : latest.dayOfMonth;
    if (!Number.isInteger(day) || day < 1 || day > 31) return { error: "invalid_day" };
    const ver = Object.assign(r.value, { dayOfMonth: day, from });
    delete ver.history;
    const vc = diff(latest, ver, TEMPLATE_FIELDS);
    if (Object.keys(vc).length) {
      t.versions = t.versions.filter((x) => monthIndex(x.from) < monthIndex(from)).concat([ver]);
      Object.assign(changes, vc);
      appliesFrom = from;
    }
  }
  if (!Object.keys(changes).length) return { template: t, appliesFrom: null };
  t.version += 1;
  t.updatedAt = now;
  t.updatedBy = by;
  await setJson("fin:rec:" + t.id, t);
  await audit(by, "recurring_updated", "recurring", t.id, Object.assign({}, changes, appliesFrom ? { appliesFrom: [null, appliesFrom] } : {}));
  return { template: t, appliesFrom };
}

// Creates this month's record for every due template, once. Never for
// a month after the current one.
async function ensureRecurring(month, by) {
  if (!isMonth(month) || monthIndex(month) > monthIndex(currentMonth())) return 0;
  const templates = await listTemplates();
  let created = 0;
  for (const t of templates) {
    if (t.archived || !templateDue(t, month)) continue;
    const ver = versionFor(t, month);
    if (!ver) continue;
    const key = "fin:rec:" + t.id + ":gen:" + month;
    const newId = genId("exp");
    const won = await cmd(["set", key, newId, "NX"]);
    const id = won === "OK" ? newId : await cmd(["get", key]);
    if (won !== "OK" && (await getExpense(id))) continue;
    const day = String(Math.min(ver.dayOfMonth, lastDayOfMonth(month))).padStart(2, "0");
    const now = new Date().toISOString();
    const e = {
      id,
      name: ver.name,
      description: ver.description || "",
      amountCents: ver.amountCents,
      currency: ver.currency,
      fxRate: ver.fxRate || null,
      fxDate: ver.fxDate || null,
      amountUsdCents: ver.amountUsdCents,
      category: ver.category,
      vendor: ver.vendor || "",
      date: month + "-" + day,
      dueDate: null,
      status: "pendiente",
      paidAt: null,
      kind: ver.kind,
      projectId: ver.projectId || null,
      receiptUrl: null,
      notes: ver.notes || "",
      recurringId: t.id,
      recurringMonth: month,
      archived: false,
      version: 1,
      createdAt: now,
      createdBy: "recurrente",
      updatedAt: now,
      updatedBy: "recurrente",
      history: [{ at: now, by: "recurrente", action: "generated", from: t.id }],
    };
    await saveExpense(e);
    await audit(by || "sistema", "recurring_generated", "expense", id, { recurringId: [null, t.id], month: [null, month] });
    created += 1;
  }
  return created;
}

// Templates due in a month that has no record yet (future months, or
// the current month before it is read): what is still to come.
async function upcomingRecurring(month) {
  const templates = await listTemplates();
  const out = [];
  for (const t of templates) {
    if (t.archived || !templateDue(t, month)) continue;
    if (await cmd(["get", "fin:rec:" + t.id + ":gen:" + month])) continue;
    const ver = versionFor(t, month);
    if (!ver) continue;
    out.push({ recurringId: t.id, name: ver.name, amountUsdCents: ver.amountUsdCents, amountCents: ver.amountCents, currency: ver.currency, category: ver.category, kind: ver.kind, dayOfMonth: ver.dayOfMonth });
  }
  return out;
}

module.exports = {
  PERMISSIONS,
  DEFAULT_CATEGORIES,
  CURRENCIES,
  EXPENSE_STATUSES,
  KINDS,
  FREQUENCIES,
  parseMoney,
  parseRate,
  isMonth,
  currentMonth,
  monthIndex,
  monthFromIndex,
  access,
  cleanPermissions,
  permissionsOf,
  listConcepts,
  getSettings,
  updateCategories,
  audit,
  listAudit,
  getExpense,
  createExpense,
  updateExpense,
  listExpensesInMonth,
  expensesConfirmation,
  confirmExpenses,
  totals,
  getTemplate,
  listTemplates,
  createTemplate,
  updateTemplate,
  ensureRecurring,
  upcomingRecurring,
};
