"use strict";

/* ====================================================================
   POST /api/admin/setup — token-gated initial account creation.

   Always requires ADMIN_SETUP_TOKEN (a server-side secret set directly
   in Vercel, never typed into chat — see CONFIGURATION.md) as the
   X-Setup-Token header. The account owner (Owner or a new Manager)
   types their own username/password directly into this endpoint from
   the browser — it never passes through anyone else.

   Two account kinds, different one-time rules:
     - role "owner": allowed only once, ever (store.ownerExists()) —
       there is exactly one Owner.
     - role "manager": allowed repeatedly, once per distinct username
       (store.getUser rejects a duplicate) — this is how a new Manager
       (e.g. a test account) is bootstrapped, since only an existing
       Owner can otherwise create one via api/admin/users.js.
   ==================================================================== */

const crypto = require("crypto");
const store = require("../_lib/store");
const auth = require("../_lib/auth");

const USERNAME_PATTERN = /^[a-z0-9_.-]{3,32}$/;
const ROLES = ["owner", "manager"];

function sanitizeUsername(v) {
  return typeof v === "string" ? v.trim().toLowerCase().slice(0, 32) : "";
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

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch (e) {
      body = {};
    }
  }
  body = body || {};

  const role = ROLES.indexOf(body.role) !== -1 ? body.role : "owner";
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

  if (role === "owner") {
    if (await store.ownerExists()) {
      res.status(409).json({ error: "owner_already_exists" });
      return;
    }
  } else {
    const existing = await store.getUser(username);
    if (existing) {
      res.status(409).json({ error: "user_exists" });
      return;
    }
  }

  const passwordHash = await auth.hashPassword(password);
  const user = {
    username,
    passwordHash,
    role,
    disabled: false,
    createdAt: new Date().toISOString(),
  };
  await store.saveUser(username, user);
  if (role === "owner") await store.markOwnerCreated();
  await auth.createSessionForUser(res, user);

  res.status(200).json({ username: user.username, role: user.role });
};
