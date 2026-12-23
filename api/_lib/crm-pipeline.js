"use strict";

/* ====================================================================
   Growth CRM — Phase B: opportunities (sales pipeline).

   An opportunity is the sales side only. It never says anything about
   the appointment (lead.bookingStatus / Calendly), payment, or project
   delivery (project:*), which stay separate records.

   Keys
     crm:opp:<id>                 opportunity JSON
     crm:opps                     zset of all opportunity ids, score = updated ms
     crm:contact:<id>:opps        set of a contact's opportunity ids
     crm:openopp:<contactId>      -> id of the contact's single OPEN opportunity
                                     (set NX: a contact can't get two open deals)
   ==================================================================== */

const store = require("./store");
const crm = require("./crm");

const STAGES = [
  "nuevo_lead",
  "contacto_iniciado",
  "llamada_agendada",
  "propuesta_enviada",
  "negociacion",
  "ganado",
  "perdido",
];
const CLOSED = ["ganado", "perdido"];
const CURRENCIES = ["USD", "DOP"];
const ID_PATTERN = /^[a-z0-9-]{1,64}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// Existing lead sales statuses -> pipeline stage (Phase A plan, risk #4).
const FROM_SALES_STATUS = {
  nuevo: "nuevo_lead",
  contactado: "contacto_iniciado",
  agendado: "llamada_agendada",
  en_negociacion: "negociacion",
  ganado: "ganado",
  perdido: "perdido",
};

function cmd(parts) {
  return store.cmd(parts);
}

function genId() {
  return "o-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
}

function isOpen(opp) {
  return CLOSED.indexOf(opp.stage) === -1;
}

async function getOpp(id) {
  if (!ID_PATTERN.test(id || "")) return null;
  const raw = await cmd(["get", "crm:opp:" + id]);
  return raw ? JSON.parse(raw) : null;
}

async function saveOpp(opp) {
  await cmd(["set", "crm:opp:" + opp.id, JSON.stringify(opp)]);
  await cmd(["zadd", "crm:opps", String(Date.parse(opp.updatedAt) || Date.now()), opp.id]);
}

async function listOppIdsForContact(contactId) {
  return (await cmd(["smembers", "crm:contact:" + contactId + ":opps"])) || [];
}

