"use strict";

/* ====================================================================
   Google Calendar (Integraciones V1.0, phase 2): a private calendar
   subscription (iCalendar / ICS) that Owner and Manager add to their own
   Google Calendar with "Desde URL". No Google OAuth, no Google Cloud
   project, no credentials stored, nothing written to Google.

   What goes in (read-only, from the CRM):
     - meetings created by hand in the panel (not cancelled), with the
       Meet link that was pasted in;
     - open follow-up tasks with a due date (all-day);
     - delivery dates of active client projects (all-day).
   What never goes in: Calendly bookings. Calendly already writes those
   to Google Calendar itself, so copying them would duplicate them.

   Every event has a stable UID, so Google updates it in place instead of
   adding a copy, and drops it when it leaves the feed (cancelled, done).
   Google refreshes subscribed calendars on its own schedule (hours).

   Each account gets its own secret link. Only a SHA-256 of the token is
   stored; the link is shown once, can be regenerated (the old one stops
   working at once) or revoked. The feed checks on every request that the
   account still exists, isn't disabled and is still owner or manager.

   Keys
     cal:feed:<sha256>          -> username
     cal:feeduser:<username>    {hash, createdAt, lastFetchAt}
   ==================================================================== */

const crypto = require("crypto");
const store = require("./store");
const crm = require("./crm");
const appts = require("./crm-appointments");
const tasks = require("./crm-tasks");
const model = require("./project-model");
const integrations = require("./integrations");

const ROLES = ["owner", "manager"];
const PAST_DAYS = 30;
const FUTURE_DAYS = 365;
const UID_DOMAIN = "crm.mvrtin.com";

function sha(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

async function getJson(k) {
  const raw = await store.cmd(["get", k]);
  return raw ? JSON.parse(raw) : null;
}

async function status(username) {
  const rec = await getJson("cal:feeduser:" + username);
  return rec ? { active: true, createdAt: rec.createdAt, lastFetchAt: rec.lastFetchAt || null } : { active: false };
}

// Creates the link, or replaces it (the previous one stops working).
async function issue(username, by) {
  const before = await getJson("cal:feeduser:" + username);
  if (before) await store.cmd(["del", "cal:feed:" + before.hash]);
  const token = crypto.randomBytes(32).toString("base64url");
  const hash = sha(token);
  await store.cmd(["set", "cal:feed:" + hash, username]);
  await store.cmd(["set", "cal:feeduser:" + username, JSON.stringify({ hash, createdAt: new Date().toISOString(), lastFetchAt: null })]);
  await integrations.audit(by, "google_calendar", before ? "feed_regenerated" : "feed_created", { account: username });
  return { token };
}

async function revoke(username, by) {
  const before = await getJson("cal:feeduser:" + username);
  if (!before) return { revoked: false };
  await store.cmd(["del", "cal:feed:" + before.hash]);
  await store.cmd(["del", "cal:feeduser:" + username]);
  await integrations.audit(by, "google_calendar", "feed_revoked", { account: username });
  return { revoked: true };
}

// Returns the account a token belongs to, or null.
async function resolve(token) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
  const hash = sha(token);
  const username = await store.cmd(["get", "cal:feed:" + hash]);
  if (!username) return null;
  const user = await store.getUser(username);
  if (!user || user.disabled || ROLES.indexOf(user.role) === -1) return null;
  const rec = await getJson("cal:feeduser:" + username);
  if (!rec || rec.hash !== hash) return null;
  rec.lastFetchAt = new Date().toISOString();
  await store.cmd(["set", "cal:feeduser:" + username, JSON.stringify(rec)]);
  return user;
}

/* ---------- iCalendar ---------- */

function esc(v) {
  return String(v || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

// Lines longer than 75 octets are folded (RFC 5545 3.1).
function fold(line) {
  const out = [];
  let buf = "";
  let bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > (out.length ? 74 : 75)) {
      out.push(buf);
      buf = "";
      bytes = 0;
    }
    buf += ch;
    bytes += n;
  }
  out.push(buf);
  return out.join("\r\n ");
}

