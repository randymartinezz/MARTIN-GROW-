"use strict";

/* ====================================================================
   POST /api/lead
   Body: same shape as /api/book — called independently of (and in
   addition to) the Calendar booking attempt, so a lead is still
   captured even if someone abandons before confirming a time, or if
   Calendar booking itself fails.

   Records the lead up to three ways, each independently optional:
     1. Secure, retained storage in KV/Upstash (api/_lib/store.js) —
        the authoritative record, access-controlled by Vercel's own
        env-var secrets, with an explicit retention window
        (LEAD_RETENTION_DAYS, default 400 days).
     2. Email notification via Resend (api/_lib/email.js)
     3. A row appended to a Google Sheet via the same OAuth account
        used for Calendar (api/_lib/google.js) — set
        GOOGLE_LEADS_SHEET_ID to enable this.
   With none configured, this still returns 200 { stored: false }
   rather than erroring — a missing notification/storage channel must
   never surface as a failure to the visitor-facing booking flow.

   Requires `consent: true` in the body — the front end only sends
   this once the visitor has checked the consent box on the contact
   step (assets/js/main.js / index.html, "Acepto que MARTIN GROW® use
   estos datos..."). A lead submitted without consent is rejected
   rather than silently stored.
   ==================================================================== */

const email = require("./_lib/email");
const google = require("./_lib/google");
const store = require("./_lib/store");

const RATE_LIMIT_MAX = 20;
const RATE_LIMIT_WINDOW_SECONDS = 600;
const DEFAULT_RETENTION_DAYS = 400;

function sanitize(v, max) {
  if (typeof v !== "string") return "";
  return v.slice(0, max || 500).replace(/[\r\n]+/g, " ").trim();
}

function clientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.length) return fwd.split(",")[0].trim();
  return (req.socket && req.socket.remoteAddress) || "unknown";
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ stored: false, error: "method_not_allowed" });
    return;
  }

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch (e) {
      body = {};
    }
  }
  body = body || {};

  if (sanitize(body.hp, 100)) {
    res.status(200).json({ stored: false, reason: "rejected" });
    return;
  }

  if (!body.consent) {
    res.status(400).json({ stored: false, reason: "consent_required" });
    return;
  }

  const storeReady = store.isConfigured();
  if (storeReady) {
    try {
      const count = await store.incrementRateLimit("lead:" + clientIp(req), RATE_LIMIT_WINDOW_SECONDS);
      if (count > RATE_LIMIT_MAX) {
        res.status(429).json({ stored: false, reason: "rate_limited" });
        return;
      }
    } catch (err) {
      console.error("lead.js rate limit check failed", err);
    }
  }

  const lead = {
    receivedAt: new Date().toISOString(),
    name: sanitize(body.name, 120),
    email: sanitize(body.email, 160),
    phone: sanitize(body.phone, 40),
    company: sanitize(body.company, 160),
    site: sanitize(body.site, 200),
    about: sanitize(body.about, 600),
    teamSize: sanitize(body.teamSize, 40),
    objective: sanitize(body.objective, 80),
    timeline: sanitize(body.timeline, 80),
    humanSchedule: sanitize(body.humanSchedule, 120),
    source: sanitize(body.source, 80) || "martingrow.com",
    consent: true,
    consentedAt: sanitize(body.consentedAt, 40) || new Date().toISOString(),
  };

  if (!lead.name && !lead.email && !lead.phone) {
    res.status(400).json({ stored: false, error: "empty_lead" });
    return;
  }

  const result = { secureStored: false, emailed: false, sheetStored: false };

  if (storeReady) {
    try {
      const id = lead.receivedAt.replace(/[^0-9]/g, "") + "-" + Math.random().toString(36).slice(2, 8);
      const retentionDays = Number(process.env.LEAD_RETENTION_DAYS) || DEFAULT_RETENTION_DAYS;
      await store.saveLead(id, lead, retentionDays);
      result.secureStored = true;
    } catch (err) {
      console.error("lead secure storage failed", err);
    }
  }

  if (email.isConfigured()) {
    try {
      await email.sendLeadEmail({
        subject: "Nuevo lead — " + (lead.name || "sin nombre"),
        text: Object.keys(lead)
          .map((k) => k + ": " + (lead[k] === true ? "sí" : lead[k] || "—"))
          .join("\n"),
      });
      result.emailed = true;
    } catch (err) {
      console.error("lead email failed", err);
    }
  }

  if (process.env.GOOGLE_LEADS_SHEET_ID && google.isConfigured()) {
    try {
      await google.appendSheetRow(process.env.GOOGLE_LEADS_SHEET_ID, "A:M", [
        lead.receivedAt,
        lead.name,
        lead.email,
        lead.phone,
        lead.company,
        lead.site,
        lead.about,
        lead.teamSize,
        lead.objective,
        lead.timeline,
        lead.humanSchedule,
        lead.source,
        lead.consentedAt,
      ]);
      result.sheetStored = true;
    } catch (err) {
      console.error("lead sheet append failed", err);
    }
  }

  res.status(200).json(Object.assign({ stored: result.secureStored || result.emailed || result.sheetStored }, result));
};
