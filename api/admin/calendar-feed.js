"use strict";

/* ====================================================================
   /api/admin/calendar-feed — the caller's own private calendar link
   (Google Calendar, Integraciones V1.0 phase 2). Owner and Manager only.

   GET     {active, createdAt?, lastFetchAt?}
   POST    creates or regenerates the link; the URL is returned ONCE
   DELETE  revokes it
   ==================================================================== */

const store = require("../_lib/store");
const auth = require("../_lib/auth");
const feed = require("../_lib/calendar-feed");

function baseUrl(req) {
  const host = String((req.headers && (req.headers["x-forwarded-host"] || req.headers.host)) || "www.mvrtin.com");
  return "https://" + host.replace(/[^A-Za-z0-9.:-]/g, "");
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const session = await auth.requireRole(req, res, feed.ROLES);
  if (!session) return;
  if (!store.isConfigured()) {
    res.status(503).json({ error: "store_not_configured" });
    return;
  }
  const me = session.username;
  try {
    if (req.method === "GET") {
      res.status(200).json(await feed.status(me));
      return;
    }
    if (req.method === "POST") {
      const { token } = await feed.issue(me, me);
      res.status(200).json(Object.assign(await feed.status(me), { url: baseUrl(req) + "/api/calendar-feed?t=" + token }));
      return;
    }
    if (req.method === "DELETE") {
      await feed.revoke(me, me);
      res.status(200).json({ active: false });
      return;
    }
    res.status(405).json({ error: "method_not_allowed" });
  } catch (err) {
    res.status(500).json({ error: "server_error" });
  }
};
