"use strict";

/* ====================================================================
   Prospección — outbound prospecting with Apollo.io.

   Additive only: its own key namespace (pros:*). It READS crm:* to avoid
   cold-emailing people or companies that are already in the CRM, and it
   only WRITES to the CRM at the human handoff (a contact, a task and an
   activity entry, through crm.js / crm-tasks.js). Leads, Calendly,
   finance and the Client Portal are never touched.

   Outreach status is kept on the prospect and is separate from the
   sales opportunity stage: an opportunity is only ever created by a
   person, after the handoff.

   Keys
     pros:prospect:<id>          prospect JSON (see newProspect)
     pros:prospects              zset, score = last update (ms)
     pros:email:<email>          -> prospect id   (one prospect per email)
     pros:company:<id>           company JSON (research is per company)
     pros:company:key:<key>      -> company id    (website domain or name)
     pros:companies              set of company ids
     pros:apollo:<apolloId>      -> prospect id   (maps synced messages)
     pros:msg:<messageId>        flags already applied for an Apollo message
     pros:activity:<id>          list, newest first (full interaction history)
     pros:suppress:<email>       {reason, at, by}  never contacted again
     pros:suppressed             set of suppressed emails
     pros:campaign:<id>          campaign JSON
     pros:campaigns              set of campaign ids
     pros:enrolled:day:<date>    enrollments that day (daily limit)
     pros:config                 {active, activatedBy, activatedAt, ...}
     pros:sync                   {lastRunAt, lastOkAt, lastError, ...}

   Live sending needs ALL of: Production, PROSPECTING_LIVE=enabled in
   the environment, APOLLO_API_KEY, and the owner's typed activation in
   the panel. Anything less is simulation: no Apollo write call is made,
   and every record it produces is marked simulated and kept out of the
   verified metrics.
   ==================================================================== */

const crypto = require("crypto");
const store = require("./store");
const crm = require("./crm");
const tasks = require("./crm-tasks");
const apollo = require("./apollo");
const integrations = require("./integrations");
const email = require("./email");

const ID = /^[a-z0-9-]{1,64}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ACTIVITY_CAP = 300;
const PILOT_MAX_CONTACTS = 10;
const DAILY_LIMIT_MAX = 25;
const IMPORT_MAX = 50;
const SYNC_MIN_INTERVAL_MS = 10 * 60 * 1000;

const STATUSES = [
  "pendiente_aprobacion",
  "aprobado",
  "rechazado",
  "inscrito",
  "enviado",
  "rebotado",
  "respondio",
  "interesado",
  "no_interesado",
  "baja",
  "detenido",
];
// Statuses after which a prospect is in (or was in) an Apollo sequence.
const ENROLLED = ["inscrito", "enviado", "rebotado", "respondio", "interesado", "no_interesado", "baja", "detenido"];
// Statuses in which Apollo may still send the next step.
const ACTIVE_IN_SEQUENCE = ["inscrito", "enviado"];

// Apollo's reply classes (emailer_message.reply_class).
const REPLY = {
  willing_to_meet: { status: "interesado", handoff: true, label: "Dispuesto a reunirse" },
  follow_up_question: { status: "interesado", handoff: true, label: "Pregunta de seguimiento" },
  person_referral: { status: "respondio", handoff: true, label: "Refiere a otra persona" },
  none_of_the_above: { status: "respondio", handoff: true, label: "Otra respuesta (revisar)" },
  not_interested: { status: "no_interesado", handoff: false, label: "No interesado" },
  already_left_company_or_not_right_person: { status: "no_interesado", handoff: false, label: "Persona incorrecta" },
  unsubscribe: { status: "baja", handoff: false, label: "Pidió la baja" },
  out_of_office: { status: null, handoff: false, label: "Fuera de la oficina" },
};
const SIM_EVENTS = ["delivered", "bounced", "unsubscribed"].concat(Object.keys(REPLY).map((c) => "reply:" + c));

function cmd(parts) {
  return store.cmd(parts);
}

function genId(prefix) {
  return prefix + "-" + Date.now().toString(36) + "-" + crypto.randomBytes(3).toString("hex");
}

