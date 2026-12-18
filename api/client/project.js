"use strict";

/* ====================================================================
   GET /api/client/project — the authenticated client's own project.

   No id parameter of any kind: the project is looked up strictly by
   session.clientId, so there is nothing for one client to tamper with
   to see another client's data. The response is also a deliberately
   shaped "public view" (named fields only) rather than the raw stored
   blob, so an internal-only field could be added to the record later
   (e.g. cost/margin notes) without any risk of it leaking here.
   ==================================================================== */

const store = require("../_lib/store");
const auth = require("../_lib/auth");

module.exports = async (req, res) => {
  if (req.method !== "GET") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  const session = await auth.requireClientAuth(req, res);
  if (!session) return;

  if (!store.isConfigured()) {
    res.status(503).json({ error: "store_not_configured" });
    return;
  }

  const project = await store.getProject(session.clientId);
  if (!project) {
    res.status(404).json({ error: "not_found" });
    return;
  }

  const dailyUpdates = Array.isArray(project.dailyUpdates) ? project.dailyUpdates.slice() : [];
  dailyUpdates.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

  res.status(200).json({
    project: {
      clientId: project.clientId,
      businessName: project.businessName,
      startDate: project.startDate,
      deliveryDate: project.deliveryDate,
      phase: project.phase,
      verifiedProgressPercent: project.verifiedProgressPercent,
      milestones: Array.isArray(project.milestones) ? project.milestones : [],
      currentActivity: project.currentActivity || "",
      nextSteps: project.nextSteps || "",
      pendingApprovals: Array.isArray(project.pendingApprovals) ? project.pendingApprovals : [],
      dailyUpdates,
    },
  });
};
