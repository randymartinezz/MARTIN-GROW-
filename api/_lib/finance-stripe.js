"use strict";

/* ====================================================================
   Finanzas: Stripe (Integraciones V1.0, phase 1).

   Read-only import of MARTIN GROW®'s own Stripe balance: payments,
   refunds and processing fees. Nothing here writes to Stripe, and no
   webhook is used. The team presses "Sincronizar" (or the import runs
   on a read), and new balance transactions since the last cursor are
   pulled with ONE restricted, read-only key:

     STRIPE_RESTRICTED_KEY   rk_live_… (Production) or rk_test_… ;
                             needs only "Read" on Balance and Charges.

   A live key is refused outside Production, so Preview can never read
   real payments (Randy, 19 Dec 2026: no live payment data in Preview).

   Each Stripe transaction is imported once (SET NX on its id) and then:
     - payment: recorded as a Finanzas payment (method "stripe",
       reference = charge id, which createPayment also keeps unique)
       when it can be tied to exactly one won deal:
         1. metadata.opp_id      an opportunity id, or
         2. metadata.client_no   the client number of the deal, or
         3. the payer's email    a CRM contact with exactly one won deal
                                 that still has a balance.
       Otherwise it waits in "Por asignar" until someone picks the deal.
       A won deal is never marked paid by anything but a payment record.
     - refund: recorded as a refund on the deal of the original charge
       (or waits, like a payment).
     - fee: recorded once as a paid, variable expense (vendor Stripe),
       so collected revenue stays gross and fees count as a cost.

   Keys
     fin:stripe:item:<txnId>     one imported transaction
     fin:stripe:items            zset, score = created (ms)
     fin:stripe:charge:<chId>    -> item id of the charge's payment
     fin:stripe:fee:<txnId>      SET NX -> expense id
     fin:stripe:state            {cursor, lastSyncAt, lastError, mode}
     fin:stripe:lock             SET NX EX: one sync at a time
   ==================================================================== */

const store = require("./store");
const fin = require("./finance");
const rev = require("./finance-revenue");
const pipeline = require("./crm-pipeline");
const crm = require("./crm");

const { cmd } = store;
const API = "https://api.stripe.com/v1/";
const PAGE = 100;
const MAX_PAGES = 20;
const TZ_OFFSET_MS = 4 * 3600e3; // America/Santo_Domingo, no DST
const PAYMENT_TYPES = ["charge", "payment"];
const REFUND_TYPES = ["refund", "payment_refund"];

function key() {
  return process.env.STRIPE_RESTRICTED_KEY || "";
}

function modeOf(k) {
  if (!k) return null;
  return /^(rk|sk)_live_/.test(k) ? "live" : "test";
}

// A live key only works in Production.
function status() {
  const k = key();
  const mode = modeOf(k);
  const production = process.env.VERCEL_ENV === "production";
  return {
    configured: Boolean(k),
    mode,
    blocked: mode === "live" && !production ? "live_key_outside_production" : null,
    readOnly: /^rk_/.test(k) || !k,
  };
}

async function getJson(k) {
  const raw = await cmd(["get", k]);
  return raw ? JSON.parse(raw) : null;
}

async function setJson(k, v) {
  await cmd(["set", k, JSON.stringify(v)]);
}

async function getState() {
  return (await getJson("fin:stripe:state")) || { cursor: 0, lastSyncAt: null, lastError: null, mode: null };
}

function localDate(sec) {
  return new Date(sec * 1000 - TZ_OFFSET_MS).toISOString().slice(0, 10);
}

async function stripeGet(path, params) {
  const qs = new URLSearchParams(params).toString();
  const res = await fetch(API + path + (qs ? "?" + qs : ""), {
    headers: { Authorization: "Bearer " + key(), "Stripe-Version": "2024-06-20" },
  });
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    data = null;
  }
  if (!res.ok) {
    const code = res.status === 401 ? "stripe_unauthorized" : res.status === 403 ? "stripe_permission_missing" : "stripe_error";
    const err = new Error(code);
    err.code = code;
    throw err;
  }
  return data;
}