function clean(v, max) {
  return typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function cleanMultiline(v, max) {
  return typeof v === "string" ? v.replace(/\r\n/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ").trim().slice(0, max) : "";
}

async function getJson(key) {
  const raw = await cmd(["get", key]);
  return raw ? JSON.parse(raw) : null;
}

async function setJson(key, value) {
  await cmd(["set", key, JSON.stringify(value)]);
}

function today() {
  return tasks.localToday();
}

/* ---------------------------- Live gate ----------------------------- */

async function getConfig() {
  return (await getJson("pros:config")) || { active: false, version: 0 };
}

// Why live sending is or isn't possible right now. `live` is the only
// thing that decides whether Apollo write calls are made.
async function sendingMode() {
  const cfg = await getConfig();
  const missing = [];
  if (!store.isProduction()) missing.push("not_production");
  if (process.env.PROSPECTING_LIVE !== "enabled") missing.push("live_env_not_enabled");
  if (!apollo.isConfigured()) missing.push("apollo_not_configured");
  const canActivate = missing.length === 0;
  if (!cfg.active) missing.push("not_activated");
  return {
    live: missing.length === 0,
    mode: missing.length === 0 ? "live" : "simulacion",
    canActivate,
    missing,
    apolloConfigured: apollo.isConfigured(),
    activation: cfg,
  };
}

async function setActivation(active, by) {
  const m = await sendingMode();
  if (active && !m.canActivate) return { error: "cannot_activate", missing: m.missing };
  const cfg = await getConfig();
  const next = Object.assign({}, cfg, { active: Boolean(active), version: (cfg.version || 0) + 1 });
  if (active) Object.assign(next, { activatedBy: by, activatedAt: new Date().toISOString() });
  else Object.assign(next, { deactivatedBy: by, deactivatedAt: new Date().toISOString() });
  await setJson("pros:config", next);
  await audit(by, active ? "live_activated" : "live_deactivated", {});
  return { config: next };
}

async function audit(by, action, detail) {
  await integrations.audit(by || "sistema", "apollo", action, detail || null);
}

/* ---------------------------- Suppression --------------------------- */

async function suppression(emailAddr) {
  const e = crm.normalizeEmail(emailAddr);
  return e ? getJson("pros:suppress:" + e) : null;
}

async function suppress(emailAddr, reason, by) {
  const e = crm.normalizeEmail(emailAddr);
  if (!e) return;
  // NX: the first reason is kept.
  await cmd(["set", "pros:suppress:" + e, JSON.stringify({ reason, at: new Date().toISOString(), by: by || "sistema" }), "NX"]);
  await cmd(["sadd", "pros:suppressed", e]);
}

async function countSuppressed() {
  return Number((await cmd(["scard", "pros:suppressed"])) || 0);
}

/* ------------------------------ Activity ---------------------------- */

// source: "apollo" (confirmed by the provider), "simulacion", "panel"
// (a person) or "sistema". Only "apollo" events are verified.
async function logEvent(prospectId, type, by, source, data) {
  const entry = {
    id: genId("pa"),
    prospectId,
    type,
    by: by || "sistema",
    source: source || "sistema",
    verified: source === "apollo",
    at: new Date().toISOString(),
    data: data || {},
  };
  await cmd(["lpush", "pros:activity:" + prospectId, JSON.stringify(entry)]);
  await cmd(["ltrim", "pros:activity:" + prospectId, "0", String(ACTIVITY_CAP - 1)]);
  return entry;
}

async function listEvents(prospectId) {
  const raw = (await cmd(["lrange", "pros:activity:" + prospectId, "0", String(ACTIVITY_CAP - 1)])) || [];
  return raw.map((r) => JSON.parse(r));
}

/* ------------------------------ Records ----------------------------- */

async function getProspect(id) {
  if (!ID.test(id || "")) return null;
  return getJson("pros:prospect:" + id);
}

async function saveProspect(p) {
  p.updatedAt = new Date().toISOString();
  await setJson("pros:prospect:" + p.id, p);
  await cmd(["zadd", "pros:prospects", String(Date.now()), p.id]);
}

async function getCompany(id) {
  if (!ID.test(id || "")) return null;
  return getJson("pros:company:" + id);
}

async function listProspects() {
  const ids = (await cmd(["zrevrange", "pros:prospects", "0", "999"])) || [];
  return (await Promise.all(ids.map(getProspect))).filter(Boolean);
}

/* ------------------------------ Validation -------------------------- */

function validateFields(input, validOwners, partial) {
  const f = {};
  const err = (e) => ({ error: e });
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k);
  if (!partial || has("businessName")) {
    f.businessName = clean(input.businessName, 160);
    if (!f.businessName) return err("business_name_required");
  }
  if (!partial || has("website")) {
    f.website = clean(input.website, 200);
    if (f.website && !crm.websiteDomain(f.website)) return err("invalid_website");
  }
  [["industry", 80], ["location", 120], ["contactName", 120], ["role", 120], ["source", 120], ["emailSource", 120]].forEach(([k, max]) => {
    if (!partial || has(k)) f[k] = clean(input[k], max);
  });
  if (!partial && !f.source) return err("source_required");
  if (!partial || has("email")) {
    f.email = input.email ? crm.normalizeEmail(input.email) : "";
    if (input.email && !f.email) return err("invalid_email");
  }
  if (!partial || has("emailVerified")) f.emailVerified = input.emailVerified === true;
  if (!partial || has("roleVerified")) f.roleVerified = input.roleVerified === true;
  if (!partial || has("findings")) f.findings = cleanMultiline(input.findings, 4000);
  if (!partial || has("opportunities")) f.opportunities = cleanMultiline(input.opportunities, 4000);
  if (!partial || has("score")) {
    const s = input.score === undefined || input.score === null || input.score === "" ? null : Number(input.score);
    if (s !== null && (!Number.isFinite(s) || s < 0 || s > 100)) return err("invalid_score");
    f.score = s === null ? null : Math.round(s);
  }
  if (!partial || has("owner")) {
    const o = input.owner ? String(input.owner).toLowerCase() : null;
    if (o && validOwners.indexOf(o) === -1) return err("invalid_owner");
    f.owner = o;
  }
  if (!partial || has("nextAction")) f.nextAction = clean(input.nextAction, 200);
  if (!partial || has("nextActionDate")) {
    const d = input.nextActionDate || null;
    if (d && !(DATE.test(d) && !isNaN(Date.parse(d + "T00:00:00Z")))) return err("invalid_date");
    f.nextActionDate = d;
  }
  if (has("channel") && input.channel && input.channel !== "email") return err("channel_not_allowed");
  if (f.email === "" && f.emailVerified) f.emailVerified = false;
  return { fields: f };
}

/* ------------------------------ Creation ---------------------------- */

// Finds or creates the prospecting company. Refuses a company that is
// already in the CRM (a lead, contact or client is never cold-emailed).
async function ensureCompany(f, by) {
  const key = crm.companyKey(f.businessName, f.website);
  if (!key) return { error: "business_name_required" };
  if (await cmd(["get", "crm:company:key:" + key])) return { error: "company_in_crm" };
  let id = await cmd(["get", "pros:company:key:" + key]);
  if (id) return { id, created: false };
  const newId = genId("pco");
  const won = await cmd(["set", "pros:company:key:" + key, newId, "NX"]);
  if (won !== "OK") return { id: await cmd(["get", "pros:company:key:" + key]), created: false };
  await setJson("pros:company:" + newId, {
    id: newId,
    name: f.businessName,
    website: f.website,
    domain: crm.websiteDomain(f.website),
    industry: f.industry,
    location: f.location,
    createdAt: new Date().toISOString(),
    createdBy: by,
  });
  await cmd(["sadd", "pros:companies", newId]);
  return { id: newId, created: true };
}

function newProspect(id, companyId, f, by) {
  const now = new Date().toISOString();
  return {
    id,
    companyId,
    businessName: f.businessName,
    website: f.website,
    industry: f.industry,
    location: f.location,
    contactName: f.contactName,
    role: f.role,
    roleVerified: f.roleVerified,
    email: f.email,
    emailVerified: f.emailVerified,
    emailSource: f.emailSource,
    source: f.source,
    findings: f.findings,
    opportunities: f.opportunities,
    score: f.score,
    channel: "email",
    owner: f.owner,
    nextAction: f.nextAction,
    nextActionDate: f.nextActionDate,
    status: "pendiente_aprobacion",
    approval: null,
    outreach: {
      provider: "apollo",
      campaignId: null,
      sequenceId: null,
      sequenceName: "",
      apolloContactId: null,
      enrolledAt: null,
      firstSentAt: null,
      lastSentAt: null,
      deliveredAt: null,
      bouncedAt: null,
      repliedAt: null,
      unsubscribedAt: null,
      stoppedAt: null,
      lastError: null,
    },
    response: null,
    handoff: null,
    simulated: false,
    createdAt: now,
    createdBy: by,
    updatedAt: now,
    updatedBy: by,
    version: 1,
  };
}

async function createProspect(input, by, validOwners) {
  const v = validateFields(input || {}, validOwners, false);
  if (v.error) return v;
  const f = v.fields;
  if (f.email) {
    if (await suppression(f.email)) return { error: "suppressed" };
    if (await cmd(["get", "crm:email:" + f.email])) return { error: "contact_in_crm" };
  }
  const id = genId("p");
  if (f.email) {
    const won = await cmd(["set", "pros:email:" + f.email, id, "NX"]);
    if (won !== "OK") return { error: "duplicate_contact", prospectId: await cmd(["get", "pros:email:" + f.email]) };
  }
  const co = await ensureCompany(f, by);
  if (co.error) {
    if (f.email) await cmd(["del", "pros:email:" + f.email]);
    return co;
  }
  const p = newProspect(id, co.id, f, by);
  await saveProspect(p);
  await logEvent(id, "created", by, "panel", { source: f.source, score: f.score });
  return { prospect: p, companyCreated: co.created };
}

async function importProspects(items, by, validOwners) {
  if (!Array.isArray(items) || !items.length) return { error: "empty_list" };
  if (items.length > IMPORT_MAX) return { error: "too_many", max: IMPORT_MAX };
  const results = [];
  for (let i = 0; i < items.length; i++) {
    const r = await createProspect(items[i], by, validOwners);
    results.push(r.error ? { row: i + 1, error: r.error, name: clean(items[i] && items[i].businessName, 80) } : { row: i + 1, id: r.prospect.id });
  }
  await audit(by, "prospects_imported", { total: items.length, created: results.filter((r) => r.id).length });
  return { results };
}

/* ------------------------------ Updates ----------------------------- */

// action: update | approve | reject. Editing the email or company after
// approval sends the prospect back to "pendiente_aprobacion".
async function updateProspect(id, action, input, version, by, role, validOwners) {
  const p = await getProspect(id);
  if (!p) return { error: "not_found" };
  if (Number(version) !== Number(p.version)) return { error: "version_conflict", prospect: p };
  const manager = role === "owner" || role === "manager";

  if (action === "approve" || action === "reject") {
    if (!manager) return { error: "forbidden" };
    if (p.status !== "pendiente_aprobacion" && p.status !== "aprobado" && p.status !== "rechazado") return { error: "already_enrolled" };
    if (action === "approve") {
      if (!p.email) return { error: "email_required" };
      if (!p.emailVerified) return { error: "email_not_verified" };
      if (await suppression(p.email)) return { error: "suppressed" };
    }
    p.status = action === "approve" ? "aprobado" : "rechazado";
    p.approval = { status: p.status, by, at: new Date().toISOString(), note: clean(input && input.note, 300) };
    p.version += 1;
    p.updatedBy = by;
    await saveProspect(p);
    await logEvent(id, action === "approve" ? "approved" : "rejected", by, "panel", { note: p.approval.note });
    return { prospect: p };
  }

  if (action !== "update") return { error: "invalid_action" };
  // Sales can only move their own prospect's next action.
  const allowed = manager ? null : ["nextAction", "nextActionDate"];
  const src = {};
  Object.keys(input || {}).forEach((k) => {
    if (!allowed || allowed.indexOf(k) !== -1) src[k] = input[k];
  });
  if (!manager && Object.keys(input || {}).some((k) => allowed.indexOf(k) === -1)) return { error: "forbidden" };
  const v = validateFields(src, validOwners, true);
  if (v.error) return v;
  const f = v.fields;
  const enrolled = ENROLLED.indexOf(p.status) !== -1;
  if (enrolled && (f.email !== undefined && f.email !== p.email)) return { error: "already_enrolled" };

  const changed = [];
  if (f.email !== undefined && f.email !== p.email) {
    if (f.email) {
      if (await suppression(f.email)) return { error: "suppressed" };
      if (await cmd(["get", "crm:email:" + f.email])) return { error: "contact_in_crm" };
      const won = await cmd(["set", "pros:email:" + f.email, id, "NX"]);
      if (won !== "OK" && (await cmd(["get", "pros:email:" + f.email])) !== id) return { error: "duplicate_contact" };
    }
    if (p.email && (await cmd(["get", "pros:email:" + p.email])) === id) await cmd(["del", "pros:email:" + p.email]);
  }
  if ((f.businessName !== undefined && f.businessName !== p.businessName) || (f.website !== undefined && f.website !== p.website)) {
    if (enrolled) return { error: "already_enrolled" };
    const co = await ensureCompany({ businessName: f.businessName !== undefined ? f.businessName : p.businessName, website: f.website !== undefined ? f.website : p.website, industry: p.industry, location: p.location }, by);
    if (co.error) return co;
    p.companyId = co.id;
  }
  Object.keys(f).forEach((k) => {
    if (JSON.stringify(f[k]) !== JSON.stringify(p[k])) {
      p[k] = f[k];
      changed.push(k);
    }
  });
  if (!changed.length) return { prospect: p, unchanged: true };
  const sensitive = ["email", "emailVerified", "businessName", "website"];
  if (p.status === "aprobado" && changed.some((k) => sensitive.indexOf(k) !== -1)) {
    p.status = "pendiente_aprobacion";
    p.approval = null;
  }
  p.version += 1;
  p.updatedBy = by;
  await saveProspect(p);
  await logEvent(id, "updated", by, "panel", { fields: changed });
  return { prospect: p };
}

/* ------------------------------ Campaigns --------------------------- */

function copyHash(c) {
  return crypto.createHash("sha256").update([c.sequenceId || "", c.copy || ""].join("\n")).digest("hex").slice(0, 16);
}

async function getCampaign(id) {
  if (!ID.test(id || "")) return null;
  return getJson("pros:campaign:" + id);
}

async function listCampaigns() {
  const ids = (await cmd(["smembers", "pros:campaigns"])) || [];
  return (await Promise.all(ids.map(getCampaign))).filter(Boolean).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

function validateCampaign(input, validOwners) {
  const c = {};
  c.name = clean(input.name, 120);
  if (!c.name) return { error: "name_required" };
  c.sequenceId = clean(input.sequenceId, 64);
  if (c.sequenceId && !/^[A-Za-z0-9]{6,64}$/.test(c.sequenceId)) return { error: "invalid_sequence" };
  c.sequenceName = clean(input.sequenceName, 160);
  c.emailAccountId = clean(input.emailAccountId, 64);
  if (c.emailAccountId && !/^[A-Za-z0-9]{6,64}$/.test(c.emailAccountId)) return { error: "invalid_email_account" };
  c.copy = cleanMultiline(input.copy, 12000);
  if (!c.copy) return { error: "copy_required" };
  const daily = input.dailyLimit === undefined || input.dailyLimit === "" ? 10 : Number(input.dailyLimit);
  if (!Number.isInteger(daily) || daily < 1 || daily > DAILY_LIMIT_MAX) return { error: "invalid_daily_limit" };
  c.dailyLimit = daily;
  const owner = input.defaultOwner ? String(input.defaultOwner).toLowerCase() : null;
  if (owner && validOwners.indexOf(owner) === -1) return { error: "invalid_owner" };
  c.defaultOwner = owner;
  return { value: c };
}

async function saveCampaign(id, input, version, by, validOwners) {
  const v = validateCampaign(input || {}, validOwners);
  if (v.error) return v;
  const now = new Date().toISOString();
  let c;
  if (!id) {
    c = Object.assign({ id: genId("cmp"), maxContacts: PILOT_MAX_CONTACTS, copyApproval: null, createdAt: now, createdBy: by, version: 0 }, v.value);
    await cmd(["sadd", "pros:campaigns", c.id]);
  } else {
    c = await getCampaign(id);
    if (!c) return { error: "not_found" };
    if (Number(version) !== Number(c.version)) return { error: "version_conflict", campaign: c };
    Object.assign(c, v.value);
  }
  // Any change to the copy or the sequence voids the copy approval.
  if (c.copyApproval && c.copyApproval.hash !== copyHash(c)) c.copyApproval = null;
  c.updatedAt = now;
  c.updatedBy = by;
  c.version += 1;
  await setJson("pros:campaign:" + c.id, c);
  await audit(by, id ? "campaign_updated" : "campaign_created", { campaignId: c.id });
  return { campaign: c };
}

async function approveCopy(id, version, by) {
  const c = await getCampaign(id);
  if (!c) return { error: "not_found" };
  if (Number(version) !== Number(c.version)) return { error: "version_conflict", campaign: c };
  c.copyApproval = { by, at: new Date().toISOString(), hash: copyHash(c) };
  c.version += 1;
  await setJson("pros:campaign:" + c.id, c);
  await audit(by, "campaign_copy_approved", { campaignId: c.id });
  return { campaign: c };
}

/* ------------------------------ Enrollment -------------------------- */

async function bumpDaily(dayKey, n) {
  await cmd(["incrby", dayKey, String(n)]);
  await cmd(["expire", dayKey, String(3 * 86400)]);
}

async function enroll(campaignId, prospectIds, by) {
  const c = await getCampaign(campaignId);
  if (!c) return { error: "campaign_not_found" };
  if (!c.copyApproval || c.copyApproval.hash !== copyHash(c)) return { error: "copy_not_approved" };
  const mode = await sendingMode();
  if (mode.live && (!c.sequenceId || !c.emailAccountId)) return { error: "campaign_incomplete" };
  if (!Array.isArray(prospectIds) || !prospectIds.length) return { error: "empty_list" };

  const all = await listProspects();
  const inCampaign = all.filter((p) => p.outreach && p.outreach.campaignId === c.id && ENROLLED.indexOf(p.status) !== -1).length;
  const dayKey = "pros:enrolled:day:" + today();
  const usedToday = Number((await cmd(["get", dayKey])) || 0);

  const results = [];
  const ready = [];
  for (const id of Array.from(new Set(prospectIds.map(String)))) {
    const p = await getProspect(id);
    let reason = null;
    if (!p) reason = "not_found";
    else if (p.status !== "aprobado") reason = "not_approved";
    else if (!p.email || !p.emailVerified) reason = "email_not_verified";
    else if (await suppression(p.email)) reason = "suppressed";
    else if (await cmd(["get", "crm:email:" + p.email])) reason = "contact_in_crm";
    else if (inCampaign + ready.length >= (c.maxContacts || PILOT_MAX_CONTACTS)) reason = "pilot_limit";
    else if (usedToday + ready.length >= c.dailyLimit) reason = "daily_limit";
    if (reason) results.push({ id, error: reason });
    else ready.push(p);
  }
  if (!ready.length) return { results, mode: mode.mode };

  if (!mode.live) {
    for (const p of ready) {
      Object.assign(p.outreach, { campaignId: c.id, sequenceId: c.sequenceId || null, sequenceName: c.sequenceName || c.name, apolloContactId: "sim-" + p.id, enrolledAt: new Date().toISOString() });
      p.status = "inscrito";
      p.simulated = true;
      p.version += 1;
      p.updatedBy = by;
      await saveProspect(p);
      await cmd(["set", "pros:apollo:sim-" + p.id, p.id]);
      await logEvent(p.id, "enrolled", by, "simulacion", { campaignId: c.id, note: "Simulación: no se llamó a Apollo" });
      results.push({ id: p.id, status: "inscrito", simulated: true });
    }
    await bumpDaily(dayKey, ready.length);
    await audit(by, "enroll_simulated", { campaignId: c.id, count: ready.length });
    return { results, mode: mode.mode };
  }

  // Live: create (or find) each Apollo contact, then enroll them in one
  // call. A prospect is only "inscrito" if Apollo lists it as added.
  const byApollo = {};
  for (const p of ready) {
    try {
      const ac = p.outreach.apolloContactId && !p.outreach.apolloContactId.startsWith("sim-")
        ? { id: p.outreach.apolloContactId }
        : await apollo.createContact({ contactName: p.contactName, email: p.email, role: p.role, companyName: p.businessName, website: p.website });
      p.outreach.apolloContactId = ac.id;
      byApollo[ac.id] = p;
      await cmd(["set", "pros:apollo:" + ac.id, p.id]);
    } catch (err) {
      p.outreach.lastError = { at: new Date().toISOString(), code: "create_contact_failed", detail: err.message };
      await saveProspect(p);
      await logEvent(p.id, "error", "sistema", "sistema", { step: "create_contact", detail: err.message });
      await audit("sistema", "error", { step: "create_contact", prospectId: p.id, detail: err.message });
      results.push({ id: p.id, error: "apollo_contact_failed" });
    }
  }
  const apolloIds = Object.keys(byApollo);
  if (!apolloIds.length) return { results, mode: mode.mode };
  let outcome;
  try {
    outcome = await apollo.addToSequence({ sequenceId: c.sequenceId, contactIds: apolloIds, emailAccountId: c.emailAccountId });
  } catch (err) {
    await audit("sistema", "error", { step: "add_to_sequence", campaignId: c.id, detail: err.message });
    for (const p of Object.values(byApollo)) {
      p.outreach.lastError = { at: new Date().toISOString(), code: "enroll_failed", detail: err.message };
      await saveProspect(p);
      await logEvent(p.id, "error", "sistema", "sistema", { step: "add_to_sequence", detail: err.message });
      results.push({ id: p.id, error: "apollo_enroll_failed" });
    }
    return { results, mode: mode.mode };
  }
  let added = 0;
  for (const aid of apolloIds) {
    const p = byApollo[aid];
    if (outcome.added.indexOf(aid) !== -1) {
      Object.assign(p.outreach, { campaignId: c.id, sequenceId: c.sequenceId, sequenceName: c.sequenceName || c.name, enrolledAt: new Date().toISOString(), lastError: null });
      p.status = "inscrito";
      p.version += 1;
      p.updatedBy = by;
      await saveProspect(p);
      await logEvent(p.id, "enrolled", by, "apollo", { campaignId: c.id, sequenceId: c.sequenceId });
      results.push({ id: p.id, status: "inscrito" });
      added++;
    } else {
      const reason = String(outcome.skipped[aid] || "skipped_by_apollo").slice(0, 80);
      p.outreach.lastError = { at: new Date().toISOString(), code: "skipped", detail: reason };
      await saveProspect(p);
      await logEvent(p.id, "enroll_skipped", "sistema", "apollo", { reason });
      results.push({ id: p.id, error: "skipped_by_apollo", reason });
    }
  }
  if (added) await bumpDaily(dayKey, added);
  await audit(by, "enrolled", { campaignId: c.id, added, requested: apolloIds.length });
  return { results, mode: mode.mode };
}

/* --------------------------- Stopping a contact --------------------- */

// Stops automated follow-up for one prospect. In simulation nothing is
// sent to Apollo and the event says so.
async function stopFollowUp(p, by, simulated) {
  if (p.outreach.stoppedAt) return { already: true };
  if (simulated || String(p.outreach.apolloContactId || "").startsWith("sim-")) {
    p.outreach.stoppedAt = new Date().toISOString();
    await logEvent(p.id, "stopped", by, "simulacion", { note: "Simulación: no se llamó a Apollo" });
    return { simulated: true };
  }
  const mode = await sendingMode();
  if (!apollo.isConfigured() || !p.outreach.sequenceId) {
    await logEvent(p.id, "error", "sistema", "sistema", { step: "stop", detail: "apollo_not_configured" });
    return { error: "apollo_not_configured" };
  }
  try {
    // Stopping is always allowed, even with live sending deactivated:
    // it can only reduce what Apollo sends.
    await apollo.stopInSequence({ sequenceId: p.outreach.sequenceId, contactIds: [p.outreach.apolloContactId] });
    p.outreach.stoppedAt = new Date().toISOString();
    await logEvent(p.id, "stopped", by, "apollo", { sequenceId: p.outreach.sequenceId, mode: mode.mode });
    return { stopped: true };
  } catch (err) {
    p.outreach.lastError = { at: new Date().toISOString(), code: "stop_failed", detail: err.message };
    await logEvent(p.id, "error", "sistema", "sistema", { step: "stop", detail: err.message });
    await audit("sistema", "error", { step: "stop", prospectId: p.id, detail: err.message });
    return { error: "stop_failed" };
  }
}

// Kill switch: stop every prospect that Apollo may still email.
async function stopAll(by) {
  const all = await listProspects();
  let stopped = 0;
  let failed = 0;
  for (const p of all.filter((x) => ACTIVE_IN_SEQUENCE.indexOf(x.status) !== -1 && !x.outreach.stoppedAt)) {
    const r = await stopFollowUp(p, by, p.simulated);
    if (r.error) failed++;
    else {
      p.status = "detenido";
      p.version += 1;
      await saveProspect(p);
      stopped++;
    }
  }
  await setActivation(false, by);
  await audit(by, "stop_all", { stopped, failed });
  return { stopped, failed };
}

/* ------------------------------ Handoff ----------------------------- */

async function staffEmail(username) {
  if (!username) return "";
  const u = await store.getUser(username);
  return (u && u.email) || "";
}

async function notifyOwner(p, task, simulated) {
  if (simulated) return "simulado";
  if (!process.env.RESEND_API_KEY) return "not_configured";
  const to = (await staffEmail(p.owner)) || process.env.LEAD_NOTIFY_EMAIL || "";
  if (!to) return "not_configured";
  try {
    await email.sendInternalEmail({
      to,
      subject: "Prospecto interesado: " + p.businessName,
      text: [
        p.businessName + (p.contactName ? " — " + p.contactName : "") + " respondió a la campaña de prospección.",
        "Clasificación: " + ((p.response && p.response.label) || ""),
        "Responsable: " + (p.owner || "sin asignar"),
        "Tarea creada en Seguimientos: " + task.title,
        "",
        "Abre el panel (Prospección) para ver la respuesta y la investigación. No se envió nada al prospecto.",
      ].join("\n"),
    });
    return "email";
  } catch (err) {
    await audit("sistema", "error", { step: "notify", prospectId: p.id, detail: err.message });
    return "error";
  }
}

// The prospect becomes a CRM contact (or is linked to the existing one
// with the same email) and gets a follow-up task for its owner. Nothing
// is sent to the prospect, and no opportunity, proposal or meeting is
// created: the sales team takes over from here.
async function handoff(p, by, simulated) {
  if (p.handoff) return p.handoff;
  let contactId = await crm.contactIdForEmail(p.email);
  if (!contactId) {
    const r = await crm.createManualContact({ name: p.contactName || p.businessName, company: p.businessName, email: p.email, industry: p.industry, website: p.website, owner: p.owner, source: "prospeccion" }, by);
    contactId = r.contact ? r.contact.id : r.contactId || null;
  }
  const excerpt = (p.response && p.response.excerpt) || "";
  const notes = [
    "Respuesta (" + ((p.response && p.response.label) || "sin clasificar") + "):",
    excerpt || "(ver el texto completo en Apollo)",
    "",
    "Hallazgos: " + (p.findings || "—"),
    "Oportunidades: " + (p.opportunities || "—"),
    "Puntuación: " + (p.score === null || p.score === undefined ? "—" : p.score),
    simulated ? "\n[Simulación de Preview]" : "",
  ].join("\n");
  const t = await tasks.createTask({ title: "Responder a prospecto: " + p.businessName, notes, owner: p.owner, dueDate: today(), contactId }, "prospeccion");
  if (contactId) {
    await crm.logActivity(contactId, "prospect_reply", "prospeccion", { prospectId: p.id, label: (p.response && p.response.label) || "", text: excerpt.slice(0, 1000), simulated: Boolean(simulated) });
  }
  const notified = await notifyOwner(p, t.task || { title: "" }, simulated);
  p.handoff = { at: new Date().toISOString(), crmContactId: contactId, taskId: t.task ? t.task.id : null, owner: p.owner, notified };
  await logEvent(p.id, "handoff", by, simulated ? "simulacion" : "sistema", { crmContactId: contactId, taskId: p.handoff.taskId, notified });
  return p.handoff;
}

/* ------------------------- Applying Apollo data --------------------- */

function textExcerpt(msg) {
  return cleanMultiline(String(msg.reply_text || msg.reply_body_text || ""), 1500);
}

// Applies one Apollo emailer_message (or a simulated one shaped the same
// way). Idempotent per message: each fact is applied once.
async function applyMessage(msg, opts) {
  const simulated = Boolean(opts && opts.simulated);
  const source = simulated ? "simulacion" : "apollo";
  if (!msg || !msg.id || !msg.contact_id) return { skipped: "invalid" };
  const prospectId = await cmd(["get", "pros:apollo:" + msg.contact_id]);
  const p = prospectId ? await getProspect(prospectId) : null;
  if (!p) return { skipped: "unknown_contact" };
  const seen = (await getJson("pros:msg:" + msg.id)) || {};
  const changes = [];
  const status = String(msg.status || "").toLowerCase();
  const at = msg.completed_at || msg.failed_at || new Date().toISOString();

  const sent = Boolean(msg.completed_at) && ["failed", "scheduled", "drafted", "paused"].indexOf(status) === -1;
  if (sent && !seen.sent) {
    seen.sent = true;
    p.outreach.firstSentAt = p.outreach.firstSentAt || msg.completed_at;
    p.outreach.lastSentAt = msg.completed_at;
    await logEvent(p.id, "sent", "apollo", source, { messageId: msg.id, subject: clean(msg.subject, 200), at: msg.completed_at });
    if (p.status === "inscrito") p.status = "enviado";
    changes.push("sent");
  }
  if (sent && !msg.bounce && !msg.spam_blocked && !seen.delivered) {
    seen.delivered = true;
    p.outreach.deliveredAt = p.outreach.deliveredAt || msg.completed_at;
    await logEvent(p.id, "delivered", "apollo", source, { messageId: msg.id });
    changes.push("delivered");
  }
  if (status === "failed" && !seen.failed) {
    seen.failed = true;
    await logEvent(p.id, "send_failed", "apollo", source, { messageId: msg.id, reason: clean(msg.failure_reason || msg.not_sent_reason, 120) });
    changes.push("failed");
  }
  if ((msg.bounce || msg.spam_blocked) && !seen.bounced) {
    seen.bounced = true;
    p.outreach.bouncedAt = at;
    p.status = "rebotado";
    await suppress(p.email, "bounced", "apollo");
    await logEvent(p.id, "bounced", "apollo", source, { messageId: msg.id, spamBlocked: Boolean(msg.spam_blocked) });
    await stopFollowUp(p, "sistema", simulated);
    changes.push("bounced");
  }
  if (msg.unsubscribed && !seen.unsubscribed) {
    seen.unsubscribed = true;
    p.outreach.unsubscribedAt = at;
    p.status = "baja";
    await suppress(p.email, "unsubscribed", "apollo");
    await logEvent(p.id, "unsubscribed", "apollo", source, { messageId: msg.id });
    await stopFollowUp(p, "sistema", simulated);
    changes.push("unsubscribed");
  }
  if (msg.replied && !seen.replied) {
    seen.replied = true;
    const cls = REPLY[msg.reply_class] ? msg.reply_class : "none_of_the_above";
    const rule = REPLY[cls];
    p.outreach.repliedAt = p.outreach.repliedAt || at;
    p.response = { class: cls, label: rule.label, at, excerpt: textExcerpt(msg), messageId: msg.id, source };
    await logEvent(p.id, "replied", "apollo", source, { messageId: msg.id, class: cls, label: rule.label, text: p.response.excerpt });
    if (rule.status) {
      if (cls === "unsubscribe") {
        p.outreach.unsubscribedAt = p.outreach.unsubscribedAt || at;
        await suppress(p.email, "unsubscribed", "apollo");
      }
      if (["baja", "rebotado"].indexOf(p.status) === -1 || cls === "unsubscribe") p.status = rule.status;
      // Any real reply ends the automated follow-up.
      await stopFollowUp(p, "sistema", simulated);
    }
    if (rule.handoff && !p.owner) {
      const camp = p.outreach.campaignId ? await getCampaign(p.outreach.campaignId) : null;
      p.owner = (camp && camp.defaultOwner) || null;
    }
    if (rule.handoff) await handoff(p, "sistema", simulated);
    changes.push("replied:" + cls);
  }
  if (!changes.length) return { unchanged: true, prospectId: p.id };
  if (simulated) p.simulated = true;
  p.version += 1;
  p.updatedBy = simulated ? "simulacion" : "apollo";
  await saveProspect(p);
  await setJson("pros:msg:" + msg.id, seen);
  return { prospectId: p.id, changes };
}

// Preview only: feeds a made-up Apollo message through applyMessage.
async function simulate(prospectId, event, by, text) {
  if (store.isProduction()) return { error: "not_available_in_production" };
  if (SIM_EVENTS.indexOf(event) === -1) return { error: "invalid_event" };
  const p = await getProspect(prospectId);
  if (!p) return { error: "not_found" };
  if (!p.outreach.apolloContactId || !String(p.outreach.apolloContactId).startsWith("sim-")) return { error: "not_simulated_enrollment" };
  const now = new Date().toISOString();
  const msg = { id: "simmsg-" + p.id + "-1", contact_id: p.outreach.apolloContactId, status: "completed", completed_at: now, subject: "(simulación)" };
  if (event === "bounced") msg.bounce = true;
  if (event === "unsubscribed") msg.unsubscribed = true;
  if (event.startsWith("reply:")) {
    msg.replied = true;
    msg.reply_class = event.slice(6);
    msg.reply_text = cleanMultiline(text, 1500) || "(respuesta simulada)";
  }
  await audit(by, "simulated_event", { prospectId, event });
  return applyMessage(msg, { simulated: true });
}

/* ------------------------------- Sync ------------------------------- */

async function getSyncState() {
  return (await getJson("pros:sync")) || { lastRunAt: null, lastOkAt: null, lastError: null, lastApplied: 0 };
}

// Polls Apollo for every campaign with a sequence. Unsubscribes and
// bounces are read without a date filter (small pilot); everything else
// from two days before the last successful run.
async function sync(by, opts) {
  const force = Boolean(opts && opts.force);
  const state = await getSyncState();
  if (!apollo.isConfigured()) return { skipped: "apollo_not_configured", state };
  if (!force && state.lastRunAt && Date.now() - Date.parse(state.lastRunAt) < SYNC_MIN_INTERVAL_MS) return { skipped: "too_soon", state };
  if (!(await store.reserveOnce("pros:sync:lock", 120))) return { skipped: "running", state };
  const campaigns = (await listCampaigns()).filter((c) => c.sequenceId);
  const sequenceIds = Array.from(new Set(campaigns.map((c) => c.sequenceId)));
  const next = Object.assign({}, state, { lastRunAt: new Date().toISOString(), by: by || "sistema" });
  let applied = 0;
  try {
    if (sequenceIds.length) {
      const sinceMs = state.lastOkAt ? Date.parse(state.lastOkAt) - 2 * 86400000 : Date.now() - 30 * 86400000;
      const min = new Date(sinceMs).toISOString().slice(0, 10);
      const queries = [
        { range: { mode: "completed_at", min } },
        { stats: ["bounced"] },
        { stats: ["unsubscribed"] },
      ];
      for (const q of queries) {
        for (let page = 1; page <= 20; page++) {
          const r = await apollo.searchMessages(Object.assign({ sequenceIds, page }, q));
          for (const m of r.messages) {
            if (q.stats && q.stats[0] === "unsubscribed") m.unsubscribed = true;
            if (q.stats && q.stats[0] === "bounced") m.bounce = true;
            const out = await applyMessage(m, { simulated: false });
            if (out.changes) applied += out.changes.length;
          }
          if (r.messages.length < 100) break;
        }
      }
    }
    next.lastOkAt = next.lastRunAt;
    next.lastError = null;
    next.lastApplied = applied;
  } catch (err) {
    next.lastError = { at: new Date().toISOString(), detail: err.message };
    await audit("sistema", "error", { step: "sync", detail: err.message });
  }
  await setJson("pros:sync", next);
  await cmd(["del", "pros:sync:lock"]);
  if (applied) await audit(by || "sistema", "synced", { applied });
  return { applied, state: next };
}

/* ------------------------------ Metrics ----------------------------- */

// Every figure comes from a stored record: approvals by a person, and
// outreach facts confirmed by Apollo. Simulated records are counted
// apart and never mixed in.
async function metrics() {
  const all = await listProspects();
  const openTasks = await tasks.listOpenTasks();
  const openIds = new Set(openTasks.map((t) => t.id));
  async function meetingsFor(list) {
    let n = 0;
    for (const p of list) {
      if (!p.handoff || !p.handoff.crmContactId) continue;
      const acts = await crm.listActivity(p.handoff.crmContactId, 200);
      if (acts.some((a) => (a.type === "booking_confirmed" || a.type === "meeting_created") && a.at >= p.handoff.at)) n++;
    }
    return n;
  }
  async function figures(list) {
    return {
      prospects: list.length,
      qualified: list.filter((p) => p.approval && p.approval.status === "aprobado" || ENROLLED.indexOf(p.status) !== -1).length,
      pendingApproval: list.filter((p) => p.status === "pendiente_aprobacion").length,
      enrolled: list.filter((p) => p.outreach.enrolledAt).length,
      contacted: list.filter((p) => p.outreach.firstSentAt).length,
      delivered: list.filter((p) => p.outreach.deliveredAt).length,
      bounced: list.filter((p) => p.outreach.bouncedAt).length,
      replies: list.filter((p) => p.outreach.repliedAt).length,
      interested: list.filter((p) => p.status === "interesado").length,
      unsubscribed: list.filter((p) => p.outreach.unsubscribedAt).length,
      followUpsPending: list.filter((p) => p.handoff && p.handoff.taskId && openIds.has(p.handoff.taskId)).length,
      meetings: await meetingsFor(list),
    };
  }
  const real = all.filter((p) => !p.simulated);
  const sim = all.filter((p) => p.simulated);
  return {
    companiesResearched: Number((await cmd(["scard", "pros:companies"])) || 0),
    verified: await figures(real),
    simulated: sim.length ? await figures(sim) : null,
    suppressed: await countSuppressed(),
  };
}

module.exports = {
  STATUSES,
  REPLY,
  SIM_EVENTS,
  PILOT_MAX_CONTACTS,
  sendingMode,
  setActivation,
  getProspect,
  getCompany,
  listProspects,
  listEvents,
  createProspect,
  importProspects,
  updateProspect,
  listCampaigns,
  getCampaign,
  saveCampaign,
  approveCopy,
  enroll,
  stopAll,
  simulate,
  applyMessage,
  sync,
  getSyncState,
  metrics,
  suppression,
  suppress,
};
