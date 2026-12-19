"use strict";

/* ====================================================================
   GET  /api/admin/lead?id=<id>           — full profile (all answers)
   PATCH /api/admin/lead  { id, salesStatus?, notes? } — pipeline update
   ==================================================================== */

const store = require("../_lib/store");
const auth = require("../_lib/auth");
const crm = require("../_lib/crm");

const SALES_STATUSES = ["nuevo", "agendado", "contactado", "en_negociacion", "ganado", "perdido"];
const ID_PATTERN = /^[a-z0-9-]{1,64}$/i;

function sanitize(v, max) {
  if (typeof v !== "string") return "";
  return v.slice(0, max || 500).trim();
}

module.exports = async (req, res) => {
  const session = await auth.requireRole(req, res, ["owner", "manager"]);
  if (!session) return;

  if (!store.isConfigured()) {
    res.status(503).json({ error: "store_not_configured" });
    return;
  }

  if (req.method === "GET") {
    const id = sanitize((req.query && req.query.id) || "", 64);
    if (!id || !ID_PATTERN.test(id)) {
      res.status(400).json({ error: "invalid_id" });
      return;
    }
    const lead = await store.getLead(id);
    if (!lead) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.status(200).json({ lead: Object.assign({ id }, lead) });
    return;
  }

  if (req.method === "PATCH") {
    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch (e) {
        body = {};
      }
    }
    body = body || {};

    const targetId = sanitize(body.id, 64);
    if (!targetId || !ID_PATTERN.test(targetId)) {
      res.status(400).json({ error: "invalid_id" });
      return;
    }
    const existing = await store.getLead(targetId);
    if (!existing) {
      res.status(404).json({ error: "not_found" });
      return;
    }

    const patch = {};
    if (typeof body.salesStatus === "string") {
      if (SALES_STATUSES.indexOf(body.salesStatus) === -1) {
        res.status(400).json({ error: "invalid_sales_status" });
        return;
      }
      patch.salesStatus = body.salesStatus;
    }
    if (typeof body.notes === "string") {
      patch.notes = sanitize(body.notes, 4000);
    }
    if (!Object.keys(patch).length) {
      res.status(400).json({ error: "nothing_to_update" });
      return;
    }

    patch.updatedAt = new Date().toISOString();
    patch.updatedBy = session.username;
    const merged = Object.assign({}, existing, patch);
    const retentionDays = Number(process.env.LEAD_RETENTION_DAYS) || 400;
    await store.saveLead(targetId, merged, retentionDays);
    // Activity history on the CRM contact, when this lead is linked.
    try {
      const contactId = await crm.contactIdForLead(targetId);
      if (contactId) {
        if (patch.salesStatus && patch.salesStatus !== (existing.salesStatus || "nuevo")) {
          await crm.logActivity(contactId, "sales_status", session.username, { leadId: targetId, from: existing.salesStatus || "nuevo", to: patch.salesStatus });
        }
        if (typeof patch.notes === "string" && patch.notes !== (existing.notes || "")) {
          await crm.logActivity(contactId, "lead_notes_edited", session.username, { leadId: targetId });
        }
      }
    } catch (err) {
      console.error("crm activity failed", err && err.message);
    }
    res.status(200).json({ id: targetId, lead: Object.assign({ id: targetId }, merged) });
    return;
  }

  res.status(405).json({ error: "method_not_allowed" });
};
