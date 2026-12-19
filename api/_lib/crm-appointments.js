"use strict";

/* ====================================================================
   Growth CRM — meetings created by hand in the panel ("citas internas").

   Calendly meetings stay read live from Calendly (api/admin/calendar.js)
   and are never copied here. A manual meeting is a CRM record only:
   creating, editing, rescheduling or cancelling one sends nothing to
   anyone (no email, no calendar invite, no Calendly call). A Google
   Meet link can be pasted in; the panel does not create one.

   Every manual meeting belongs to a contact and to that contact's open
   opportunity, so a meeting is never disconnected from the pipeline:
   if the contact has no open deal, one is opened ("Nuevo lead"), and a
   deal still in "Nuevo lead" or "Contacto iniciado" moves to "Llamada
   agendada" (same rule as a confirmed Calendly booking).

   Keys
     crm:appt:<id>                       meeting JSON
     crm:appts                           zset of ids, score = start (ms)
     crm:contact:<id>:appts              set of a contact's meeting ids
     crm:appt:slot:<contactId>:<startMs> -> id (SET NX: the same contact
                                           can't get two meetings at the
                                           same start time)
   ==================================================================== */

const store = require("./store");
const crm = require("./crm");
const pipeline = require("./crm-pipeline");

const ID_PATTERN = /^[a-z0-9-]{1,64}$/i;
const STATUSES = ["programada", "realizada", "cancelada"];
const MAX_MINUTES = 8 * 60;

function cmd(parts) {
  return store.cmd(parts);
}

function genId() {
  return "m-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
}

function clean(v, max) {
  return typeof v === "string" ? v.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max) : "";
}

function parseInstant(v) {
  if (typeof v !== "string" || v.length > 40) return null;
  const ms = Date.parse(v);
  return isNaN(ms) ? null : ms;
}

// Only https links are kept (Google Meet, Zoom, Teams…), so a pasted
// value can never become a javascript: link in the panel.
function cleanUrl(v) {
  const s = clean(v, 300);
  if (!s) return "";
  return /^https:\/\/[^\s"'<>]+$/i.test(s) ? s : null;
}

async function getAppointment(id) {
  if (!ID_PATTERN.test(id || "")) return null;
  const raw = await cmd(["get", "crm:appt:" + id]);
  return raw ? JSON.parse(raw) : null;
}

async function save(a) {
  await cmd(["set", "crm:appt:" + a.id, JSON.stringify(a)]);
  await cmd(["zadd", "crm:appts", String(Date.parse(a.startTime)), a.id]);
}

async function reserveSlot(contactId, startMs, id) {
  const won = await cmd(["set", "crm:appt:slot:" + contactId + ":" + startMs, id, "NX"]);
  return won === "OK";
}

async function releaseSlot(contactId, startMs, id) {
  const key = "crm:appt:slot:" + contactId + ":" + startMs;
  if ((await cmd(["get", key])) === id) await cmd(["del", key]);
}

// Meetings starting inside [startMs, endMs).
async function listAppointments(startMs, endMs) {
  const ids = (await cmd(["zrangebyscore", "crm:appts", String(startMs), "(" + String(endMs)])) || [];
  const list = await Promise.all(ids.map(getAppointment));
  return list.filter(Boolean);
}

async function listForContact(contactId) {
  const ids = (await cmd(["smembers", "crm:contact:" + contactId + ":appts"])) || [];
  const list = (await Promise.all(ids.map(getAppointment))).filter(Boolean);
  return list.sort((a, b) => Date.parse(b.startTime) - Date.parse(a.startTime));
}

function validateTimes(startRaw, durationRaw) {
  const startMs = parseInstant(startRaw);
  if (startMs === null) return { error: "invalid_start" };
  const minutes = Number(durationRaw === undefined ? 30 : durationRaw);
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > MAX_MINUTES) return { error: "invalid_duration" };
  return { startMs, endMs: startMs + minutes * 60000, minutes };
}

