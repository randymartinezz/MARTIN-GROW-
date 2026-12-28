"use strict";

/* ====================================================================
   Finanzas — revenue, the financial summary, budgets, targets and
   project profitability (Phases 2 and 3).

   Three figures that are never added together:
     contracted   won opportunities (stage "ganado"), by closing date
     collected    payment records, by payment date, refunds subtracted
     receivable   per won deal: contracted - net collected (never < 0)

   A won deal is not a payment. Payments are separate records linked to
   one opportunity; recording them updates the deal's payment status
   (pendiente / parcial / pagado) but never its sales stage.

   Keys
     fin:pay:<id>                one payment (or refund)
     fin:pays                    zset, score = payment date
     fin:opp:<oppId>:pays        set of payment ids of a deal
     fin:payref:<method>:<ref>   SET NX: an external reference is
                                 recorded once (idempotent)
     fin:contract:<oppId>        exchange rate of a DOP contract
     fin:budget:<YYYY-MM>        budget per category (owner)
     fin:target:<YYYY-MM>        revenue and profit targets (owner)
   ==================================================================== */

const crypto = require("crypto");
const store = require("./store");
const fin = require("./finance");
const pipeline = require("./crm-pipeline");
const crm = require("./crm");
const calc = require("../../admin/finance-calc.js");

const { cmd } = store;

const PAYMENT_TYPES = ["anticipo", "parcial", "final", "reembolso", "otro"];
const PAYMENT_METHODS = ["transferencia", "efectivo", "tarjeta", "stripe", "otro", "por_confirmar"];
const HISTORY_CAP = 50;
const TZ_OFFSET = "-04:00";

function genId(prefix) {
  return prefix + "-" + Date.now().toString(36) + "-" + crypto.randomBytes(4).toString("hex");
}

function clean(v, max) {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function isDate(v) {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + "T12:00:00Z");
  return !isNaN(d) && d.toISOString().slice(0, 10) === v;
}

function monthRange(m) {
  const start = Date.parse(m + "-01T00:00:00" + TZ_OFFSET);
  const end = Date.parse(fin.monthFromIndex(fin.monthIndex(m) + 1) + "-01T00:00:00" + TZ_OFFSET);
  return [start, end];
}

function localToday() {
  return new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10);
}

async function getJson(key) {
  const raw = await cmd(["get", key]);
  return raw ? JSON.parse(raw) : null;
}

async function setJson(key, value) {
  await cmd(["set", key, JSON.stringify(value)]);
}

function signed(p) {
  return p.type === "reembolso" ? -p.amountUsdCents : p.amountUsdCents;
}

/* ---------- contracts (won deals) ---------- */

async function getContractRate(oppId) {
  return getJson("fin:contract:" + oppId);
}

async function setContractRate(oppId, input, by) {
  const opp = await pipeline.getOpp(oppId);
  if (!opp) return { error: "not_found" };
  if (opp.currency !== "DOP") return { error: "not_dop" };
  const rate = fin.parseRate(input.fxRate);
  if (rate === null) return { error: "fx_rate_required" };
  if (!isDate(input.fxDate)) return { error: "fx_date_required" };
  const before = await getContractRate(oppId);
  const value = { fxRate: rate, fxDate: input.fxDate, updatedAt: new Date().toISOString(), updatedBy: by };
  await setJson("fin:contract:" + oppId, value);
  await fin.audit(by, "contract_rate_set", "opportunity", oppId, { fxRate: [before ? before.fxRate : null, rate] });
  return { contract: value };
}

// Contract value of a deal in USD cents, or null when it is in DOP and
// no rate was recorded for it yet (shown as such, never guessed).
function contractUsd(opp, rate) {
  if (opp.value === null || opp.value === undefined) return null;
  const cents = Math.round(Number(opp.value) * 100);
  if (opp.currency === "DOP") return rate ? Math.round(cents / rate.fxRate) : null;
  return cents;
}

function closedMs(opp) {
  return Date.parse(opp.closedAt || opp.stageChangedAt || "");
}

