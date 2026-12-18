"use strict";

const store = require("../_lib/store");
const auth = require("../_lib/auth");

const RATE_LIMIT_MAX = 8;
const RATE_LIMIT_WINDOW_SECONDS = 600;

function clientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.length) return fwd.split(",")[0].trim();
  return (req.socket && req.socket.remoteAddress) || "unknown";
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

  try {
    const count = await store.incrementRateLimit("client_login:" + clientIp(req), RATE_LIMIT_WINDOW_SECONDS);
    if (count > RATE_LIMIT_MAX) {
      res.status(429).json({ error: "rate_limited" });
      return;
    }
  } catch (err) {
    // Fail open on rate-limit infra errors — never lock a client out of
    // their own portal because of a transient store hiccup.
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

  const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";

  if (!username || !password) {
    res.status(400).json({ error: "missing_credentials" });
    return;
  }

  let user;
  try {
    user = await store.getClientUser(username);
  } catch (err) {
    res.status(503).json({ error: "store_error" });
    return;
  }

  if (!user || user.disabled) {
    res.status(401).json({ error: "invalid_credentials" });
    return;
  }

  const ok = await auth.verifyPassword(password, user.passwordHash);
  if (!ok) {
    res.status(401).json({ error: "invalid_credentials" });
    return;
  }

  await auth.createSessionForClient(res, user);
  res.status(200).json({ username: user.username, clientId: user.clientId });
};
