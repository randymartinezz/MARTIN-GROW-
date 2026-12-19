"use strict";

/* ====================================================================
   GET /api/config
   Tiny public, read-only config endpoint — lets the static front end
   pick up server-side configuration (currently just the Calendly event
   URL) without a build step. Returns null for anything not yet set
   rather than a fabricated/placeholder value.
   ==================================================================== */

const store = require("./_lib/store");

module.exports = async (req, res) => {
  if (req.method !== "GET") {
    res.status(405).send("method_not_allowed");
    return;
  }
  res.setHeader("Cache-Control", "public, max-age=60");
  res.status(200).json({
    calendlyUrl: process.env.CALENDLY_EVENT_URL || null,
    // Which database this deployment talks to ("production" only on the
    // Production deployment). No host or credential, just the label, so
    // Preview isolation can be checked from outside without signing in.
    store: (({ environment, database, configured }) => ({ environment, database, configured }))(store.describe()),
  });
};