/* ---------- matching ---------- */

function chargeOf(txn) {
  const s = txn.source;
  if (!s || typeof s !== "object") return null;
  if (s.object === "charge") return s;
  if (s.object === "refund") return s.charge && typeof s.charge === "object" ? s.charge : null;
  return null;
}

function payerOf(charge) {
  if (!charge) return { email: "", name: "" };
  const b = charge.billing_details || {};
  return {
    email: crm.normalizeEmail(b.email || charge.receipt_email || "") || "",
    name: String(b.name || "").slice(0, 120),
  };
}

async function balanceOf(opp) {
  const contract = rev.contractUsd(opp, opp.currency === "DOP" ? await rev.getContractRate(opp.id) : null);
  if (contract === null) return null;
  return contract - (await rev.collectedForOpp(opp.id));
}

// Returns {oppId, how} or {reason}.
async function matchDeal(charge) {
  const md = (charge && charge.metadata) || {};
  if (md.opp_id) {
    const opp = await pipeline.getOpp(String(md.opp_id));
    if (opp && opp.stage === "ganado") return { oppId: opp.id, how: "metadata_opp" };
  }
  if (md.client_no) {
    const oppId = await cmd(["get", "fin:clientno:" + String(md.client_no).toLowerCase()]);
    const opp = oppId ? await pipeline.getOpp(oppId) : null;
    if (opp && opp.stage === "ganado") return { oppId: opp.id, how: "metadata_client" };
  }
  const { email } = payerOf(charge);
  if (!email) return { reason: "no_match" };
  const contactId = await crm.contactIdForEmail(email);
  if (!contactId) return { reason: "no_match" };
  const won = (await pipeline.listOppsForContact(contactId)).filter((o) => o && o.stage === "ganado");
  const open = [];
  for (const o of won) {
    const b = await balanceOf(o);
    if (b === null || b > 0) open.push(o);
  }
  if (open.length === 1) return { oppId: open[0].id, how: "email" };
  return { reason: open.length > 1 ? "several_deals" : "no_open_deal" };
}

async function paymentType(oppId, amount) {
  const opp = await pipeline.getOpp(oppId);
  const existing = (await rev.paymentsForOpp(oppId)).filter((p) => !p.archived && p.type !== "reembolso");
  const b = opp ? await balanceOf(opp) : null;
  if (b !== null && amount === b) return existing.length ? "final" : "anticipo";
  return existing.length ? "parcial" : "anticipo";
}

function money(cents) {
  return (cents / 100).toFixed(2);
}

/* ---------- recording ---------- */

async function recordPayment(item, oppId, type, by) {
  const input = {
    oppId,
    type: type || (await paymentType(oppId, item.amountCents)),
    amount: money(item.amountCents),
    currency: "USD",
    date: item.date,
    method: "stripe",
    reference: item.chargeId,
    notes: "Importado de Stripe" + (item.description ? ": " + item.description : ""),
  };
  return rev.createPayment(input, by);
}

async function recordRefund(item, oppId, by) {
  return rev.createPayment({
    oppId,
    type: "reembolso",
    amount: money(item.amountCents),
    currency: "USD",
    date: item.date,
    method: "stripe",
    reference: item.refundId || item.txnId,
    notes: "Reembolso importado de Stripe (cargo " + item.chargeId + ")",
  }, by);
}

async function feeCategory() {
  const s = await fin.getSettings();
  const active = s.categories.filter((c) => !c.archived);
  return (active.find((c) => /stripe|procesamiento|pasarela/i.test(c.name)) ||
    active.find((c) => c.id === "administracion") || active[0]).id;
}