async function listOppsForContact(contactId) {
  const ids = await listOppIdsForContact(contactId);
  const opps = await Promise.all(ids.map(getOpp));
  return opps.filter(Boolean).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

async function listOpps(limit) {
  const ids = (await cmd(["zrevrange", "crm:opps", "0", String((limit || 1000) - 1)])) || [];
  const opps = await Promise.all(ids.map(getOpp));
  return opps.filter(Boolean);
}

/* ------------------------------ Validation --------------------------- */

function cleanText(v, max) {
  return typeof v === "string" ? v.slice(0, max).replace(/[\r\n]+/g, " ").trim() : null;
}

function parseValue(v) {
  if (v === null || v === "") return { ok: true, value: null };
  const n = typeof v === "number" ? v : Number(String(v).replace(/[,\s]/g, ""));
  if (!isFinite(n) || n < 0 || n > 1e9) return { ok: false };
  return { ok: true, value: Math.round(n * 100) / 100 };
}

function parseDate(v) {
  if (v === null || v === "") return { ok: true, value: null };
  return typeof v === "string" && DATE.test(v) && !isNaN(Date.parse(v + "T00:00:00Z")) ? { ok: true, value: v } : { ok: false };
}

/* -------------------------------- Create ----------------------------- */

// Creates an opportunity for a contact. Refuses with "open_opportunity_exists"
// if the contact already has an open one (unless the new one starts closed).
async function createOpp(contactId, fields, by) {
  const contact = await crm.getContact(contactId);
  if (!contact) return { error: "contact_not_found" };
  const stage = STAGES.indexOf(fields.stage) !== -1 ? fields.stage : "nuevo_lead";
  const value = parseValue(fields.value === undefined ? null : fields.value);
  if (!value.ok) return { error: "invalid_value" };
  const close = parseDate(fields.expectedCloseDate === undefined ? null : fields.expectedCloseDate);
  if (!close.ok) return { error: "invalid_date" };
  const follow = parseDate(fields.nextFollowUpAt === undefined ? null : fields.nextFollowUpAt);
  if (!follow.ok) return { error: "invalid_date" };
  const last = parseDate(fields.lastContactAt === undefined ? null : fields.lastContactAt);
  if (!last.ok) return { error: "invalid_date" };

  const id = genId();
  if (CLOSED.indexOf(stage) === -1) {
    const won = await cmd(["set", "crm:openopp:" + contactId, id, "NX"]);
    if (won !== "OK") return { error: "open_opportunity_exists", existingId: await cmd(["get", "crm:openopp:" + contactId]) };
  }
  const now = new Date().toISOString();
  const opp = {
    id,
    contactId,
    companyId: contact.companyId || null,
    title: cleanText(fields.title, 160) || contact.company || contact.name || "Oportunidad",
    stage,
    value: value.value,
    currency: CURRENCIES.indexOf(fields.currency) !== -1 ? fields.currency : "USD",
    owner: fields.owner || contact.owner || null,
    expectedCloseDate: close.value,
    lastContactAt: last.value,
    nextFollowUpAt: follow.value,
    nextAction: cleanText(fields.nextAction, 160) || "",
    lostReason: "",
    source: fields.source || "manual",
    projectClientId: null,
    contactChannel: fields.contactChannel || null,
    astraProspectId: fields.astraProspectId || null,
    createdAt: fields.createdAt || now,
    updatedAt: now,
    updatedBy: by,
    stageChangedAt: now,
    closedAt: CLOSED.indexOf(stage) !== -1 ? now : null,
    version: 1,
  };
  await saveOpp(opp);
  await cmd(["sadd", "crm:contact:" + contactId + ":opps", id]);
  await crm.logActivity(contactId, "opp_created", by, { oppId: id, title: opp.title, stage });
  // An old application imported as already won starts no work.
  if (stage === "ganado" && opp.source !== "application") await require("./agent-tasks").onDeal(opp, by);
  return { opp };
}

// Called when an application is linked to a contact (new or existing):
// makes sure the contact has an open opportunity in the pipeline. A
// contact whose deal was already won or lost and applies again gets a
// new "Nuevo lead". Returns the opportunity id or null.
async function ensureOpenOppForApplication(contactId, lead, by) {
  const open = await cmd(["get", "crm:openopp:" + contactId]);
  if (open) return open;
  const stage = FROM_SALES_STATUS[lead && lead.salesStatus] || "nuevo_lead";
  const r = await createOpp(contactId, { stage, source: "application", createdAt: lead && lead.receivedAt }, by);
  return r.opp ? r.opp.id : null;
}

/* -------------------------------- Update ----------------------------- */

// fields: stage, title, value, currency, owner, expectedCloseDate,
//         lastContactAt, nextFollowUpAt, nextAction, lostReason
async function updateOpp(id, fields, expectedVersion, by, validOwners) {
  const opp = await getOpp(id);
  if (!opp) return { error: "not_found" };
  if (Number(expectedVersion) !== Number(opp.version)) return { error: "version_conflict", opp };

  const changes = {};
  function set(k, v) {
    if (JSON.stringify(v) !== JSON.stringify(opp[k])) changes[k] = { from: opp[k], to: v };
  }

  if (fields.title !== undefined) {
    const t = cleanText(fields.title, 160);
    if (!t) return { error: "invalid_title" };
    set("title", t);
  }
  if (fields.value !== undefined) {
    const v = parseValue(fields.value);
    if (!v.ok) return { error: "invalid_value" };
    set("value", v.value);
  }
  if (fields.currency !== undefined) {
    if (CURRENCIES.indexOf(fields.currency) === -1) return { error: "invalid_currency" };
    set("currency", fields.currency);
  }
  for (const k of ["expectedCloseDate", "lastContactAt", "nextFollowUpAt"]) {
    if (fields[k] === undefined) continue;
    const d = parseDate(fields[k]);
    if (!d.ok) return { error: "invalid_date" };
    set(k, d.value);
  }
  if (fields.lostReason !== undefined) set("lostReason", cleanText(fields.lostReason, 300) || "");
  if (fields.nextAction !== undefined) set("nextAction", cleanText(fields.nextAction, 160) || "");
  if (fields.owner !== undefined) {
    const o = fields.owner === null || fields.owner === "" ? null : String(fields.owner).toLowerCase();
    if (o !== null && validOwners.indexOf(o) === -1) return { error: "invalid_owner" };
    set("owner", o);
  }
  if (fields.stage !== undefined) {
    if (STAGES.indexOf(fields.stage) === -1) return { error: "invalid_stage" };
    // A deal that already has a client project stays won: moving it would
    // leave a delivery record without its sale (Phase D).
    if (opp.projectClientId && fields.stage !== opp.stage) return { error: "deal_has_project" };
    set("stage", fields.stage);
  }
  if (!Object.keys(changes).length) return { opp, unchanged: true };

  // Open/closed transitions keep the one-open-deal-per-contact rule.
  if (changes.stage) {
    const wasOpen = isOpen(opp);
    const willBeOpen = CLOSED.indexOf(changes.stage.to) === -1;
    if (!wasOpen && willBeOpen) {
      const won = await cmd(["set", "crm:openopp:" + opp.contactId, opp.id, "NX"]);
      if (won !== "OK" && (await cmd(["get", "crm:openopp:" + opp.contactId])) !== opp.id) {
        return { error: "open_opportunity_exists" };
      }
    }
    if (wasOpen && !willBeOpen && (await cmd(["get", "crm:openopp:" + opp.contactId])) === opp.id) {
      await cmd(["del", "crm:openopp:" + opp.contactId]);
    }
  }

  const now = new Date().toISOString();
  Object.keys(changes).forEach((k) => {
    opp[k] = changes[k].to;
  });
  if (changes.stage) {
    opp.stageChangedAt = now;
    opp.closedAt = CLOSED.indexOf(opp.stage) !== -1 ? now : null;
  }
  opp.updatedAt = now;
  opp.updatedBy = by;
  opp.version = (opp.version || 1) + 1;
  await saveOpp(opp);

  if (changes.stage) await crm.logActivity(opp.contactId, "stage_changed", by, { oppId: opp.id, from: changes.stage.from, to: changes.stage.to });
  if (changes.owner) await crm.logActivity(opp.contactId, "opp_owner_changed", by, { oppId: opp.id, from: changes.owner.from, to: changes.owner.to });
  const other = Object.keys(changes).filter((k) => k !== "stage" && k !== "owner");
  if (other.length) await crm.logActivity(opp.contactId, "opp_updated", by, { oppId: opp.id, fields: other });
  if (changes.stage) await require("./agent-tasks").onDeal(opp, by);
  return { opp };
}

/* ------------------------------- Summary ----------------------------- */

// "Today" in the agency's time zone (dates are calendar dates, not instants).
function todayIso() {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santo_Domingo" }).format(new Date());
  } catch (err) {
    return new Date().toISOString().slice(0, 10);
  }
}

