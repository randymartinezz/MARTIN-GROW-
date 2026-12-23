"use strict";

/* ====================================================================
   POST /api/admin/reflection — the signed-in staff member's reflection.

   Answers { show, date, name?, text? }. Mondays and Fridays only, in
   America/Santo_Domingo and by the server's clock. The first call of the
   day reserves it for that account, so a refresh, a new login, another
   tab or another device gets { show: false } until the next eligible day.
   The panel calls it only at the moment it is ready to show the text.

   { sample: true } returns a random text any day and reserves nothing.
   It works only in Preview deployments, for reviewing the design.
   ==================================================================== */

const auth = require("../_lib/auth");
const reflections = require("../_lib/reflections");
const store = require("../_lib/store");

const RESERVE_SECONDS = 2 * 24 * 60 * 60; // the key names the day; this only cleans up

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  const session = await auth.requireRole(req, res, ["owner", "manager", "sales"]);
  if (!session) return;

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch (e) {
      body = {};
    }
  }
  const sample = Boolean(body && body.sample === true) && process.env.VERCEL_ENV === "preview";
  const day = reflections.forInstant(Date.now());
  res.setHeader("Cache-Control", "no-store");
  if (!sample && !day.eligible) {
    res.status(200).json({ show: false, date: day.date });
    return;
  }

  try {
    const user = await store.getUser(session.username);
    if (!sample && !(await store.reserveOnce("reflection:" + session.username + ":" + day.date, RESERVE_SECONDS))) {
      res.status(200).json({ show: false, seen: true, date: day.date });
      return;
    }
    const index = sample ? Math.floor(Math.random() * reflections.TOTAL) : day.index;
    res.status(200).json({
      show: true,
      date: day.date,
      // First name from "Mi perfil"; empty when the account has none.
      name: String((user && user.displayName) || "").trim().split(/\s+/)[0],
      text: reflections.textAt(index),
    });
  } catch (err) {
    res.status(503).json({ error: "store_error" });
  }
};