async function recordFee(item, by) {
  if (!item.feeCents) return null;
  const reserved = await cmd(["set", "fin:stripe:fee:" + item.txnId, "pending", "NX"]);
  if (reserved !== "OK") return null;
  const r = await fin.createExpense({
    name: "Comisión de Stripe",
    description: (item.kind === "refund" ? "Reembolso " : "Cobro ") + (item.chargeId || item.txnId),
    amount: money(item.feeCents),
    currency: "USD",
    category: await feeCategory(),
    vendor: "Stripe",
    date: item.date,
    status: "pagado",
    paidAt: item.date,
    kind: "variable",
    notes: "Importado de Stripe (" + item.txnId + ")",
  }, by);
  if (r.error) {
    await cmd(["del", "fin:stripe:fee:" + item.txnId]);
    return null;
  }
  await cmd(["set", "fin:stripe:fee:" + item.txnId, r.expense.id]);
  return r.expense.id;
}

async function saveItem(item) {
  await setJson("fin:stripe:item:" + item.txnId, item);
}

// Tries to tie an imported item to a deal and record it.
async function settle(item, by) {
  if (item.status !== "por_asignar") return item;
  if (item.currency !== "usd") {
    item.reason = "currency";
    return item;
  }
  let oppId = null;
  if (item.kind === "payment") {
    const m = await matchDeal(item._charge);
    if (!m.oppId) {
      item.reason = m.reason;
      return item;
    }
    oppId = m.oppId;
    item.matchedBy = m.how;
    // The same amount already recorded by hand on this deal within three
    // days is most likely this payment: a person decides.
    const near = (await rev.paymentsForOpp(oppId)).some((p) => !p.archived && p.type !== "reembolso" &&
      p.method !== "stripe" && p.amountUsdCents === item.amountCents &&
      (!p.date || Math.abs(Date.parse(p.date) - Date.parse(item.date)) <= 3 * 86400e3));
    if (near) {
      item.reason = "possible_duplicate";
      item.suggestedOppId = oppId;
      return item;
    }
    const r = await recordPayment(item, oppId, null, by);
    return applyResult(item, r, oppId);
  }
  // Refund: goes to the deal of the original charge, once it is known.
  const chargeItemId = item.chargeId ? await cmd(["get", "fin:stripe:charge:" + item.chargeId]) : null;
  const chargeItem = chargeItemId ? await getJson("fin:stripe:item:" + chargeItemId) : null;
  if (!chargeItem || !chargeItem.oppId) {
    item.reason = "original_not_assigned";
    return item;
  }
  return applyResult(item, await recordRefund(item, chargeItem.oppId, by), chargeItem.oppId);
}

function applyResult(item, r, oppId) {
  if (r.error) {
    item.reason = r.error;
    return item;
  }
  item.status = "registrado";
  item.reason = null;
  item.oppId = oppId;
  item.paymentId = r.payment.id;
  return item;
}

function itemFrom(txn) {
  const charge = chargeOf(txn);
  const isRefund = REFUND_TYPES.indexOf(txn.type) !== -1;
  const payer = payerOf(charge);
  return {
    txnId: txn.id,
    kind: isRefund ? "refund" : "payment",
    chargeId: charge ? charge.id : null,
    refundId: isRefund && txn.source && txn.source.object === "refund" ? txn.source.id : null,
    amountCents: Math.abs(txn.amount),
    feeCents: Math.max(0, txn.fee || 0),
    netCents: txn.net,
    currency: String(txn.currency || "").toLowerCase(),
    created: txn.created,
    date: localDate(txn.created),
    description: String((charge && charge.description) || txn.description || "").slice(0, 200),
    payerEmail: payer.email,
    payerName: payer.name,
    // Kept so the item can be matched again later (e.g. after a restore).
    chargeMeta: charge && charge.metadata ? {
      opp_id: charge.metadata.opp_id ? String(charge.metadata.opp_id).slice(0, 64) : null,
      client_no: charge.metadata.client_no ? String(charge.metadata.client_no).slice(0, 12) : null,
    } : null,
    status: "por_asignar",
    reason: null,
    oppId: null,
    paymentId: null,
    feeExpenseId: null,
    importedAt: new Date().toISOString(),
  };
}

/* ---------- sync ---------- */

