"use strict";

/* ====================================================================
   POST /api/calendly-webhook — server-verified booking confirmation.

   Calendly's Scheduling API and webhooks are available on the Free
   plan (confirmed directly against Calendly's developer docs/help
   center, Dec 2026 — this was NOT true in the past, which is why
   CONFIGURATION.md previously documented client-side-only
   confirmation as the only option). This endpoint verifies Calendly's
   HMAC signature, then correlates the booking back to the lead that
   created it via the utm_content tracking param the booking widget is
   initialized with (assets/js/main.js, initCalendly) — set to that
   lead's id. Only a signature-verified invitee.created event can mark
   a lead confirmed; nothing here ever trusts the request shape alone.

   The widget's own calendly.event_scheduled postMessage handler
   (assets/js/main.js) still shows the visitor instant success-screen
   feedback — that UX signal is untouched. This endpoint is the
   authoritative, server-side one the admin dashboard relies on.

   Needs CALENDLY_WEBHOOK_SIGNING_KEY set (see CONFIGURATION.md for
   how the one-time webhook subscription is created). Until then this
   endpoint simply acknowledges and does nothing — confirmation falls
   back to the pre-existing client-side signal only, never breaking
   the booking flow.
   ==================================================================== */

const crypto = require("crypto");
const store = require("./_lib/store");
const crm = require("./_lib/crm");

const SIGNATURE_TOLERANCE_SECONDS = 180;
const ID_PATTERN = /^[a-z0-9-]{1,64}$/i;

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function verifySignature(rawBody, header, signingKey) {
  if (!header || typeof header !== "string") return false;
  const parts = {};
  header.split(",").forEach((kv) => {
    const idx = kv.indexOf("=");
    if (idx === -1) return;
    parts[kv.slice(0, idx).trim()] = kv.slice(idx + 1).trim();
  });
  const t = parts.t;
  const v1 = parts.v1;
  if (!t || !v1) return false;

  const age = Math.abs(Date.now() / 1000 - Number(t));
  if (!isFinite(age) || age > SIGNATURE_TOLERANCE_SECONDS) return false;

  const expected = crypto.createHmac("sha256", signingKey).update(t + "." + rawBody.toString("utf8")).digest("hex");

  const expectedBuf = Buffer.from(expected, "hex");
  let gotBuf;
  try {
    gotBuf = Buffer.from(v1, "hex");
  } catch (e) {
    return false;
  }
  if (expectedBuf.length !== gotBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, gotBuf);
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }

  let signingKey = process.env.CALENDLY_WEBHOOK_SIGNING_KEY;
  if (!signingKey && store.isConfigured()) {
    signingKey = await store.getCalendlyWebhookSigningKey();
  }
  if (!signingKey) {
    res.status(200).json({ ok: false, reason: "not_configured" });
    return;
  }

  let rawBody;
  try {
    rawBody = await readRawBody(req);
  } catch (err) {
    res.status(400).json({ error: "body_read_failed" });
    return;
  }

  if (!verifySignature(rawBody, req.headers["calendly-webhook-signature"], signingKey)) {
    res.status(401).json({ error: "invalid_signature" });
    return;
  }

  let payload;
  try {
    payload = JSON.parse(rawBody.toString("utf8"));
  } catch (err) {
    res.status(400).json({ error: "invalid_json" });
    return;
  }

  const eventType = payload && payload.event;
  const data = payload && payload.payload;

  if (eventType !== "invitee.created" || !data) {
    // Acknowledge any other subscribed event type without action.
    res.status(200).json({ ok: true, ignored: true });
    return;
  }

  const tracking = data.tracking || {};
  const leadId = typeof tracking.utm_content === "string" ? tracking.utm_content.trim() : "";

  if (!leadId || !ID_PATTERN.test(leadId) || !store.isConfigured()) {
    res.status(200).json({ ok: true, matched: false });
    return;
  }

  try {
    const existing = await store.getLead(leadId);
    if (!existing) {
      res.status(200).json({ ok: true, matched: false });
      return;
    }
    const retentionDays = Number(process.env.LEAD_RETENTION_DAYS) || 400;
    const merged = Object.assign({}, existing, {
      calendlyConfirmed: true,
      calendlyEventUri: typeof data.event === "string" ? data.event.slice(0, 300) : "",
      calendlyInviteeUri: typeof data.uri === "string" ? data.uri.slice(0, 300) : "",
      calendlyConfirmedAt: new Date().toISOString(),
      bookingStatus: "confirmed",
      bookingConfirmedVia: "calendly_webhook",
      serverVerified: true,
    });
    await store.saveLead(leadId, merged, retentionDays);
    await store.markLeadConfirmed(leadId);
    if (!existing.serverVerified) {
      const contactId = await crm.contactIdForLead(leadId).catch(() => null);
      if (contactId) await crm.logActivity(contactId, "booking_confirmed", "calendly", { leadId, via: "webhook" }).catch(() => null);
    }
    res.status(200).json({ ok: true, matched: true });
  } catch (err) {
    console.error("calendly webhook lead update failed", err);
    res.status(200).json({ ok: false, reason: "store_error" });
  }
};

module.exports.config = { api: { bodyParser: false } };
