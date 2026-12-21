"use strict";

/* ====================================================================
   /api/whatsapp-webhook — official WhatsApp Business Platform webhook.

   GET   Meta's one-time subscription check: answers hub.challenge only
         when hub.verify_token equals WHATSAPP_VERIFY_TOKEN.
   POST  Message events. The raw body must carry a valid
         X-Hub-Signature-256 (HMAC-SHA256 with WHATSAPP_APP_SECRET);
         anything else is rejected and nothing is stored. Each event is
         stored once (by message id), so Meta's redeliveries are harmless.

   Without WHATSAPP_APP_SECRET the endpoint answers 503 and stores nothing:
   an unverified request can never create a message.
   ==================================================================== */

const whatsapp = require("./_lib/whatsapp");
const inbox = require("./_lib/wa-inbox");

const MAX_BODY = 1024 * 1024;

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    if (Buffer.isBuffer(req.rawBody)) return resolve(req.rawBody);
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("too_large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

module.exports = async (req, res) => {
  if (req.method === "GET") {
    const challenge = whatsapp.verifySubscription(req.query || {});
    if (!challenge) {
      res.status(403).send("forbidden");
      return;
    }
    res.setHeader("Content-Type", "text/plain");
    res.status(200).send(challenge);
    return;
  }
  if (req.method !== "POST") {
    res.status(405).send("method_not_allowed");
    return;
  }

  const secret = process.env.WHATSAPP_APP_SECRET || "";
  if (!secret) {
    res.status(503).json({ error: "not_configured" });
    return;
  }

  let raw;
  try {
    raw = await readRawBody(req);
  } catch (err) {
    res.status(413).json({ error: "invalid_body" });
    return;
  }
  const header = req.headers && req.headers["x-hub-signature-256"];
  if (!whatsapp.verifySignature(raw, header, secret)) {
    await inbox.logError("bad_signature", {}).catch(() => {});
    res.status(401).json({ error: "invalid_signature" });
    return;
  }

  let body;
  try {
    body = JSON.parse(raw.toString("utf8"));
  } catch (err) {
    res.status(400).json({ error: "invalid_json" });
    return;
  }

  const events = whatsapp.parseWebhook(body);
  let failed = 0;
  for (const ev of events) {
    try {
      await inbox.ingest(ev, { simulated: false });
    } catch (err) {
      failed++;
      await inbox.logError("ingest_failed", { kind: ev.kind, field: ev.field || null, error: String((err && err.message) || "").slice(0, 80) }).catch(() => {});
    }
  }
  // A failure is answered with 500 so Meta retries; events already stored
  // are skipped on the retry by their message id.
  if (failed) {
    res.status(500).json({ error: "partial_failure", failed });
    return;
  }
  res.status(200).json({ ok: true, events: events.length });
};

module.exports.config = { api: { bodyParser: false } };