// First import only: from which day (YYYY-MM-DD, default the first day
// of the current month). Older Stripe history is left out on purpose;
// payments already recorded by hand would otherwise come in twice.
function firstFrom(from) {
  const d = typeof from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : fin.currentMonth() + "-01";
  const ms = Date.parse(d + "T00:00:00-04:00");
  return isNaN(ms) ? null : Math.floor(ms / 1000);
}

async function sync(by, from) {
  const st = status();
  if (!st.configured) return { error: "stripe_not_configured" };
  if (st.blocked) return { error: st.blocked };
  const lock = await cmd(["set", "fin:stripe:lock", by, "NX", "EX", "120"]);
  if (lock !== "OK") return { error: "sync_in_progress" };
  const state = await getState();
  const counts = { imported: 0, recorded: 0, pending: 0, fees: 0, skipped: 0 };
  try {
    // Stripe lists newest first: fetch every new page, then record them
    // oldest first so a deposit comes before the final payment.
    let startingAfter = null;
    const since = state.cursor ? Math.max(0, state.cursor - 1) : firstFrom(from);
    if (since === null) return { error: "invalid_date" };
    let maxCreated = state.cursor || since;
    const all = [];
    let complete = false;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const params = { limit: String(PAGE), "expand[]": "data.source" };
      // One second of overlap: transactions are deduped by id anyway.
      params["created[gte]"] = String(since);
      if (startingAfter) params.starting_after = startingAfter;
      const data = await stripeGet("balance_transactions", params);
      const list = (data && data.data) || [];
      all.push(...list);
      if (!data || !data.has_more || !list.length) {
        complete = true;
        break;
      }
      startingAfter = list[list.length - 1].id;
    }
    // Never move the cursor past transactions that weren't read.
    if (!complete) return { error: "too_many_transactions" };
    all.sort((x, y) => x.created - y.created || (x.id < y.id ? -1 : 1));
    for (const txn of all) {
      if (txn.created > maxCreated) maxCreated = txn.created;
      const kind = PAYMENT_TYPES.indexOf(txn.type) !== -1 ? "payment" : REFUND_TYPES.indexOf(txn.type) !== -1 ? "refund" : null;
      if (!kind) {
        counts.skipped += 1;
        continue;
      }
      const fresh = await cmd(["set", "fin:stripe:item:" + txn.id, "{}", "NX"]);
      if (fresh !== "OK") continue;
      const item = itemFrom(txn);
      item._charge = chargeOf(txn);
      await cmd(["zadd", "fin:stripe:items", String(txn.created * 1000), txn.id]);
      if (item.kind === "payment" && item.chargeId) await cmd(["set", "fin:stripe:charge:" + item.chargeId, txn.id, "NX"]);
      counts.imported += 1;
      item.feeExpenseId = await recordFee(item, by);
      if (item.feeExpenseId) counts.fees += 1;
      await settle(item, by);
      delete item._charge;
      await saveItem(item);
      if (item.status === "registrado") counts.recorded += 1;
      else counts.pending += 1;
    }
    const next = { cursor: maxCreated, lastSyncAt: new Date().toISOString(), lastError: null, mode: st.mode };
    await setJson("fin:stripe:state", next);
    await fin.audit(by, "stripe_synced", "stripe", "sync", { imported: [null, counts.imported], recorded: [null, counts.recorded], pending: [null, counts.pending] });
    return { counts, state: next };
  } catch (err) {
    const code = err.code || "stripe_unreachable";
    await setJson("fin:stripe:state", Object.assign({}, state, { lastError: code, lastErrorAt: new Date().toISOString() }));
    return { error: code };
  } finally {
    await cmd(["del", "fin:stripe:lock"]);
  }
}

/* ---------- review ---------- */

async function listItems(limit) {
  const ids = (await cmd(["zrevrange", "fin:stripe:items", "0", String((limit || 100) - 1)])) || [];
  const items = (await Promise.all(ids.map((id) => getJson("fin:stripe:item:" + id)))).filter((i) => i && i.txnId);
  return items;
}

