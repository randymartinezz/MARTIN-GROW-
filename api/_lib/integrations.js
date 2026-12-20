"use strict";

/* ====================================================================
   Integraciones: shared audit history for integration activity
   (calendar feed links created or revoked, WhatsApp templates changed,
   Dropbox links set...). Stripe imports are also in the finance audit.

   Keys
     int:audit     list, newest first (capped)
   ==================================================================== */

const store = require("./store");

const AUDIT_CAP = 2000;

async function audit(by, service, action, detail) {
  const entry = { at: new Date().toISOString(), by, service, action, detail: detail || null };
  await store.cmd(["lpush", "int:audit", JSON.stringify(entry)]);
  await store.cmd(["ltrim", "int:audit", "0", String(AUDIT_CAP - 1)]);
}

async function listAudit(limit, service) {
  const raw = (await store.cmd(["lrange", "int:audit", "0", String(Math.min(limit || 100, 500) - 1)])) || [];
  const list = raw.map((r) => JSON.parse(r));
  return service ? list.filter((e) => e.service === service) : list;
}

// Temporary diagnostics for the ChatGPT connection: one line per step of
// the OAuth/MCP flow (step, status, reason, client software). No tokens,
// codes or passwords. At most 40 lines every 10 minutes.
async function trace(req, step, status, reason) {
  try {
    const n = await store.incrementRateLimit("int_trace", 600);
    if (n > 40) return;
    const ua = String((req && req.headers && req.headers["user-agent"]) || "").slice(0, 60);
    await audit("sistema", "chatgpt", "trace", { reason: step + " " + status + (reason ? " " + reason : "") + (ua ? " · " + ua : "") });
  } catch (e) {
    // diagnostics never break the flow
  }
}

module.exports = { audit, listAudit, trace };