// Real counts only. Value totals are reported per currency together with
// how many deals actually have a value, never extrapolated.
function summarize(opps) {
  const byStage = {};
  STAGES.forEach((s) => {
    byStage[s] = { count: 0, valued: 0, totals: {} };
  });
  let overdueFollowUps = 0;
  let dueTodayFollowUps = 0;
  const today = todayIso();
  opps.forEach((o) => {
    const b = byStage[o.stage];
    if (!b) return;
    b.count++;
    if (typeof o.value === "number") {
      b.valued++;
      b.totals[o.currency] = Math.round(((b.totals[o.currency] || 0) + o.value) * 100) / 100;
    }
    if (isOpen(o) && o.nextFollowUpAt) {
      if (o.nextFollowUpAt < today) overdueFollowUps++;
      else if (o.nextFollowUpAt === today) dueTodayFollowUps++;
    }
  });
  const open = opps.filter(isOpen);
  return {
    stages: byStage,
    openOpportunities: open.length,
    activeLeads: byStage.nuevo_lead.count + byStage.contacto_iniciado.count,
    won: byStage.ganado.count,
    lost: byStage.perdido.count,
    overdueFollowUps,
    dueTodayFollowUps,
  };
}

/* -------------------- Meetings keep deals moving --------------------- */

// A booked meeting (Calendly or manual) means the call is scheduled: a
// deal still in "Nuevo lead" or "Contacto iniciado" moves to "Llamada
// agendada". Later stages are never moved back. Returns the opp id.
const EARLY = ["nuevo_lead", "contacto_iniciado"];
async function advanceForMeeting(contactId, by) {
  const id = await cmd(["get", "crm:openopp:" + contactId]);
  if (!id) return null;
  const opp = await getOpp(id);
  if (opp && EARLY.indexOf(opp.stage) !== -1) {
    await updateOpp(opp.id, { stage: "llamada_agendada" }, opp.version, by, []);
  }
  return id;
}

/* ------------------------ Executive overview ------------------------- */

// Definitions (shown in the panel too):
//   open pipeline value   sum of value of OPEN deals, per currency
//   closed sales value    sum of value of deals moved to "ganado" whose
//                         closedAt falls inside the period, per currency
//   active opportunities  OPEN deals (every stage except ganado/perdido)
// Deals without a value are counted, never estimated.
function addTo(totals, o) {
  totals[o.currency] = Math.round(((totals[o.currency] || 0) + o.value) * 100) / 100;
}
function executiveSummary(opps, sinceMs) {
  const out = {
    openValue: {}, openCount: 0, openWithoutValue: 0,
    wonValue: {}, wonCount: 0, wonWithoutValue: 0,
    proposalsAwaiting: 0,
  };
  opps.forEach((o) => {
    if (isOpen(o)) {
      out.openCount++;
      if (typeof o.value === "number") addTo(out.openValue, o);
      else out.openWithoutValue++;
      if (o.stage === "propuesta_enviada") out.proposalsAwaiting++;
    } else if (o.stage === "ganado") {
      const closed = Date.parse(o.closedAt || o.stageChangedAt || "");
      if (sinceMs && !(closed >= sinceMs)) return;
      out.wonCount++;
      if (typeof o.value === "number") addTo(out.wonValue, o);
      else out.wonWithoutValue++;
    }
  });
  return out;
}

module.exports = {
  advanceForMeeting,
  executiveSummary,
  STAGES,
  CLOSED,
  CURRENCIES,
  FROM_SALES_STATUS,
  isOpen,
  getOpp,
  listOpps,
  listOppsForContact,
  createOpp,
  ensureOpenOppForApplication,
  updateOpp,
  summarize,
  todayIso,
};
