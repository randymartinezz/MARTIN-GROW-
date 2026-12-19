"use strict";

/* ====================================================================
   GET /api/calendar-feed?t=<secret> — the private iCalendar feed an
   Owner or Manager subscribed to from Google Calendar (see
   _lib/calendar-feed.js). No session cookie: the secret link is the
   credential, and a wrong, revoked or regenerated link gets 404.
   ==================================================================== */

const store = require("./_lib/store");
const feed = require("./_lib/calendar-feed");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex");
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  if (!store.isConfigured()) {
    res.status(503).json({ error: "store_not_configured" });
    return;
  }
  try {
    const user = await feed.resolve(String((req.query && req.query.t) || ""));
    if (!user) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const body = await feed.ics();
    res.setHeader("Content-Type", "text/calendar; charset=utf-8");
    res.setHeader("Content-Disposition", 'inline; filename="martin-grow-crm.ics"');
    res.status(200).send(body);
  } catch (err) {
    res.status(500).json({ error: "server_error" });
  }
};
