"use strict";

/* ====================================================================
   POST /api/admin/setup — one-time Owner account creation.

   Gated by ADMIN_SETUP_TOKEN (a server-side secret set directly in
   Vercel, never typed into chat — see CONFIGURATION.md) sent as the
   X-Setup-Token header, AND by a permanent "owner already exists" flag
   that disables this endpoint forever after the first successful call.
   The Owner sets their own password directly through this endpoint
   from the browser — it never passes through anyone else.
   ==================================================================== */

const crypto = require("crypto");
const store = require("../_lib/store");
const auth = require("../_lib/auth");

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function sanitizeEmail(v) {
  return typeof v === "string" ? v.trim().toLowerCase().slice(0, 160) : "";
}

function timingSafeTokenMatch(expected, provided) {
  if (typeof provided !== "string" || !expected) return false;
  const expectedBuf = Buffer.from(expected);
  const providedBuf = Buffer.from(provided);
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  if (!store.isConfigured()) {
    res.status(503).json({ error: "store_not_configured" });
    return;
  }

  const setupToken = process.env.ADMIN_SETUP_TOKEN;
  if (!timingSafeTokenMatch(setupToken, req.headers["x-setup-token"])) {
    res.status(403).json({ error: "invalid_setup_token" });
    return;
  }

  if (await store.ownerExists()) {
    res.status(409).json({ error: "owner_already_exists" });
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

  const passwordHash = await auth.hashPassword(password);
  const user = {
    email,
    passwordHash,
    role: "owner",
    disabled: false,
    createdAt: new Date().toISOString(),
  };
  await store.saveUser(email, user);
  await store.markOwnerCreated();
  await auth.createSessionForUser(res, user);

  res.status(200).json({ email: user.email, role: user.role });
};
