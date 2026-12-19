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

module.exports = { audit, listAudit };
