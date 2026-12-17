"use strict";

/* ====================================================================
   GET /api/availability?date=YYYY-MM-DD
   Returns real freebusy-derived open slots for that day, once Google
   Calendar OAuth credentials are configured (see api/_lib/google.js
   and CONFIGURATION.md).

   Until then, returns 503 { error: "not_configured" } — the front end
   (assets/js/main.js, fetchRealAvailability) already treats any
   non-2xx response as "stay on the suggested fallback slots", so this
   never fabricates fake availability; it just isn't live yet.
   ==================================================================== */

const google = require("./_lib/google");
const store = require("./_lib/store");

// Same anchor times as the client's static SLOTS fallback in main.js,
// so the shape of a "real" response matches what users already see.
const SLOT_HOURS = [
  { label: "9:00 AM", hour: 9 },
  { label: "10:00 AM", hour: 10 },
  { label: "11:00 AM", hour: 11 },
  { label: "1:00 PM", hour: 13 },
  { label: "2:00 PM", hour: 14 },
  { label: "3:00 PM", hour: 15 },
  { label: "4:00 PM", hour: 16 },
];

const RATE_LIMIT_MAX = 40;
const RATE_LIMIT_WINDOW_SECONDS = 600;

function clientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.length) return fwd.split(",")[0].trim();
  return (req.socket && req.socket.remoteAddress) || "unknown";
}

module.exports = async (req, res) => {
  if (req.method !== "GET") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }

  if (store.isConfigured()) {
    try {
      const count = await store.incrementRateLimit("avail:" + clientIp(req), RATE_LIMIT_WINDOW_SECONDS);
      if (count > RATE_LIMIT_MAX) {
        res.status(429).json({ error: "rate_limited" });
        return;
      }
    } catch (err) {
      console.error("availability.js rate limit check failed", err);
    }
  }

  if (!google.isConfigured()) {
    res.status(503).json({ error: "not_configured" });
    return;
  }

  const date = typeof req.query.date === "string" ? req.query.date : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    res.status(400).json({ error: "invalid_date" });
    return;
  }

  try {
    // America/Santo_Domingo (AST) has no DST, so "-04:00" is always
    // correct here — no calendar/timezone library needed for this.
    const dayStart = date + "T00:00:00-04:00";
    const dayEnd = date + "T23:59:59-04:00";
    const busy = await google.freeBusy(dayStart, dayEnd);

    const open = SLOT_HOURS.filter((s) => {
      const startMs = new Date(date + "T" + String(s.hour).padStart(2, "0") + ":00:00-04:00").getTime();
      const endMs = new Date(date + "T" + String(s.hour).padStart(2, "0") + ":30:00-04:00").getTime();
      return !busy.some((b) => {
        const bStart = new Date(b.start).getTime();
        const bEnd = new Date(b.end).getTime();
        return startMs < bEnd && endMs > bStart;
      });
    });

    res.status(200).json({ slots: open.map((s) => ({ label: s.label })) });
  } catch (err) {
    console.error("availability.js error", err.message);
    res.status(500).json({ error: "error" });
  }
};
