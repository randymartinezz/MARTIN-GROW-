"use strict";

/* ====================================================================
   Finanzas — commercial terms of a sale and the client's financial
   profile.

   The terms live on the opportunity (opp.terms). Saving them sets the
   deal's value to the final contracted amount, so the pipeline, the
   overview and Finanzas all read one number. Payments stay separate
   records (finance-revenue.js) and never change that value.

   opp.terms
     service            service sold
     priceCents         price before discount
     discountType       "monto" | "porcentaje" (what the user typed)
     discountCents      discount amount
     discountPct        discount percentage (2 decimals)
     finalCents         final contracted value = price - discount
     downPaymentCents   agreed down payment (0 = none)
     condition          "contra_entrega" | "fecha" | "otra"
     conditionDate      YYYY-MM-DD, only for "fecha"
     conditionNote      free text, only for "otra"
     clientNumber       display number of the client (e.g. "001"),
                        unique: fin:clientno:<number> -> oppId (SET NX)
     version, updatedAt, updatedBy

   A balance is only overdue when the condition is a date and that date
   has passed. "Contra entrega" is never shown as overdue.
   ==================================================================== */

const store = require("./store");
const fin = require("./finance");
const rev = require("./finance-revenue");
const pipeline = require("./crm-pipeline");
const crm = require("./crm");
const calc = require("../../admin/finance-calc.js");

const { cmd } = store;

const DEFAULTS = {
  service: "MARTIN GROW SYSTEM® — Transformación digital en 14 días",
  priceCents: 250000,
  condition: "contra_entrega",
};
const CONDITIONS = ["contra_entrega", "fecha", "otra"];
const CLIENT_NUMBER = /^[A-Za-z0-9-]{1,12}$/;

function clean(v, max) {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function isDate(v) {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + "T12:00:00Z");
  return !isNaN(d) && d.toISOString().slice(0, 10) === v;
}

function localToday() {
  return new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10);
}

// Money typed by a person ("2500", "2,500.00") -> cents, or null.
function money(v, allowZero) {
  if (v === undefined || v === null || v === "") return allowZero ? 0 : null;
  const s = String(v).replace(/[,\s]/g, "");
  if (allowZero && /^0+(\.0{1,2})?$/.test(s)) return 0;
  return fin.parseMoney(s);
}

// Validates typed terms; returns { terms } or { error }.
function buildTerms(input, base) {
  input = input || {};
  const price = money(input.price);
  if (price === null) return { error: "invalid_price" };
  const type = input.discountType === "porcentaje" ? "porcentaje" : "monto";
  let discountCents = 0;
  let discountPct = 0;
  if (type === "porcentaje") {
    const n = input.discountPct === "" || input.discountPct === undefined || input.discountPct === null ? 0 : Number(String(input.discountPct).replace(",", "."));
    if (!isFinite(n) || !/^\d+(\.\d{1,2})?$/.test(String(n))) return { error: "invalid_discount" };
    discountPct = n;
  } else {
    const d = money(input.discount, true);
    if (d === null) return { error: "invalid_discount" };
    discountCents = d;
  }
  const down = money(input.downPayment, true);
  if (down === null) return { error: "invalid_down_payment" };
  const t = calc.commercialTerms({ priceCents: price, discountType: type, discountCents, discountPct, downPaymentCents: down });
  if (t.error) return t;
  const condition = CONDITIONS.indexOf(input.condition) !== -1 ? input.condition : DEFAULTS.condition;
  let conditionDate = null;
  let conditionNote = "";
  if (condition === "fecha") {
    if (!isDate(input.conditionDate)) return { error: "condition_date_required" };
    conditionDate = input.conditionDate;
  }
  if (condition === "otra") {
    conditionNote = clean(input.conditionNote, 200);
    if (!conditionNote) return { error: "condition_note_required" };
  }
  let clientNumber = base && base.clientNumber ? base.clientNumber : null;
  if (input.clientNumber !== undefined) {
    const n = clean(String(input.clientNumber || ""), 12);
    if (n && !CLIENT_NUMBER.test(n)) return { error: "invalid_client_number" };
    clientNumber = n || null;
  }
  return {
    terms: {
      service: clean(input.service, 160) || (base && base.service) || DEFAULTS.service,
      priceCents: t.priceCents,
      discountType: t.discountType,
      discountCents: t.discountCents,
      discountPct: t.discountPct,
      finalCents: t.finalCents,
      downPaymentCents: t.downPaymentCents,
      condition,
      conditionDate,
      conditionNote,
      clientNumber,
    },
  };
}

