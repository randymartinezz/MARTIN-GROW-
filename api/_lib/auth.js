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
// Staff stay signed in until they sign out: 400 days is the longest a
// browser keeps a cookie, and renewSession restarts it on every panel load.
const SESSION_TTL_SECONDS = 400 * 24 * 60 * 60;
const CLIENT_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
const BCRYPT_ROUNDS = 12;

// Client portal uses its own cookie + Redis prefix (client:session:*,
// see store.js) and its own gate function below — not an extra role
// inside requireRole's admin list. A client session is structurally
// unable to pass requireRole (wrong cookie entirely), and an admin
// session is structurally unable to pass requireClientAuth.
const CLIENT_SESSION_COOKIE = "mg_client_session";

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

function setCookie(res, name, token, maxAgeSeconds) {
  const parts = [
    name + "=" + encodeURIComponent(token),
    "Path=/",
    "HttpOnly",
    "Secure",
    "SameSite=Strict",
    "Max-Age=" + maxAgeSeconds,
  ];
  res.setHeader("Set-Cookie", parts.join("; "));
}

function clearCookie(res, name) {
  res.setHeader("Set-Cookie", name + "=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0");
}

function setSessionCookie(res, token, maxAgeSeconds) {
  setCookie(res, SESSION_COOKIE, token, maxAgeSeconds);
}

function clearSessionCookie(res) {
  clearCookie(res, SESSION_COOKIE);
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

// Restarts the session's expiry, in the store and in the browser. Best
// effort: if it fails, the session just keeps its current expiry. EXPIRE
// does nothing on a deleted key, so it can't bring back a closed session.
async function renewSession(req, res) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return;
  try {
    if (await store.extendSession(token, SESSION_TTL_SECONDS)) setSessionCookie(res, token, SESSION_TTL_SECONDS);
  } catch (err) {
    // Keep the current expiry.
  }
}

// Resolves the current session, or null if absent/expired/invalid.
// Throws if the store can't be read: that is not a signed-out user, and
// requireRole answers 503 for it. Does not enforce a role itself —
// requireRole does, so 401 (not logged in) and 403 (logged in, wrong
// role) stay distinguishable to the caller.
async function getSessionUser(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  return (await store.getSession(token)) || null;
}

// Gate for every /api/admin/* endpoint except setup/login. Writes the
// response and returns null when unauthorized — callers must return
// immediately in that case.
async function requireRole(req, res, roles) {
  let session = null;
  try {
    session = await getSessionUser(req);
  } catch (err) {
    res.status(503).json({ error: "store_error" });
    return null;
  }
  if (!session) {
    res.status(401).json({ error: "unauthenticated" });
    return null;
  }
  // Re-check the account on every request (same as requireClientAuth):
  // disabling a user ends their open sessions immediately, and the role
  // always comes from the account, not from what the session recorded.
  let user = null;
  try {
    user = await store.getUser(session.username);
  } catch (err) {
    res.status(503).json({ error: "store_error" });
    return null;
  }
  if (!user || user.disabled) {
    res.status(401).json({ error: "unauthenticated" });
    return null;
  }
  session.role = user.role;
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

/* ====================================================================
   Client portal auth — separate cookie/session namespace, see note at
   CLIENT_SESSION_COOKIE above. session shape: { username, clientId }.
   ==================================================================== */

async function createSessionForClient(res, clientUser) {
  const token = genToken();
  await store.createClientSession(token, { username: clientUser.username, clientId: clientUser.clientId }, CLIENT_SESSION_TTL_SECONDS);
  setCookie(res, CLIENT_SESSION_COOKIE, token, CLIENT_SESSION_TTL_SECONDS);
  return token;
}

async function getClientSessionUser(req) {
  const token = parseCookies(req)[CLIENT_SESSION_COOKIE];
  if (!token) return null;
  try {
    return (await store.getClientSession(token)) || null;
  } catch (err) {
    return null;
  }
}

async function requireClientAuth(req, res) {
  const session = await getClientSessionUser(req);
  if (!session) {
    res.status(401).json({ error: "unauthenticated" });
    return null;
  }
  // Re-check the account on every request so disabling a partner
  // account in /admin cuts off an already-open session immediately.
  let user = null;
  try {
    user = await store.getClientUser(session.username);
  } catch (err) {
    res.status(503).json({ error: "store_error" });
    return null;
  }
  if (!user || user.disabled || user.clientId !== session.clientId) {
    res.status(401).json({ error: "unauthenticated" });
    return null;
  }
  return session;
}

async function clientLogout(req, res) {
  const token = parseCookies(req)[CLIENT_SESSION_COOKIE];
  if (token) {
    try {
      await store.deleteClientSession(token);
    } catch (err) {
      // Best-effort, same as admin logout above.
    }
  }
  clearCookie(res, CLIENT_SESSION_COOKIE);
}

module.exports = {
  hashPassword,
  verifyPassword,
  createSessionForUser,
  renewSession,
  getSessionUser,
  requireRole,
  logout,
  createSessionForClient,
  getClientSessionUser,
  requireClientAuth,
  clientLogout,
};
