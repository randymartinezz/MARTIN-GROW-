"use strict";

/* ====================================================================
   POST /api/book
   Body: { name, email, phone, company, site, about, teamSize,
           objective, timeline, date, slot, hp, consent, idempotencyKey }

   Creates a real Google Calendar event (OAuth2 as the real MARTIN
   GROW account — see api/_lib/google.js — with a Meet link and a
   native attendee invitation) once Google credentials are configured.

   Protections against double-booking / abuse, in order:
     1. Rate limit per IP (api/_lib/store.js) — requires KV/Upstash.
     2. Idempotency key: the SAME submission (client retry, double
        click) is only ever processed once; replays get the cached
        result instead of a second event. Requires KV/Upstash.
     3. A live freeBusy recheck immediately before writing — closes the
        race window between the slot the client saw and this request,
        for two DIFFERENT people booking the same slot at once.
   #1 and #2 need a persistent store configured (see CONFIGURATION.md);
   without it they no-op and only #3 remains, which this project does
   NOT treat as sufficient on its own, so being unconfigured is a real
   gap — flagged loudly in CONFIGURATION.md, not silently accepted.

   Never fabricates a confirmation: any missing configuration, Calendar
   error, or validation failure returns confirmed:false with a reason,
   and the front end (assets/js/main.js) shows an honest error state
   with a manual WhatsApp fallback — it no longer auto-opens a mailto
   draft or claims a booking happened without a real Calendar event.
   ==================================================================== */

const google = require("./_lib/google");
const store = require("./_lib/store");

const SLOT_HOURS = {
  "9:00 AM": 9,
  "10:00 AM": 10,
  "11:00 AM": 11,
  "1:00 PM": 13,
  "2:00 PM": 14,
  "3:00 PM": 15,
  "4:00 PM": 16,
};

const RATE_LIMIT_MAX = 8;
const RATE_LIMIT_WINDOW_SECONDS = 600;

function sanitize(v, max) {
  if (typeof v !== "string") return "";
  return v.slice(0, max || 500).replace(/[\r\n]+/g, " ").trim();
}

function clientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.length) return fwd.split(",")[0].trim();
  return (req.socket && req.socket.remoteAddress) || "unknown";
}

function slotToRange(dateStr, slotLabel) {
  const hour = SLOT_HOURS[slotLabel];
  if (hour == null || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const h = String(hour).padStart(2, "0");
  return { start: dateStr + "T" + h + ":00:00", end: dateStr + "T" + h + ":30:00" };
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ confirmed: false, reason: "method_not_allowed" });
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

  // Silently "succeed" for the honeypot without doing any real work.
  if (sanitize(body.hp, 100)) {
    res.status(200).json({ confirmed: false, reason: "rejected" });
    return;
  }

  if (!body.consent) {
    res.status(400).json({ confirmed: false, reason: "consent_required" });
    return;
  }

  const storeReady = store.isConfigured();
  const idemKey = sanitize(body.idempotencyKey, 100);

  if (storeReady) {
    try {
      const count = await store.incrementRateLimit("book:" + clientIp(req), RATE_LIMIT_WINDOW_SECONDS);
      if (count > RATE_LIMIT_MAX) {
        res.status(429).json({ confirmed: false, reason: "rate_limited" });
        return;
      }
    } catch (err) {
      console.error("book.js rate limit check failed", err);
    }

    if (idemKey) {
      try {
        const cached = await store.getIdempotentResult(idemKey);
        if (cached) {
          res.status(200).json(cached);
          return;
        }
        const firstTime = await store.reserveOnce("book:lock:" + idemKey, 60);
        if (!firstTime) {
          res.status(409).json({ confirmed: false, reason: "duplicate_in_progress" });
          return;
        }
      } catch (err) {
        console.error("book.js idempotency check failed", err);
      }
    }
  }

  async function finish(status, result) {
    if (storeReady && idemKey) {
      await store.setIdempotentResult(idemKey, result, 3600).catch((err) => {
        console.error("book.js failed to cache idempotent result", err);
      });
    }
    res.status(status).json(result);
  }

  if (!google.isConfigured()) {
    await finish(503, { confirmed: false, reason: "not_configured" });
    return;
  }

  const range = slotToRange(sanitize(body.date, 10), sanitize(body.slot, 20));
  if (!range) {
    await finish(400, { confirmed: false, reason: "invalid_slot" });
    return;
  }

  const name = sanitize(body.name, 120);
  const emailAddr = sanitize(body.email, 160);
  const phone = sanitize(body.phone, 40);
  if (!name || phone.replace(/\D/g, "").length < 7) {
    await finish(400, { confirmed: false, reason: "missing_fields" });
    return;
  }

  try {
    // America/Santo_Domingo (AST) has no DST, so "-04:00" is always
    // correct here — no calendar/timezone library needed for this.
    const startISO = range.start + "-04:00";
    const endISO = range.end + "-04:00";

    const busy = await google.freeBusy(startISO, endISO);
    if (busy && busy.length) {
      await finish(200, { confirmed: false, reason: "slot_taken" });
      return;
    }

    const description = [
      "Email: " + (emailAddr || "—"),
      "WhatsApp: " + phone,
      "Empresa: " + (sanitize(body.company, 160) || "—"),
      "Sitio/Instagram: " + (sanitize(body.site, 200) || "—"),
      "Negocio: " + (sanitize(body.about, 600) || "—"),
      "Tamaño de equipo: " + (sanitize(body.teamSize, 40) || "—"),
      "Objetivo: " + (sanitize(body.objective, 80) || "—"),
      "Cuándo comenzar: " + (sanitize(body.timeline, 80) || "—"),
      "",
      "Generado automáticamente por martingrow.com",
    ].join("\n");

    const event = await google.createEvent({
      summary: "Llamada estratégica — " + name,
      description,
      startISO,
      endISO,
      attendeeEmail: emailAddr || undefined,
    });

    let meetLink = "";
    if (event.conferenceData && Array.isArray(event.conferenceData.entryPoints)) {
      const videoEntry = event.conferenceData.entryPoints.find((e) => e.entryPointType === "video");
      if (videoEntry) meetLink = videoEntry.uri;
    }

    await finish(200, { confirmed: true, eventId: event.id, meetLink, startTime: startISO });
  } catch (err) {
    console.error("book.js error", err.message);
    await finish(500, { confirmed: false, reason: "error" });
  }
};