// Someone picks the deal for an item that couldn't be matched.
async function assign(txnId, oppId, type, by) {
  if (typeof txnId !== "string" || !/^txn_[A-Za-z0-9]+$/.test(txnId)) return { error: "not_found" };
  const item = await getJson("fin:stripe:item:" + txnId);
  if (!item || !item.txnId) return { error: "not_found" };
  if (item.status !== "por_asignar") return { error: "already_settled" };
  if (item.currency !== "usd") return { error: "currency" };
  const opp = await pipeline.getOpp(oppId);
  if (!opp || opp.stage === "perdido") return { error: "invalid_opportunity" };
  if (type && rev.PAYMENT_TYPES.indexOf(type) === -1) return { error: "invalid_payment_type" };
  const r = item.kind === "refund" ? await recordRefund(item, opp.id, by) : await recordPayment(item, opp.id, type, by);
  if (r.error) return { error: r.error, balanceUsdCents: r.balanceUsdCents };
  applyResult(item, r, opp.id);
  item.matchedBy = "manual";
  item.assignedBy = by;
  await saveItem(item);
  await fin.audit(by, "stripe_assigned", "stripe", txnId, { oppId: [null, opp.id], paymentId: [null, item.paymentId] });
  // A refund that was waiting for this charge can now follow it.
  if (item.kind === "payment" && item.chargeId) {
    for (const other of await listItems(500)) {
      if (other.kind === "refund" && other.status === "por_asignar" && other.chargeId === item.chargeId) {
        const rr = await recordRefund(other, opp.id, by);
        if (!rr.error) {
          applyResult(other, rr, opp.id);
          await saveItem(other);
        }
      }
    }
  }
  return { item };
}

// Not every Stripe movement belongs to a client deal (a test charge, a
// personal payment): it can be set aside. Its fee stays an expense.
async function ignore(txnId, ignored, by) {
  if (typeof txnId !== "string" || !/^txn_[A-Za-z0-9]+$/.test(txnId)) return { error: "not_found" };
  const item = await getJson("fin:stripe:item:" + txnId);
  if (!item || !item.txnId) return { error: "not_found" };
  if (item.status === "registrado") return { error: "already_settled" };
  item.status = ignored ? "ignorado" : "por_asignar";
  item.ignoredBy = ignored ? by : null;
  if (!ignored) {
    // Restored: try the same matching as on import. What can't be tied
    // to exactly one deal stays "por asignar".
    const md = item.chargeMeta || {};
    item._charge = { metadata: { opp_id: md.opp_id || undefined, client_no: md.client_no || undefined }, billing_details: { email: item.payerEmail || null } };
    item.reason = null;
    await settle(item, by);
    delete item._charge;
  }
  await saveItem(item);
  await fin.audit(by, ignored ? "stripe_ignored" : "stripe_unignored", "stripe", txnId, item.paymentId ? { paymentId: [null, item.paymentId] } : null);
  return { item };
}

// Recorded items stay visible as a history of who paid, with the deal
// they went to.
async function withDeal(items) {
  const opps = {};
  const contacts = {};
  for (const it of items) {
    if (!it.oppId) continue;
    if (opps[it.oppId] === undefined) {
      const o = await pipeline.getOpp(it.oppId);
      let client = "";
      if (o && o.contactId) {
        if (contacts[o.contactId] === undefined) {
          const c = await crm.getContact(o.contactId);
          contacts[o.contactId] = c ? (c.company || c.name || "") : "";
        }
        client = contacts[o.contactId];
      }
      opps[it.oppId] = o ? (client || o.title || "") : "";
    }
    it.dealLabel = opps[it.oppId];
  }
  return items;
}

async function overview() {
  const items = await listItems(200);
  return {
    status: status(),
    state: await getState(),
    pending: items.filter((i) => i.status === "por_asignar"),
    ignored: items.filter((i) => i.status === "ignorado"),
    recorded: await withDeal(items.filter((i) => i.status === "registrado").slice(0, 50)),
    recent: items.slice(0, 50),
  };
}

module.exports = { status, sync, overview, assign, ignore, listItems, getState, matchDeal };
