"use strict";

/* ====================================================================
   GET/POST/PATCH /api/admin/users — Owner-only account management.
   Owner creates/disables Manager and Sales accounts (POST role:
   "manager" | "sales") and can reset a Manager's
   password (the only recovery path, since there's no email on file);
   the Owner account itself can't be disabled, demoted, or reset
   through this endpoint.
   ==================================================================== */

const store = require("../_lib/store");
const auth = require("../_lib/auth");
const fin = require("../_lib/finance");

const USERNAME_PATTERN = /^[a-z0-9_.-]{3,32}$/;

function sanitizeUsername(v) {
  return typeof v === "string" ? v.trim().toLowerCase().slice(0, 32) : "";
}

module.exports = async (req, res) => {
  const session = await auth.requireRole(req, res, ["owner"]);
  if (!session) return;

  if (!store.isConfigured()) {
    res.status(503).json({ error: "store_not_configured" });
    return;
  }

  if (req.method === "GET") {
    const users = await store.listUsers();
    res.status(200).json({
      users: users.map((u) => ({ username: u.username, displayName: u.displayName || "", role: u.role, disabled: !!u.disabled, createdAt: u.createdAt, finance: u.role === "owner" ? null : fin.cleanPermissions(u.finance) })),
    });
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

  if (req.method === "POST") {
    const username = sanitizeUsername(body.username);
    const password = typeof body.password === "string" ? body.password : "";
    if (!username || !USERNAME_PATTERN.test(username)) {
      res.status(400).json({ error: "invalid_username" });
      return;
    }
    if (password.length < 10) {
      res.status(400).json({ error: "weak_password" });
      return;
    }
    const existing = await store.getUser(username);
    if (existing) {
      res.status(409).json({ error: "user_exists" });
      return;
    }
    const passwordHash = await auth.hashPassword(password);
    // Owner creates Managers and Sales representatives (Growth CRM).
    const role = body.role === "sales" ? "sales" : "manager";
    const user = { username, passwordHash, role, disabled: false, createdAt: new Date().toISOString() };
    await store.saveUser(username, user);
    res.status(200).json({ username: user.username, role: user.role });
    return;
  }

  if (req.method === "PATCH") {
    const targetUsername = sanitizeUsername(body.username);
    if (!targetUsername) {
      res.status(400).json({ error: "invalid_username" });
      return;
    }
    const target = await store.getUser(targetUsername);
    if (!target) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (target.role === "owner") {
      res.status(400).json({ error: "cannot_modify_owner" });
      return;
    }

    // Finance permissions (Finanzas): granted by the owner, per account.
    if (body.finance && typeof body.finance === "object") {
      const before = fin.cleanPermissions(target.finance);
      target.finance = fin.cleanPermissions(body.finance);
      await store.saveUser(targetUsername, target);
      await fin.audit(session.username, "permissions_updated", "user", target.username, { finance: [before, target.finance] });
      res.status(200).json({ username: target.username, finance: target.finance });
      return;
    }

    if (typeof body.newPassword === "string") {
      if (body.newPassword.length < 10) {
        res.status(400).json({ error: "weak_password" });
        return;
      }
      target.passwordHash = await auth.hashPassword(body.newPassword);
      target.passwordResetAt = new Date().toISOString();
      await store.saveUser(targetUsername, target);
      res.status(200).json({ username: target.username, passwordReset: true });
      return;
    }

    target.disabled = body.disabled === true;
    target.disabledAt = target.disabled ? new Date().toISOString() : null;
    await store.saveUser(targetUsername, target);
    res.status(200).json({ username: target.username, disabled: target.disabled });
    return;
  }

  res.status(405).json({ error: "method_not_allowed" });
};