function utc(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function day(iso) {
  return iso.replace(/-/g, "");
}

function nextDay(iso) {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}

function vevent(e, stamp) {
  const lines = ["BEGIN:VEVENT", "UID:" + e.uid, "DTSTAMP:" + stamp];
  if (e.allDay) lines.push("DTSTART;VALUE=DATE:" + day(e.date), "DTEND;VALUE=DATE:" + nextDay(e.date), "TRANSP:TRANSPARENT");
  else lines.push("DTSTART:" + utc(e.startMs), "DTEND:" + utc(e.endMs));
  lines.push("SUMMARY:" + esc(e.summary));
  if (e.description) lines.push("DESCRIPTION:" + esc(e.description));
  if (e.url) lines.push("URL:" + e.url, "LOCATION:" + esc(e.url));
  if (e.sequence) lines.push("SEQUENCE:" + e.sequence);
  lines.push("END:VEVENT");
  return lines.map(fold).join("\r\n");
}

async function contactLabel(id, cache) {
  if (!id) return "";
  if (cache[id] === undefined) {
    const c = await crm.getContact(id);
    cache[id] = c ? c.company || c.name || "" : "";
  }
  return cache[id];
}

async function events(now) {
  const t = now || Date.now();
  const from = t - PAST_DAYS * 86400e3;
  const to = t + FUTURE_DAYS * 86400e3;
  const cache = {};
  const out = [];
  for (const a of await appts.listAppointments(from, to)) {
    if (a.status === "cancelada") continue;
    const start = Date.parse(a.startTime);
    const who = await contactLabel(a.contactId, cache);
    out.push({
      uid: "cita-" + a.id + "@" + UID_DOMAIN,
      startMs: start,
      endMs: start + (a.durationMinutes || 30) * 60000,
      summary: a.title || "Reunión" + (who ? " · " + who : ""),
      description: ["Cita interna del CRM", who ? "Contacto: " + who : "", a.owner ? "Responsable: " + a.owner : "", a.meetUrl ? "Enlace: " + a.meetUrl : ""].filter(Boolean).join("\n"),
      url: a.meetUrl || null,
      sequence: a.version || 0,
    });
  }
  for (const k of await tasks.listOpenTasks()) {
    if (!k.dueDate) continue;
    const ms = Date.parse(k.dueDate + "T12:00:00Z");
    if (ms < from || ms > to) continue;
    const who = await contactLabel(k.contactId, cache);
    out.push({
      uid: "seguimiento-" + k.id + "@" + UID_DOMAIN,
      allDay: true,
      date: k.dueDate,
      summary: "Seguimiento: " + k.title + (who ? " · " + who : ""),
      description: ["Seguimiento del CRM", k.owner ? "Responsable: " + k.owner : ""].filter(Boolean).join("\n"),
      sequence: k.version || 0,
    });
  }
  for (const id of (await store.listClientIds()) || []) {
    const p = await store.getProject(id);
    if (!p || p.archived || p.status === "completed" || p.status === "delivered") continue;
    const d = model.deliveryDateOf(p);
    if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    out.push({
      uid: "entrega-" + id + "@" + UID_DOMAIN,
      allDay: true,
      date: d,
      summary: "Entrega: " + (p.businessName || id),
      description: "Fecha de entrega del proyecto (CRM)",
    });
  }
  return out;
}

async function ics(now) {
  const stamp = utc(now || Date.now());
  const body = (await events(now)).map((e) => vevent(e, stamp));
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//MARTIN GROW//CRM//ES",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:Mvrtin Grow® CRM",
    "X-WR-TIMEZONE:America/Santo_Domingo",
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
  ].concat(body, ["END:VCALENDAR"]).join("\r\n") + "\r\n";
}

module.exports = { status, issue, revoke, resolve, events, ics, ROLES };
