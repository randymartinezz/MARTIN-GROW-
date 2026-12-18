"use strict";

const store = require("../_lib/store");
const auth = require("../_lib/auth");

module.exports = async (req, res) => {
  if (req.method !== "GET") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  const session = await auth.requireRole(req, res, ["owner", "manager"]);
  if (!session) return;

  if (!store.isConfigured()) {
    res.status(200).json({ total: 0, scheduled: 0, unscheduled: 0, newLast7Days: 0 });
    return;
  }

  try {
    const total = await store.countLeads();
    const scheduled = await store.countConfirmedLeads();
    const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const newLast7Days = await store.countLeadsSince(weekAgo);
    res.status(200).json({
      total,
      scheduled,
      unscheduled: Math.max(0, total - scheduled),
      newLast7Days,
    });
  } catch (err) {
    console.error("admin metrics failed", err);
    res.status(503).json({ error: "metrics_unavailable" });
  }
};
