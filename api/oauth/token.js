"use strict";

// POST /api/oauth/token — authorization_code (PKCE) and refresh_token.

const store = require("../_lib/store");
const mcp = require("../_lib/mcp-auth");
const integrations = require("../_lib/integrations");
const { parseBody } = require("../_lib/http");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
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
  const body = parseBody(req);
  // Some clients send their client_id with HTTP Basic auth instead of the body.
  const basic = /^Basic\s+(.+)$/i.exec((req.headers && req.headers.authorization) || "");
  if (basic && !body.client_id) {
    const id = Buffer.from(basic[1], "base64").toString("utf8").split(":")[0];
    if (id) body.client_id = decodeURIComponent(id);
  }
  let r;
  if (body.grant_type === "authorization_code") r = await mcp.exchangeCode(body);
  else if (body.grant_type === "refresh_token") r = await mcp.refresh(body);
  else r = { error: "unsupported_grant_type" };
  await integrations.trace(req, "token:" + (body.grant_type || "?"), r.error ? 400 : 200, r.error || "");
  if (r.error) {
    res.status(400).json({ error: r.error });
    return;
  }
  res.status(200).json(r);
};