// fields: { contactId, title?, start (ISO), durationMinutes?, owner?, meetUrl?, notes? }
async function createAppointment(fields, by, validOwners) {
  const contact = await crm.getContact(String(fields.contactId || ""));
  if (!contact) return { error: "contact_not_found" };
  const t = validateTimes(fields.start, fields.durationMinutes);
  if (t.error) return t;
  const meetUrl = cleanUrl(fields.meetUrl);
  if (meetUrl === null) return { error: "invalid_meet_url" };
  const owner = fields.owner ? String(fields.owner).toLowerCase() : by;
  if (validOwners.indexOf(owner) === -1) return { error: "invalid_owner" };

  const id = genId();
  if (!(await reserveSlot(contact.id, t.startMs, id))) return { error: "duplicate_meeting" };

  // Keep the meeting inside the pipeline: the contact's open deal, or a new one.
  let oppId = await cmd(["get", "crm:openopp:" + contact.id]);
  if (!oppId) {
    const r = await pipeline.createOpp(contact.id, { stage: "llamada_agendada", source: "meeting", owner }, by);
    oppId = r.opp ? r.opp.id : await cmd(["get", "crm:openopp:" + contact.id]);
  } else {
    await pipeline.advanceForMeeting(contact.id, by);
  }

  const now = new Date().toISOString();
  const appt = {
    id,
    source: "manual",
    title: clean(fields.title, 160) || "Reunión con " + (contact.company || contact.name || "contacto"),
    contactId: contact.id,
    oppId: oppId || null,
    owner,
    startTime: new Date(t.startMs).toISOString(),
    endTime: new Date(t.endMs).toISOString(),
    meetUrl,
    notes: clean(fields.notes, 4000),
    status: "programada",
    history: [{ at: now, by, action: "created", start: new Date(t.startMs).toISOString() }],
    createdAt: now,
    createdBy: by,
    updatedAt: now,
    updatedBy: by,
    version: 1,
  };
  await save(appt);
  await cmd(["sadd", "crm:contact:" + contact.id + ":appts", id]);
  await crm.logActivity(contact.id, "meeting_created", by, { apptId: id, oppId: appt.oppId, start: appt.startTime });
  return { appointment: appt };
}

// action: "update" (title, owner, meetUrl, notes, durationMinutes),
//         "reschedule" (start, durationMinutes?), "cancel" (reason?),
//         "complete", "reopen"
async function updateAppointment(id, fields, expectedVersion, by, validOwners) {
  const a = await getAppointment(id);
  if (!a) return { error: "not_found" };
  if (Number(expectedVersion) !== Number(a.version)) return { error: "version_conflict", appointment: a };
  const action = fields.action || "update";
  const now = new Date().toISOString();
  let activity = null;

  if (action === "reschedule") {
    if (a.status === "cancelada") return { error: "meeting_canceled" };
    const minutes = fields.durationMinutes !== undefined ? fields.durationMinutes : Math.round((Date.parse(a.endTime) - Date.parse(a.startTime)) / 60000);
    const t = validateTimes(fields.start, minutes);
    if (t.error) return t;
    const oldMs = Date.parse(a.startTime);
    if (t.startMs !== oldMs) {
      if (!(await reserveSlot(a.contactId, t.startMs, a.id))) return { error: "duplicate_meeting" };
      await releaseSlot(a.contactId, oldMs, a.id);
    }
    a.history.push({ at: now, by, action: "rescheduled", from: a.startTime, start: new Date(t.startMs).toISOString() });
    a.startTime = new Date(t.startMs).toISOString();
    a.endTime = new Date(t.endMs).toISOString();
    a.status = "programada";
    activity = ["meeting_rescheduled", { apptId: a.id, start: a.startTime }];
  } else if (action === "cancel") {
    if (a.status === "cancelada") return { appointment: a, unchanged: true };
    a.status = "cancelada";
    a.cancelReason = clean(fields.reason, 300);
    a.history.push({ at: now, by, action: "canceled", reason: a.cancelReason });
    await releaseSlot(a.contactId, Date.parse(a.startTime), a.id);
    activity = ["meeting_canceled", { apptId: a.id, start: a.startTime }];
  } else if (action === "complete" || action === "reopen") {
    if (a.status === "cancelada") return { error: "meeting_canceled" };
    a.status = action === "complete" ? "realizada" : "programada";
    a.history.push({ at: now, by, action: action === "complete" ? "completed" : "reopened" });
    if (action === "complete") activity = ["meeting_completed", { apptId: a.id }];
  } else if (action === "update") {
    if (fields.title !== undefined) a.title = clean(fields.title, 160) || a.title;
    if (fields.notes !== undefined) a.notes = clean(fields.notes, 4000);
    if (fields.meetUrl !== undefined) {
      const u = cleanUrl(fields.meetUrl);
      if (u === null) return { error: "invalid_meet_url" };
      a.meetUrl = u;
    }
    if (fields.owner !== undefined) {
      const o = String(fields.owner || "").toLowerCase();
      if (validOwners.indexOf(o) === -1) return { error: "invalid_owner" };
      a.owner = o;
    }
    if (fields.durationMinutes !== undefined) {
      const t = validateTimes(a.startTime, fields.durationMinutes);
      if (t.error) return t;
      a.endTime = new Date(t.endMs).toISOString();
    }
  } else {
    return { error: "invalid_action" };
  }
  a.history = a.history.slice(-50);
  a.updatedAt = now;
  a.updatedBy = by;
  a.version = (a.version || 1) + 1;
  await save(a);
  if (activity) await crm.logActivity(a.contactId, activity[0], by, activity[1]);
  return { appointment: a };
}

module.exports = {
  STATUSES,
  getAppointment,
  listAppointments,
  listForContact,
  createAppointment,
  updateAppointment,
};
