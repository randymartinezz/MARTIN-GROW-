"use strict";

/* ====================================================================
   POST /api/lead
   Two shapes of request:

   1. Initial application submission (no `id` in the body) — sent the
      moment the visitor finishes the qualification questions and the
      optional WhatsApp-consent step, so the application is captured
      even if they never complete booking. Storage is NOT gated on
      WhatsApp consent — a visitor who declines WhatsApp follow-up is
      still a valid, storable lead and can still proceed to Calendly;
      `whatsappConsent` is recorded purely as a fact about the lead,
      alongside its timestamp and the consent copy version shown.
      Stores the lead (api/_lib/store.js) and emails a notification
      (api/_lib/email.js), each independently optional. Returns the
      new record's `id`.

   2. Booking-confirmed update (`id` present, matching a prior
      response) — sent once Calendly's embed posts a
      calendly.event_scheduled message client-side. Amends the SAME
      lead record with the Calendly event/invitee references rather
      than creating a duplicate. This is a client-side confirmation
      signal; the server-verified one is api/calendly-webhook.js, and
      it always wins. An unknown id changes nothing.

   With no storage/notification configured, this still returns 200
   { stored: false } rather than erroring — a missing channel must
   never surface as a failure to the visitor-facing booking flow.
   ==================================================================== */

const email = require("./_lib/email");
const store = require("./_lib/store");
const crm = require("./_lib/crm");
const bookings = require("./_lib/bookings");

const RATE_LIMIT_MAX = 20;
const RATE_LIMIT_WINDOW_SECONDS = 600;
const DEFAULT_RETENTION_DAYS = 400;
const ID_PATTERN = /^[a-z0-9-]{1,64}$/i;

function sanitize(v, max) {
  if (typeof v !== "string") return "";
  return v.slice(0, max || 500).replace(/[\r\n]+/g, " ").trim();
}

function clientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.length) return fwd.split(",")[0].trim();
  return (req.socket && req.socket.remoteAddress) || "unknown";
}

function genId() {
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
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

  const incomingId = sanitize(body.id, 64);
  const isConfirmationUpdate = Boolean(incomingId) && ID_PATTERN.test(incomingId) && body.calendlyConfirmed;

  if (isConfirmationUpdate) {
    let result = { stored: false, updated: false };
    if (storeReady) {
      try {
        const retentionDays = Number(process.env.LEAD_RETENTION_DAYS) || DEFAULT_RETENTION_DAYS;
        await bookings.withLeadLock(incomingId, async () => {
          const existing = await store.getLead(incomingId);
          // No such application: nothing to confirm (never create an empty
          // "confirmed" record). Already verified by Calendly's webhook:
          // the browser has nothing better to say.
          if (!existing) return;
          if (existing.serverVerified) {
            result = { stored: true, updated: false };
            return;
          }
          const merged = Object.assign({}, existing, {
            calendlyConfirmed: true,
            calendlyEventUri: sanitize(body.calendlyEventUri, 300),
            calendlyInviteeUri: sanitize(body.calendlyInviteeUri, 300),
            calendlyConfirmedAt: new Date().toISOString(),
            bookingStatus: "confirmed",
          });
          await store.saveLead(incomingId, merged, retentionDays);
          await store.markLeadConfirmed(incomingId);
          result = { stored: true, updated: true };
          if (!existing.calendlyConfirmed) await crm.onBookingConfirmed(incomingId, merged, "browser");
        });
      } catch (err) {
        console.error("lead confirmation update failed", err);
      }
    }
    res.status(200).json(Object.assign({ id: incomingId }, result));
    return;
  }

  const objectives = Array.isArray(body.objectives)
    ? body.objectives.slice(0, 3).map((v) => sanitize(v, 80)).filter(Boolean)
    : [];

  const lead = {
    receivedAt: new Date().toISOString(),
    name: sanitize(body.name, 120),
    email: sanitize(body.email, 160),
    phone: sanitize(body.phone, 40),
    company: sanitize(body.company, 160),
    industry: sanitize(body.industry, 80),
    stage: sanitize(body.stage, 120),
    objectives,
    timeline: sanitize(body.timeline, 80),
    instagram: sanitize(body.instagram, 200),
    website: sanitize(body.website, 200),
    source: sanitize(body.source, 80) || "martingrow.com",
    whatsappConsent: body.whatsappConsent === true,
    whatsappConsentedAt: sanitize(body.whatsappConsentedAt, 40) || new Date().toISOString(),
    whatsappConsentVersion: sanitize(body.whatsappConsentVersion, 40),
    status: "application_completed",
    bookingStatus: "pending",
    calendlyConfirmed: false,
    salesStatus: "nuevo",
    notes: "",
  };

  if (!lead.name && !lead.email && !lead.phone) {
    res.status(400).json({ stored: false, error: "empty_lead" });
    return;
  }

  const id = genId();
  const result = { secureStored: false, emailed: false };

  if (storeReady) {
    try {
      const retentionDays = Number(process.env.LEAD_RETENTION_DAYS) || DEFAULT_RETENTION_DAYS;
      await store.saveLead(id, lead, retentionDays);
      await store.addLeadToIndex(id, Date.parse(lead.receivedAt) || Date.now());
      result.secureStored = true;
    } catch (err) {
      console.error("lead secure storage failed", err);
    }
    // CRM: link this application to its contact (same email = same
    // person). Best-effort — never affects the visitor's flow.
    if (result.secureStored) {
      try {
        await crm.linkLead(id, lead, "formulario");
      } catch (err) {
        console.error("crm link failed", err && err.message);
      }
    }
  }

  if (email.isConfigured()) {
    try {
      await email.sendLeadEmail({
        subject: "Nueva aplicación — " + (lead.name || "sin nombre"),
        text: Object.keys(lead)
          .map((k) => k + ": " + (lead[k] === true ? "sí" : lead[k] || "—"))
          .join("\n"),
      });
      result.emailed = true;
    } catch (err) {
      console.error("lead email failed", err);
    }
  }

  res.status(200).json(
    Object.assign({ stored: result.secureStored || result.emailed, id: result.secureStored ? id : null }, result)
  );
};
