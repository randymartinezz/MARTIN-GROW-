"use strict";

/* OAuth discovery for the ChatGPT connection (see _lib/mcp-auth.js).
   Served at /.well-known/oauth-authorization-server and
   /.well-known/oauth-protected-resource through vercel.json rewrites. */

const { origin } = require("../_lib/http");
const mcp = require("../_lib/mcp-auth");

module.exports = (req, res) => {
  res.setHeader("Cache-Control", "public, max-age=300");
  res.setHeader("Access-Control-Allow-Origin", "*");
  const o = origin(req);
  if ((req.query && req.query.type) === "resource") {
    res.status(200).json({
      resource: o + "/api/mcp",
      authorization_servers: [o],
      scopes_supported: [mcp.SCOPE],
      bearer_methods_supported: ["header"],
      resource_name: "MARTIN GROW® CRM (solo lectura)",
    });
    return;
  }
  res.status(200).json({
    issuer: o,
    authorization_endpoint: o + "/api/oauth/authorize",
    token_endpoint: o + "/api/oauth/token",
    registration_endpoint: o + "/api/oauth/register",
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    authorization_response_iss_parameter_supported: true,
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [mcp.SCOPE],
  });
};
