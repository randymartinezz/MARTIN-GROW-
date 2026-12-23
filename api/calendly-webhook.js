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
   lead's id. Bookings without it (made on Calendly's own page) are
   matched by the invitee's exact email, or recorded as a new lead.
   Cancellations and reschedules update the same records; the rules
   are in api/_lib/bookings.js. Only a signature-verified invitee.created event can mark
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
const bookings = require("./_lib/bookings");

const SIGNATURE_TOLERANCE_SECONDS = 180;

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

  if ((eventType !== "invitee.created" && eventType !== "invitee.canceled") || !data) {
    // Acknowledge any other subscribed event type without action.
    res.status(200).json({ ok: true, ignored: true });
    return;
  }
  if (!store.isConfigured()) {
    res.status(200).json({ ok: true, matched: false });
    return;
  }

  try {
    const result = eventType === "invitee.created" ? await bookings.recordBooking(data) : await bookings.recordCancellation(data);
    res.status(200).json(Object.assign({ ok: true }, result));
  } catch (err) {
    // Not a 2xx on purpose: Calendly retries for up to 24 hours, and every
    // step here is safe to repeat, so a booking isn't lost to a brief outage.
    console.error("calendly webhook failed", eventType, err && err.message);
    res.status(503).json({ ok: false, reason: "store_error" });
  }
};

module.exports.config = { api: { bodyParser: false } };