/* ---------- payments ---------- */

async function getPayment(id) {
  if (typeof id !== "string" || !/^pay-[a-z0-9-]+$/.test(id)) return null;
  return getJson("fin:pay:" + id);
}

async function paymentsForOpp(oppId) {
  const ids = (await cmd(["smembers", "fin:opp:" + oppId + ":pays"])) || [];
  return (await Promise.all(ids.map(getPayment))).filter(Boolean);
}

async function indexPayment(p) {
  if (p.date) {
    await cmd(["zadd", "fin:pays", String(Date.parse(p.date + "T12:00:00" + TZ_OFFSET)), p.id]);
    await cmd(["srem", "fin:pays:undated", p.id]);
  } else {
    await cmd(["zrem", "fin:pays", p.id]);
    await cmd(["sadd", "fin:pays:undated", p.id]);
  }
}

async function undatedPayments() {
  const ids = (await cmd(["smembers", "fin:pays:undated"])) || [];
  return (await Promise.all(ids.map(getPayment))).filter((p) => p && !p.date);
}

// Net collected on a deal (refunds subtracted, voided payments ignored),
// optionally leaving one payment out (the one being edited).
async function collectedForOpp(oppId, exceptId) {
  const pays = (await paymentsForOpp(oppId)).filter((p) => !p.archived && p.id !== exceptId);
  return pays.reduce((s, p) => s + signed(p), 0);
}

// A payment can't take a deal past its contract value. Refunds and deals
// without a known USD value are not limited here.
async function checkBalance(opp, payment, exceptId) {
  if (payment.type === "reembolso") return null;
  const contract = contractUsd(opp, opp.currency === "DOP" ? await getContractRate(opp.id) : null);
  if (contract === null) return null;
  const balance = contract - (await collectedForOpp(opp.id, exceptId));
  if (payment.amountUsdCents > balance) return { error: "exceeds_balance", balanceUsdCents: Math.max(0, balance) };
  return null;
}

async function paymentsInRange(start, end) {
  const ids = (await cmd(["zrangebyscore", "fin:pays", String(start), "(" + end])) || [];
  return (await Promise.all(ids.map(getPayment))).filter(Boolean);
}