// Saves the terms on the deal and sets its value to the final amount.
// The deal must be in USD (all commercial amounts are USD).
async function setTerms(oppId, input, expectedVersion, by) {
  const opp = await pipeline.getOpp(String(oppId || ""));
  if (!opp) return { error: "not_found" };
  if (Number(expectedVersion) !== Number(opp.version)) return { error: "version_conflict", opp };
  if (opp.stage === "perdido") return { error: "opportunity_lost" };
  if (opp.currency && opp.currency !== "USD") return { error: "terms_usd_only" };
  const before = opp.terms || null;
  const built = buildTerms(input, before);
  if (built.error) return built;
  const terms = built.terms;

  // The new contract can't fall below what was already collected.
  const collected = await rev.collectedForOpp(opp.id);
  if (terms.finalCents < collected) return { error: "below_collected", collectedUsdCents: collected };

  // A client number is used once.
  if (terms.clientNumber && (!before || before.clientNumber !== terms.clientNumber)) {
    const key = "fin:clientno:" + terms.clientNumber.toLowerCase();
    const won = await cmd(["set", key, opp.id, "NX"]);
    if (won !== "OK" && (await cmd(["get", key])) !== opp.id) return { error: "client_number_taken" };
  }
  if (before && before.clientNumber && before.clientNumber !== terms.clientNumber) {
    const key = "fin:clientno:" + before.clientNumber.toLowerCase();
    if ((await cmd(["get", key])) === opp.id) await cmd(["del", key]);
  }

  const changes = {};
  Object.keys(terms).forEach((k) => {
    const from = before ? before[k] : null;
    if (JSON.stringify(from === undefined ? null : from) !== JSON.stringify(terms[k])) changes[k] = [from === undefined ? null : from, terms[k]];
  });
  const newValue = terms.finalCents / 100;
  if (opp.value !== newValue) changes.value = [opp.value, newValue];
  if (!Object.keys(changes).length) return { opp, unchanged: true };

  const now = new Date().toISOString();
  opp.terms = Object.assign(terms, { version: ((before && before.version) || 0) + 1, updatedAt: now, updatedBy: by });
  opp.value = newValue;
  opp.currency = "USD";
  opp.updatedAt = now;
  opp.updatedBy = by;
  opp.version = (opp.version || 1) + 1;
  await cmd(["set", "crm:opp:" + opp.id, JSON.stringify(opp)]);
  await fin.audit(by, "terms_updated", "opportunity", opp.id, changes);
  await crm.logActivity(opp.contactId, "terms_updated", by, { oppId: opp.id, fields: Object.keys(changes) });
  return { opp };
}

function conditionInfo(terms, balanceCents) {
  const condition = terms ? terms.condition : DEFAULTS.condition;
  const overdue = balanceCents > 0 && condition === "fecha" && terms.conditionDate && terms.conditionDate < localToday();
  return {
    condition,
    conditionDate: terms ? terms.conditionDate : null,
    conditionNote: terms ? terms.conditionNote : "",
    overdue: Boolean(overdue),
  };
}

