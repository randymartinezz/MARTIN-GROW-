"use strict";

/* ====================================================================
   GET /api/admin/leads — newest-first lead summaries for the table.
   Search/filter/sort happen client-side over this page; LIST_CAP keeps
   a single request bounded for a small-agency lead volume. Full detail
   (all qualification answers) is fetched per-lead via api/admin/lead.js
   only when a row is opened, not here.
   ==================================================================== */

const store = require("../_lib/store");
const auth = require("../_lib/auth");

const LIST_CAP = 300;

module.exports = async (req, res) => {
  if (req.method !== "GET") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  const session = await auth.requireRole(req, res, ["owner", "manager"]);
  if (!session) return;

  if (!store.isConfigured()) {
    res.status(200).json({ leads: [], truncated: false, total: 0 });
    return;
  }

  try {
    const total = await store.countLeads();
    const count = Math.min(total, LIST_CAP);
    const ids = count > 0 ? await store.listLeadIds(0, count - 1) : [];
    const leads = ids.length ? await store.getLeadsByIds(ids) : [];
    const summaries = leads.map((lead) => ({
      id: lead.id,
      name: lead.name,
      company: lead.company,
      industry: lead.industry,
      receivedAt: lead.receivedAt,
      bookingStatus: lead.bookingStatus,
      salesStatus: lead.salesStatus || "nuevo",
    }));
    res.status(200).json({ leads: summaries, truncated: total > LIST_CAP, total });
  } catch (err) {
    console.error("admin leads list failed", err);
    res.status(503).json({ error: "leads_unavailable" });
  }
};
