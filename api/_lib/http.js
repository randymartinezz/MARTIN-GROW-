"use strict";

// Small request helpers shared by the OAuth and MCP endpoints.

function parseBody(req) {
  let body = req.body;
  if (typeof body === "string") {
    const s = body.trim();
    if (s.startsWith("{")) {
      try {
        return JSON.parse(s) || {};
      } catch (e) {
        return {};
      }
    }
    return Object.fromEntries(new URLSearchParams(s));
  }
  if (Buffer.isBuffer(body)) return parseBody({ body: body.toString("utf8") });
  return body && typeof body === "object" ? body : {};
}

// The public origin of this deployment (www.mvrtin.com in Production).
function origin(req) {
  const host = String((req.headers && (req.headers["x-forwarded-host"] || req.headers.host)) || "www.mvrtin.com").split(",")[0].trim();
  return "https://" + host.replace(/[^A-Za-z0-9.:-]/g, "");
}

function clientIp(req) {
  const fwd = req.headers && req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.length) return fwd.split(",")[0].trim();
  return (req.socket && req.socket.remoteAddress) || "unknown";
}

module.exports = { parseBody, origin, clientIp };