// The client's financial profile for one deal.
async function profileForOpp(opp, includePayments) {
  const rate = opp.currency === "DOP" ? await rev.getContractRate(opp.id) : null;
  const contract = rev.contractUsd(opp, rate);
  const all = await rev.paymentsForOpp(opp.id);
  const live = all.filter((p) => !p.archived);
  const collected = live.reduce((s, p) => s + rev.signed(p), 0);
  const progress = calc.paymentProgress(contract || 0, collected);
  const terms = opp.terms || null;
  const downReceived = live.filter((p) => p.type === "anticipo").reduce((s, p) => s + p.amountUsdCents, 0);
  const out = {
    oppId: opp.id,
    version: opp.version,
    title: opp.title || "",
    stage: opp.stage,
    contactId: opp.contactId,
    projectClientId: opp.projectClientId || null,
    closedAt: opp.closedAt || null,
    currency: opp.currency,
    contractKnown: contract !== null,
    terms,
    contractUsdCents: contract,
    downPaymentReceivedUsdCents: downReceived,
    collectedUsdCents: collected,
    balanceUsdCents: progress.balanceCents,
    overpaidUsdCents: progress.overpaidCents,
    paidPct: progress.paidPct,
    outstandingPct: progress.outstandingPct,
    status: contract === null ? "sin_valor" : progress.status,
    undatedPayments: live.filter((p) => !p.date).length,
    paymentCount: live.length,
  };
  Object.assign(out, conditionInfo(terms, progress.balanceCents));
  if (includePayments) {
    out.payments = all
      .map((p) => ({ id: p.id, version: p.version, type: p.type, amountUsdCents: p.amountUsdCents, amountCents: p.amountCents, currency: p.currency, date: p.date, method: p.method, reference: p.reference, notes: p.notes, archived: p.archived, createdAt: p.createdAt, createdBy: p.createdBy }))
      .sort((a, b) => ((a.date || a.createdAt.slice(0, 10)) < (b.date || b.createdAt.slice(0, 10)) ? 1 : -1));
  }
  return out;
}

async function clientProfile(oppId) {
  const opp = await pipeline.getOpp(String(oppId || ""));
  if (!opp) return { error: "not_found" };
  const contact = await crm.getContact(opp.contactId);
  const profile = await profileForOpp(opp, true);
  profile.client = contact ? (contact.company || contact.name || "") : "";
  if (opp.projectClientId) {
    const p = await store.getProject(opp.projectClientId);
    profile.project = p ? { clientId: opp.projectClientId, businessName: p.businessName || opp.projectClientId, status: p.status || "in_progress", phase: p.phase || null } : null;
  }
  return { profile };
}

// The deal behind each client project (crm:projectopp), for the client
// directory. Projects without a deal are left out.
async function clientsSummary() {
  const ids = await store.listClientIds();
  const out = {};
  for (const id of ids) {
    const oppId = await cmd(["get", "crm:projectopp:" + id]);
    const opp = oppId ? await pipeline.getOpp(oppId) : null;
    if (!opp) continue;
    const p = await profileForOpp(opp, false);
    out[id] = {
      oppId: opp.id,
      clientNumber: opp.terms ? opp.terms.clientNumber : null,
      stage: opp.stage,
      contractUsdCents: p.contractUsdCents,
      collectedUsdCents: p.collectedUsdCents,
      balanceUsdCents: p.balanceUsdCents,
      paidPct: p.paidPct,
      status: p.status,
      condition: p.condition,
      overdue: p.overdue,
    };
  }
  return out;
}

// Won deals closed since sinceMs: contracted, and what was collected and
// is still owed on those same deals (whatever the payment date).
async function wonDealsPosition(opps, sinceMs) {
  let contracted = 0;
  let collected = 0;
  let balance = 0;
  for (const o of opps) {
    if (o.stage !== "ganado") continue;
    const closed = Date.parse(o.closedAt || o.stageChangedAt || "");
    if (sinceMs && !(closed >= sinceMs)) continue;
    const p = await profileForOpp(o, false);
    if (p.contractUsdCents === null) continue;
    contracted += p.contractUsdCents;
    collected += Math.min(p.collectedUsdCents, p.contractUsdCents);
    balance += p.balanceUsdCents;
  }
  return { contractedUsdCents: contracted, collectedUsdCents: collected, balanceUsdCents: balance };
}

module.exports = {
  DEFAULTS,
  CONDITIONS,
  buildTerms,
  setTerms,
  profileForOpp,
  clientProfile,
  clientsSummary,
  wonDealsPosition,
};
