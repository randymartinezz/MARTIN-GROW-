"use strict";

/* ====================================================================
   GET/POST/PATCH /api/admin/users — Owner-only account management.
   Owner creates/disables Manager accounts; the Owner account itself
   can't be disabled or demoted through this endpoint.
   ==================================================================== */

const store = require("../_lib/store");
const auth = require("../_lib/auth");

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function sanitizeEmail(v) {
  return typeof v === "string" ? v.trim().toLowerCase().slice(0, 160) : "";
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
      users: users.map((u) => ({ email: u.email, role: u.role, disabled: !!u.disabled, createdAt: u.createdAt })),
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
    const email = sanitizeEmail(body.email);
    const password = typeof body.password === "string" ? body.password : "";
    if (!email || !EMAIL_PATTERN.test(email)) {
      res.status(400).json({ error: "invalid_email" });
      return;
    }
    if (password.length < 10) {
      res.status(400).json({ error: "weak_password" });
      return;
    }
    const existing = await store.getUser(email);
    if (existing) {
      res.status(409).json({ error: "user_exists" });
      return;
    }
    const passwordHash = await auth.hashPassword(password);
    const user = { email, passwordHash, role: "manager", disabled: false, createdAt: new Date().toISOString() };
    await store.saveUser(email, user);
    res.status(200).json({ email: user.email, role: user.role });
    return;
  }

  if (req.method === "PATCH") {
    const targetEmail = sanitizeEmail(body.email);
    if (!targetEmail) {
      res.status(400).json({ error: "invalid_email" });
      return;
    }
    const target = await store.getUser(targetEmail);
    if (!target) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (target.role === "owner") {
      res.status(400).json({ error: "cannot_modify_owner" });
      return;
    }
    target.disabled = body.disabled === true;
    target.disabledAt = target.disabled ? new Date().toISOString() : null;
    await store.saveUser(targetEmail, target);
    res.status(200).json({ email: target.email, disabled: target.disabled });
    return;
  }

  res.status(405).json({ error: "method_not_allowed" });
};
