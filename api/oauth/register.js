"use strict";

// POST /api/oauth/register — dynamic client registration (RFC 7591).
// Only ChatGPT / OpenAI redirect URIs are accepted.

const store = require("../_lib/store");
const mcp = require("../_lib/mcp-auth");
const integrations = require("../_lib/integrations");
const { parseBody, clientIp } = require("../_lib/http");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Headers", "content-type");
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  if (!store.isConfigured()) {
    res.status(503).json({ error: "temporarily_unavailable" });
    return;
  }
  try {
    const n = await store.incrementRateLimit("oauth_register:" + clientIp(req), 3600);
    if (n > 20) {
      res.status(429).json({ error: "too_many_requests" });
      return;
    }
  } catch (e) {
    // fail open, like the admin login
  }
  const r = await mcp.registerClient(parseBody(req));
  await integrations.trace(req, "register", r.error ? 400 : 201, r.error || "");
  if (r.error) {
    res.status(400).json({ error: r.error, error_description: "Solo se aceptan direcciones de retorno de ChatGPT." });
    return;
  }
  res.status(201).json(r.client);
};