function validatePayment(input, base) {
  const v = Object.assign({}, base);
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k);
  if (has("type") || !base.type) {
    if (PAYMENT_TYPES.indexOf(input.type) === -1) return { error: "invalid_payment_type" };
    v.type = input.type;
  }
  if (has("amount") || base.amountCents === undefined) {
    const c = fin.parseMoney(input.amount);
    if (c === null) return { error: "invalid_amount" };
    v.amountCents = c;
  }
  if (has("currency") || !base.currency) {
    const cur = input.currency || "USD";
    if (fin.CURRENCIES.indexOf(cur) === -1) return { error: "invalid_currency" };
    v.currency = cur;
  }
  if (v.currency === "DOP") {
    if (has("fxRate") || !base.fxRate) {
      const r = fin.parseRate(input.fxRate);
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
  v.amountUsdCents = v.currency === "DOP" ? Math.round(v.amountCents / v.fxRate) : v.amountCents;
  // A payment whose date isn't confirmed yet is recorded without one
  // (never guessed): it counts toward the client's balance but not toward
  // any month until the date is set.
  if (input.dateUnknown === true) v.date = null;
  else if (has("date") || base.date === undefined) {
    if (!isDate(input.date)) return { error: "invalid_date" };
    v.date = input.date;
  }
  if (has("method") || !base.method) {
    const m = input.method || "transferencia";
    if (PAYMENT_METHODS.indexOf(m) === -1) return { error: "invalid_method" };
    v.method = m;
  }
  if (has("reference")) v.reference = clean(input.reference, 120);
  if (has("notes")) v.notes = typeof input.notes === "string" ? input.notes.trim().slice(0, 1000) : "";
  return { value: v };
}

// Keeps the deal's payment status in step with its payment records.
async function syncOppPaymentStatus(oppId, by) {
  const opp = await pipeline.getOpp(oppId);
  if (!opp) return;
  const pays = (await paymentsForOpp(oppId)).filter((p) => !p.archived);
  if (!pays.length) return;
  const net = pays.reduce((s, p) => s + signed(p), 0);
  const contract = contractUsd(opp, await getContractRate(oppId));
  let status = "pendiente";
  if (net > 0) status = contract !== null && net >= contract ? "pagado" : "parcial";
  const from = (opp.payment && opp.payment.status) || "sin_registrar";
  if (from === status && opp.payment && opp.payment.source === "finanzas") return;
  opp.payment = { status, note: "Calculado desde Finanzas", source: "finanzas", updatedAt: new Date().toISOString(), updatedBy: by };
  opp.updatedAt = opp.payment.updatedAt;
  opp.updatedBy = by;
  opp.version = (opp.version || 1) + 1;
  await cmd(["set", "crm:opp:" + opp.id, JSON.stringify(opp)]);
  if (from !== status) await crm.logActivity(opp.contactId, "payment_status_changed", by, { oppId: opp.id, from, to: status });
}

async function createPayment(input, by) {
  input = input || {};
  const opp = await pipeline.getOpp(input.oppId);
  if (!opp) return { error: "invalid_opportunity" };
  if (opp.stage === "perdido") return { error: "opportunity_lost" };
  const r = validatePayment(input, { reference: "", notes: "" });
  if (r.error) return r;
  const p = r.value;
  const over = await checkBalance(opp, p);
  if (over) return over;
  const id = genId("pay");
  // An external reference (transfer number, Stripe id) counts once.
  if (p.reference) {
    const key = "fin:payref:" + p.method + ":" + p.reference.toLowerCase();
    const won = await cmd(["set", key, id, "NX"]);
    if (won !== "OK") return { error: "duplicate_reference", paymentId: await cmd(["get", key]) };
  }
  const now = new Date().toISOString();
  Object.assign(p, {
    id,
    oppId: opp.id,
    contactId: opp.contactId,
    archived: false,
    version: 1,
    createdAt: now,
    createdBy: by,
    updatedAt: now,
    updatedBy: by,
    history: [{ at: now, by, action: "created" }],
  });
  await setJson("fin:pay:" + id, p);
  await indexPayment(p);
  await cmd(["sadd", "fin:opp:" + opp.id + ":pays", id]);
  await fin.audit(by, "payment_created", "payment", id, { oppId: [null, opp.id], type: [null, p.type], amountUsdCents: [null, p.amountUsdCents], date: [null, p.date], method: [null, p.method] });
  await syncOppPaymentStatus(opp.id, by);
  return { payment: p };
}

// Edit or void (archived). A voided payment stops counting; nothing is
// deleted. The reference stays reserved so it can't be recorded twice.
async function updatePayment(id, input, version, by) {
  const p = await getPayment(id);
  if (!p) return { error: "not_found" };
  if (Number(version) !== p.version) return { error: "version_conflict" };
  input = input || {};
  let next;
  if (Object.prototype.hasOwnProperty.call(input, "archived") && Object.keys(input).length === 1) {
    next = Object.assign({}, p, { archived: input.archived === true });
    if (p.archived && !next.archived) {
      const opp = await pipeline.getOpp(p.oppId);
      const over = opp ? await checkBalance(opp, next, p.id) : null;
      if (over) return over;
    }
  } else {
    if (p.archived) return { error: "archived" };
    const r = validatePayment(Object.assign({}, input, { reference: undefined }), p);
    if (r.error) return r;
    next = r.value;
    next.reference = p.reference;
    const opp = await pipeline.getOpp(p.oppId);
    const over = opp ? await checkBalance(opp, next, p.id) : null;
    if (over) return over;
  }
  const fields = ["type", "amountCents", "currency", "fxRate", "fxDate", "amountUsdCents", "date", "method", "notes", "archived"];
  const changes = {};
  fields.forEach((f) => { if (JSON.stringify(p[f]) !== JSON.stringify(next[f])) changes[f] = [p[f] === undefined ? null : p[f], next[f]]; });
  if (!Object.keys(changes).length) return { payment: p };
  const now = new Date().toISOString();
  next.version = p.version + 1;
  next.updatedAt = now;
  next.updatedBy = by;
  next.history = [{ at: now, by, action: "updated", fields: Object.keys(changes) }].concat(p.history || []).slice(0, HISTORY_CAP);
  await setJson("fin:pay:" + id, next);
  await indexPayment(next);
  await fin.audit(by, changes.archived ? (next.archived ? "payment_voided" : "payment_restored") : "payment_updated", "payment", id, changes);
  await syncOppPaymentStatus(p.oppId, by);
  return { payment: next };
}

/* ---------- receivables and deals ---------- */

async function contactLabel(contactId, cache) {
  if (!contactId) return "";
  if (cache[contactId] !== undefined) return cache[contactId];
  const c = await crm.getContact(contactId);
  cache[contactId] = c ? (c.company || c.name || "") : "";
  return cache[contactId];
}

// Every won deal with its contract, net collected and balance.
async function receivables() {
  const opps = (await pipeline.listOpps()).filter((o) => o.stage === "ganado");
  const cache = {};
  const rows = [];
  for (const o of opps) {
    const rate = o.currency === "DOP" ? await getContractRate(o.id) : null;
    const contract = contractUsd(o, rate);
    const pays = (await paymentsForOpp(o.id)).filter((p) => !p.archived);
    const collected = pays.reduce((s, p) => s + signed(p), 0);
    rows.push({
      oppId: o.id,
      title: o.title || "",
      client: await contactLabel(o.contactId, cache),
      contactId: o.contactId,
      closedAt: o.closedAt || o.stageChangedAt || null,
      value: o.value,
      currency: o.currency,
      contractRate: rate,
      contractUsdCents: contract,
      collectedUsdCents: collected,
      balanceUsdCents: contract === null ? null : Math.max(0, contract - collected),
      overpaidUsdCents: contract === null ? 0 : Math.max(0, collected - contract),
      paymentStatus: (o.payment && o.payment.status) || "sin_registrar",
      payments: pays.length,
      projectClientId: o.projectClientId || null,
    });
  }
  return rows.sort((a, b) => (a.closedAt < b.closedAt ? 1 : -1));
}

// Deals a payment can be recorded against: won first, then open ones.
async function payableDeals() {
  const opps = (await pipeline.listOpps()).filter((o) => o.stage !== "perdido");
  const cache = {};
  const out = [];
  for (const o of opps) out.push({ oppId: o.id, title: o.title || "", client: await contactLabel(o.contactId, cache), stage: o.stage, value: o.value, currency: o.currency });
  return out.sort((a, b) => (a.stage === "ganado" ? 0 : 1) - (b.stage === "ganado" ? 0 : 1));
}

async function paymentsInMonth(month) {
  const [start, end] = monthRange(month);
  const list = await paymentsInRange(start, end);
  const cache = {};
  const titles = {};
  for (const p of list) {
    p.client = await contactLabel(p.contactId, cache);
    if (titles[p.oppId] === undefined) { const o = await pipeline.getOpp(p.oppId); titles[p.oppId] = o ? o.title || "" : ""; }
    p.oppTitle = titles[p.oppId];
  }
  return list.sort((a, b) => (a.date < b.date ? 1 : -1));
}

/* ---------- summary ---------- */

async function monthFigures(month, opps, by) {
  const [start, end] = monthRange(month);
  let contracted = 0;
  let contractedCount = 0;
  let contractedWithoutRate = 0;
  for (const o of opps) {
    if (o.stage !== "ganado") continue;
    const t = closedMs(o);
    if (!(t >= start && t < end)) continue;
    contractedCount += 1;
    const c = contractUsd(o, o.currency === "DOP" ? await getContractRate(o.id) : null);
    if (c === null) contractedWithoutRate += 1;
    else contracted += c;
  }
  const pays = (await paymentsInRange(start, end)).filter((p) => !p.archived);
  const collected = pays.reduce((s, p) => s + signed(p), 0);
  const refunds = pays.filter((p) => p.type === "reembolso").reduce((s, p) => s + p.amountUsdCents, 0);
  await fin.ensureRecurring(month, by);
  const t = fin.totals(await fin.listExpensesInMonth(month));
  return {
    month,
    contractedUsdCents: contracted,
    contractedCount,
    contractedWithoutValue: contractedWithoutRate,
    collectedUsdCents: collected,
    refundsUsdCents: refunds,
    expensesUsdCents: t.totalUsdCents,
    expensesPaidUsdCents: t.paidUsdCents,
    fixedUsdCents: t.fixedUsdCents,
    variableUsdCents: t.variableUsdCents,
    byCategory: t.byCategory,
    projectedProfitUsdCents: contracted - t.totalUsdCents,
    cashFlowUsdCents: collected - t.paidUsdCents,
    // Operating profit on what was actually collected (target tracking).
    realProfitUsdCents: collected - t.totalUsdCents,
    marginRatio: contracted > 0 ? (contracted - t.totalUsdCents) / contracted : null,
  };
}

async function averageTicket() {
  const since = Date.now() - 90 * 86400e3;
  const opps = (await pipeline.listOpps()).filter((o) => o.stage === "ganado" && closedMs(o) >= since);
  let sum = 0;
  let n = 0;
  for (const o of opps) {
    const c = contractUsd(o, o.currency === "DOP" ? await getContractRate(o.id) : null);
    if (c) { sum += c; n += 1; }
  }
  return { ticketUsdCents: n ? Math.round(sum / n) : 0, deals: n };
}

async function summary(month, by) {
  const opps = await pipeline.listOpps();
  const cur = await monthFigures(month, opps, by);
  const history = [];
  for (let i = 5; i >= 1; i--) history.push(await monthFigures(fin.monthFromIndex(fin.monthIndex(month) - i), opps, by));
  history.push(cur);
  const rec = await receivables();
  const receivable = rec.reduce((s, r) => s + (r.balanceUsdCents || 0), 0);
  const undated = (await undatedPayments()).filter((p) => !p.archived);
  const target = await getTarget(month);
  const ticket = await averageTicket();
  return {
    month,
    current: cur,
    history,
    receivableUsdCents: receivable,
    receivableDeals: rec.filter((r) => r.balanceUsdCents > 0).length,
    // Payments recorded without a confirmed date: real money, not yet
    // assigned to a month.
    undatedCollectedUsdCents: undated.reduce((s, p) => s + signed(p), 0),
    undatedPayments: undated.length,
    dealsWithoutRate: rec.filter((r) => r.contractUsdCents === null && r.value !== null).length,
    target: target ? {
      revenue: calc.targetProgress(target.revenueCents, cur.collectedUsdCents, ticket.ticketUsdCents),
      profit: calc.targetProgress(target.profitCents, cur.realProfitUsdCents, 0),
    } : null,
    ticket,
    // Until a person says so, profit and margin are not known.
    expensesConfirmed: Boolean(await fin.expensesConfirmation(month)),
  };
}

/* ---------- budgets and targets ---------- */

async function getBudget(month) {
  return (await getJson("fin:budget:" + month)) || { month, amounts: {}, version: 0 };
}

async function setBudget(month, amounts, version, by) {
  if (!fin.isMonth(month)) return { error: "invalid_month" };
  const b = await getBudget(month);
  if (Number(version) !== b.version) return { error: "version_conflict" };
  const settings = await fin.getSettings();
  const next = {};
  for (const id of Object.keys(amounts || {})) {
    if (!settings.categories.some((c) => c.id === id)) return { error: "invalid_category" };
    const v = amounts[id];
    if (v === "" || v === null || v === undefined || v === "0" || v === 0) continue;
    const c = fin.parseMoney(v);
    if (c === null) return { error: "invalid_amount" };
    next[id] = c;
  }
  const before = b.amounts;
  const saved = { month, amounts: next, version: b.version + 1, updatedAt: new Date().toISOString(), updatedBy: by };
  await setJson("fin:budget:" + month, saved);
  await fin.audit(by, "budget_updated", "budget", month, { amounts: [before, next] });
  return { budget: saved };
}

async function budgetView(month, by) {
  const b = await getBudget(month);
  await fin.ensureRecurring(month, by);
  const t = fin.totals(await fin.listExpensesInMonth(month));
  const upcoming = await fin.upcomingRecurring(month);
  const upcomingTotal = upcoming.reduce((s, u) => s + u.amountUsdCents, 0);
  const settings = await fin.getSettings();
  const ids = {};
  Object.keys(b.amounts).forEach((k) => { ids[k] = true; });
  Object.keys(t.byCategory).forEach((k) => { ids[k] = true; });
  const rows = settings.categories.filter((c) => ids[c.id] || !c.archived).map((c) => {
    const planned = b.amounts[c.id] || 0;
    const actual = t.byCategory[c.id] || 0;
    return {
      category: c.id,
      name: c.name,
      archived: c.archived,
      plannedUsdCents: planned,
      actualUsdCents: actual,
      remainingUsdCents: planned - actual,
      varianceUsdCents: actual - planned,
      consumedRatio: planned ? actual / planned : null,
    };
  });
  const planned = rows.reduce((s, r) => s + r.plannedUsdCents, 0);
  return {
    month,
    version: b.version,
    rows,
    plannedUsdCents: planned,
    actualUsdCents: t.totalUsdCents,
    upcoming,
    upcomingUsdCents: upcomingTotal,
    estimatedMonthEndUsdCents: t.totalUsdCents + upcomingTotal,
  };
}

async function getTarget(month) {
  return getJson("fin:target:" + month);
}

async function setTarget(month, input, by) {
  if (!fin.isMonth(month)) return { error: "invalid_month" };
  const before = (await getTarget(month)) || { revenueCents: 0, profitCents: 0 };
  const read = (v) => (v === "" || v === null || v === undefined ? 0 : fin.parseMoney(v));
  const revenue = read(input.revenue);
  const profit = read(input.profit);
  if (revenue === null || profit === null) return { error: "invalid_amount" };
  const t = { month, revenueCents: revenue, profitCents: profit, updatedAt: new Date().toISOString(), updatedBy: by };
  await setJson("fin:target:" + month, t);
  await fin.audit(by, "target_updated", "target", month, { revenueCents: [before.revenueCents, revenue], profitCents: [before.profitCents, profit] });
  return { target: t };
}

async function setRates(input, by) {
  const s = await fin.getSettings();
  const read = (v) => {
    const n = Number(v);
    return isFinite(n) && n >= 0 && n <= 100 ? Math.round(n * 100) / 100 : null;
  };
  const c = read(input.commissionPct);
  const p = read(input.processingPct);
  if (c === null || p === null) return { error: "invalid_percent" };
  const before = { commissionPct: s.commissionPct, processingPct: s.processingPct };
  s.commissionPct = c;
  s.processingPct = p;
  s.version += 1;
  await setJson("fin:settings", s);
  await fin.audit(by, "rates_updated", "settings", "rates", { commissionPct: [before.commissionPct, c], processingPct: [before.processingPct, p] });
  return { settings: s };
}

// Everything the projections page needs: suggested break-even inputs
// from real records, the target and a month-end estimate.
async function projections(month, by) {
  const opps = await pipeline.listOpps();
  const fig = await monthFigures(month, opps, by);
  const upcoming = await fin.upcomingRecurring(month);
  const fixed = fig.fixedUsdCents + upcoming.filter((u) => u.kind !== "variable").reduce((s, u) => s + u.amountUsdCents, 0);
  const ticket = await averageTicket();
  const projects = await projectProfitability();
  const withCosts = projects.filter((p) => p.contractUsdCents !== null);
  const variable = withCosts.length ? Math.round(withCosts.reduce((s, p) => s + p.directCostsUsdCents, 0) / withCosts.length) : 0;
  const settings = await fin.getSettings();
  const target = await getTarget(month);
  const today = localToday();
  const isCurrent = today.slice(0, 7) === month;
  const [y, m] = month.split("-").map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const dayNow = isCurrent ? Number(today.slice(8, 10)) : days;
  const est = upcoming.reduce((s, u) => s + u.amountUsdCents, 0) + fig.expensesUsdCents;
  const paceRevenue = isCurrent ? calc.monthEndPace(fig.collectedUsdCents, dayNow, days) : fig.collectedUsdCents;
  return {
    month,
    isCurrent,
    expensesConfirmed: Boolean(await fin.expensesConfirmation(month)),
    figures: fig,
    suggested: {
      fixedCents: fixed,
      ticketCents: ticket.ticketUsdCents,
      ticketDeals: ticket.deals,
      variableCents: variable,
      variableProjects: withCosts.length,
      commissionPct: settings.commissionPct,
      processingPct: settings.processingPct,
      salesSoFar: fig.contractedCount,
    },
    breakEven: calc.breakEven({ fixedCents: fixed, ticketCents: ticket.ticketUsdCents, variableCents: variable, commissionPct: settings.commissionPct, processingPct: settings.processingPct, salesSoFar: fig.contractedCount }),
    target: target || null,
    progress: target ? {
      revenue: calc.targetProgress(target.revenueCents, fig.collectedUsdCents, ticket.ticketUsdCents),
      profit: calc.targetProgress(target.profitCents, fig.realProfitUsdCents, 0),
    } : null,
    monthEnd: {
      revenuePaceUsdCents: paceRevenue,
      costsUsdCents: est,
      profitUsdCents: paceRevenue - est,
      dayOfMonth: dayNow,
      daysInMonth: days,
    },
  };
}

/* ---------- project profitability ---------- */

async function allExpenses() {
  const ids = (await cmd(["zrange", "fin:exps", "0", "-1"])) || [];
  return (await Promise.all(ids.map((i) => fin.getExpense(i)))).filter((e) => e && !e.archived);
}

async function projectProfitability() {
  const ids = await store.listClientIds();
  const expenses = await allExpenses();
  const out = [];
  for (const clientId of ids) {
    const project = await store.getProject(clientId);
    if (!project) continue;
    const oppId = await cmd(["get", "crm:projectopp:" + clientId]);
    const opp = oppId ? await pipeline.getOpp(oppId) : null;
    const contract = opp ? contractUsd(opp, opp.currency === "DOP" ? await getContractRate(opp.id) : null) : null;
    const collected = opp ? (await paymentsForOpp(opp.id)).filter((p) => !p.archived).reduce((s, p) => s + signed(p), 0) : 0;
    const costs = expenses.filter((e) => e.projectId === clientId).reduce((s, e) => s + e.amountUsdCents, 0);
    out.push({
      clientId,
      name: project.businessName || clientId,
      oppId: opp ? opp.id : null,
      contractUsdCents: contract,
      directCostsUsdCents: costs,
      contributionUsdCents: contract === null ? null : contract - costs,
      marginRatio: contract ? (contract - costs) / contract : null,
      collectedUsdCents: collected,
    });
  }
  return out.sort((a, b) => (b.contractUsdCents || 0) - (a.contractUsdCents || 0));
}

module.exports = {
  PAYMENT_TYPES,
  PAYMENT_METHODS,
  createPayment,
  updatePayment,
  getPayment,
  paymentsInMonth,
  undatedPayments,
  paymentsForOpp,
  collectedForOpp,
  contractUsd,
  getContractRate,
  signed,
  receivables,
  payableDeals,
  setContractRate,
  summary,
  monthFigures,
  getBudget,
  setBudget,
  budgetView,
  getTarget,
  setTarget,
  setRates,
  projections,
  projectProfitability,
  averageTicket,
  allExpenses,
};
