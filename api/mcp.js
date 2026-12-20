"use strict";

/* ====================================================================
   /api/mcp — read-only MCP server for ChatGPT (Streamable HTTP, JSON
   responses, no SSE). Every request needs a Bearer token from the OAuth
   flow in /api/oauth/* (see _lib/mcp-auth.js); without one the answer is
   401 with the protected-resource metadata, which is how ChatGPT starts
   the sign-in. Tools: _lib/mcp-tools.js. Each tool call is recorded in
   the integration history (tool name and account, never the answer).
   ==================================================================== */

const store = require("./_lib/store");
const mcp = require("./_lib/mcp-auth");
const tools = require("./_lib/mcp-tools");
const integrations = require("./_lib/integrations");
const { parseBody, origin } = require("./_lib/http");

const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER = { name: "martin-grow-crm", title: "MARTIN GROW® CRM", version: "1.0.0" };
const INSTRUCTIONS =
  "CRM interno de MARTIN GROW® (solo lectura). Importes en USD. 'Contratado' son ventas ganadas y 'cobrado' son pagos recibidos: no se suman ni se confunden. " +
  "Una venta ganada no es un pago confirmado. Si un dato no está registrado (fecha o método de pago, por ejemplo), dilo; no lo inventes.";

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id === undefined ? null : id, error: { code, message } };
}

async function handle(msg, ctx) {
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcError(msg && msg.id, -32600, "Invalid Request");
  const isNotification = msg.id === undefined || msg.id === null;
  const p = msg.params || {};
  switch (msg.method) {
    case "initialize": {
      const v = VERSIONS.indexOf(p.protocolVersion) !== -1 ? p.protocolVersion : VERSIONS[0];
      return { jsonrpc: "2.0", id: msg.id, result: { protocolVersion: v, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER, instructions: INSTRUCTIONS } };
    }
    case "ping":
      return { jsonrpc: "2.0", id: msg.id, result: {} };
    case "tools/list":
      return { jsonrpc: "2.0", id: msg.id, result: { tools: tools.list() } };
    case "tools/call": {
      const name = typeof p.name === "string" ? p.name : "";
      let out;
      try {
        out = await tools.call(name, p.arguments, ctx.user);
      } catch (err) {
        out = { error: "No se pudo leer la información ahora mismo." };
      }
      if (out === null) return rpcError(msg.id, -32602, "Unknown tool: " + name);
      await integrations.audit(ctx.user.username, "chatgpt", "tool_called", { tool: name, ok: !out.error });
      if (out.error) return { jsonrpc: "2.0", id: msg.id, result: { isError: true, content: [{ type: "text", text: out.error }] } };
      return { jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out } };
    }
    default:
      if (isNotification) return null;
      return rpcError(msg.id, -32601, "Method not found");
  }
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!store.isConfigured()) {
    res.status(503).json({ error: "temporarily_unavailable" });
    return;
  }
  const session = await mcp.authenticate(req.headers && req.headers.authorization);
  if (!session && req.headers && req.headers.authorization) await integrations.trace(req, "mcp:" + req.method, 401, "token no aceptado");
  if (!session) {
    res.setHeader("WWW-Authenticate", 'Bearer resource_metadata="' + origin(req) + '/.well-known/oauth-protected-resource", scope="' + mcp.SCOPE + '"');
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  if (req.method === "GET" || req.method === "DELETE") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  const body = parseBody(req);
  const ctx = { user: session.user, grant: session.grant };
  const rpc = Array.isArray(body) ? body.map((m) => m && m.method).join(",") : body && body.method;
  if (rpc === "initialize" || rpc === "tools/list") await integrations.trace(req, "mcp", 200, rpc);
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => handle(m, ctx)))).filter(Boolean);
    if (!out.length) {
      res.status(202).send("");
      return;
    }
    res.status(200).json(out);
    return;
  }
  const out = await handle(body, ctx);
  if (!out) {
    res.status(202).send("");
    return;
  }
  res.status(200).json(out);
};
