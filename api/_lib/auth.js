"use strict";

/* ====================================================================
   Admin-dashboard auth — cookie session backed by Redis (api/_lib/
   store.js), not a JWT. Logout / disabling a user deletes or orphans
   the session key immediately, which a signed-but-stateless JWT can't
   do without a separate revocation list. Passwords are hashed with
   bcryptjs (pure JS, no native bindings — safe on Vercel's runtime).
   ==================================================================== */

const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const store = require("./store");

const SESSION_COOKIE = "mg_admin_session";
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
const BCRYPT_ROUNDS = 12;

function parseCookies(req) {
  const header = req.headers.cookie;
  const out = {};
  if (!header) return out;
  header.split(";").forEach((part) => {
    const idx = part.indexOf("=");
    if (idx === -1) return;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = decodeURIComponent(v);
  });
  return out;
}

function setSessionCookie(res, token, maxAgeSeconds) {
  const parts = [
    SESSION_COOKIE + "=" + encodeURIComponent(token),
    "Path=/",
    "HttpOnly",
    "Secure",
    "SameSite=Strict",
    "Max-Age=" + maxAgeSeconds,
  ];
  res.setHeader("Set-Cookie", parts.join("; "));
}

function clearSessionCookie(res) {
  res.setHeader("Set-Cookie", SESSION_COOKIE + "=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0");
}

function hashPassword(password) {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

function verifyPassword(password, hash) {
  return bcrypt.compare(password, hash);
}

function genToken() {
  return crypto.randomBytes(32).toString("hex");
}

async function createSessionForUser(res, user) {
  const token = genToken();
  await store.createSession(token, { username: user.username, role: user.role }, SESSION_TTL_SECONDS);
  setSessionCookie(res, token, SESSION_TTL_SECONDS);
  return token;
}

// Resolves the current session, or null if absent/expired/invalid. Does
// not enforce a role itself — requireRole does, so 401 (not logged in)
// and 403 (logged in, wrong role) stay distinguishable to the caller.
async function getSessionUser(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  try {
    return (await store.getSession(token)) || null;
  } catch (err) {
    return null;
  }
}

// Gate for every /api/admin/* endpoint except setup/login. Writes the
// response and returns null when unauthorized — callers must return
// immediately in that case.
async function requireRole(req, res, roles) {
  const session = await getSessionUser(req);
  if (!session) {
    res.status(401).json({ error: "unauthenticated" });
    return null;
  }
  if (roles && roles.indexOf(session.role) === -1) {
    res.status(403).json({ error: "forbidden" });
    return null;
  }
  return session;
}

async function logout(req, res) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (token) {
    try {
      await store.deleteSession(token);
    } catch (err) {
      // Best-effort — the cookie is cleared regardless, so the browser
      // stops sending the token either way.
    }
  }
  clearSessionCookie(res);
}

module.exports = {
  hashPassword,
  verifyPassword,
  createSessionForUser,
  getSessionUser,
  requireRole,
  logout,
};
