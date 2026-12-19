"use strict";

/* ====================================================================
   POST /api/admin/change-password — self-service password change for
   the currently logged-in user (Owner or Manager). Requires the
   current password, so this can't be used to touch another account —
   for a forgotten-password recovery, see the Owner-only reset in
   api/admin/users.js (PATCH with newPassword).
   ==================================================================== */

const store = require("../_lib/store");
const auth = require("../_lib/auth");

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }

  const session = await auth.requireRole(req, res, ["owner", "manager", "sales"]);
  if (!session) return;

  if (!store.isConfigured()) {
    res.status(503).json({ error: "store_not_configured" });
    return;
  }

  try {
    const count = await store.incrementRateLimit("admin_changepw:" + session.username, 600);
    if (count > 8) {
      res.status(429).json({ error: "rate_limited" });
      return;
    }
  } catch (err) {
    // Fail open on rate-limit infra errors.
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

  const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
  const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";

  if (!currentPassword || !newPassword) {
    res.status(400).json({ error: "missing_fields" });
    return;
  }
  if (newPassword.length < 10) {
    res.status(400).json({ error: "weak_password" });
    return;
  }

  const user = await store.getUser(session.username);
  if (!user) {
    res.status(404).json({ error: "not_found" });
    return;
  }

  const ok = await auth.verifyPassword(currentPassword, user.passwordHash);
  if (!ok) {
    res.status(401).json({ error: "invalid_current_password" });
    return;
  }

  user.passwordHash = await auth.hashPassword(newPassword);
  user.passwordChangedAt = new Date().toISOString();
  await store.saveUser(session.username, user);

  res.status(200).json({ ok: true });
};
