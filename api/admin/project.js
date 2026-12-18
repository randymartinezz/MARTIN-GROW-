"use strict";

/* ====================================================================
   GET   /api/admin/project?clientId=<id>   — full project record
   PATCH /api/admin/project { clientId, ...fields } — merge-and-save
   update, same shape as api/admin/lead.js's PATCH.
   ==================================================================== */

const store = require("../_lib/store");
const auth = require("../_lib/auth");

const CLIENT_ID_PATTERN = /^[a-z0-9-]{2,64}$/;
const PHASES = ["discover", "build", "connect", "refine_launch"];
const MILESTONE_STATUSES = ["done", "in_progress", "upcoming"];
const APPROVAL_STATUSES = ["pending", "approved", "rejected"];

function sanitize(v, max) {
  if (typeof v !== "string") return "";
  return v.slice(0, max || 500).trim();
}

function validMilestones(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const m of list) {
    if (!m || typeof m !== "object") return null;
    if (MILESTONE_STATUSES.indexOf(m.status) === -1) return null;
    out.push({
      id: sanitize(m.id, 64) || String(out.length + 1),
      title: sanitize(m.title, 200),
      phase: PHASES.indexOf(m.phase) !== -1 ? m.phase : "discover",
      status: m.status,
      completedAt: typeof m.completedAt === "string" ? sanitize(m.completedAt, 32) : null,
    });
  }
  return out;
}

function validApprovals(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const a of list) {
    if (!a || typeof a !== "object") return null;
    if (APPROVAL_STATUSES.indexOf(a.status) === -1) return null;
    out.push({
      id: sanitize(a.id, 64) || String(out.length + 1),
      title: sanitize(a.title, 200),
      description: sanitize(a.description, 1000),
      requestedAt: sanitize(a.requestedAt, 32) || new Date().toISOString(),
      status: a.status,
    });
  }
  return out;
}

function validDailyUpdates(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const d of list) {
    if (!d || typeof d !== "object") return null;
    const date = sanitize(d.date, 32);
    const summary = sanitize(d.summary, 2000);
    if (!date || !summary) return null;
    out.push({ date, summary, postedBy: sanitize(d.postedBy, 64) });
  }
  return out;
}

module.exports = async (req, res) => {
  const session = await auth.requireRole(req, res, ["owner", "manager"]);
  if (!session) return;

  if (!store.isConfigured()) {
    res.status(503).json({ error: "store_not_configured" });
    return;
  }

  if (req.method === "GET") {
    const clientId = sanitize((req.query && req.query.clientId) || "", 64).toLowerCase();
    if (!clientId || !CLIENT_ID_PATTERN.test(clientId)) {
      res.status(400).json({ error: "invalid_client_id" });
      return;
    }
    const project = await store.getProject(clientId);
    if (!project) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const accounts = await store.listClientAccountsForProject(clientId);
    res.status(200).json({ project, accounts });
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

    const clientId = sanitize(body.clientId, 64).toLowerCase();
    if (!clientId || !CLIENT_ID_PATTERN.test(clientId)) {
      res.status(400).json({ error: "invalid_client_id" });
      return;
    }
    const existing = await store.getProject(clientId);
    if (!existing) {
      res.status(404).json({ error: "not_found" });
      return;
    }

    const patch = {};

    if (typeof body.businessName === "string") patch.businessName = sanitize(body.businessName, 200);
    if (typeof body.startDate === "string") patch.startDate = sanitize(body.startDate, 32);
    if (typeof body.deliveryDate === "string") patch.deliveryDate = sanitize(body.deliveryDate, 32);
    if (typeof body.currentActivity === "string") patch.currentActivity = sanitize(body.currentActivity, 1000);
    if (typeof body.nextSteps === "string") patch.nextSteps = sanitize(body.nextSteps, 1000);

    if (typeof body.phase === "string") {
      if (PHASES.indexOf(body.phase) === -1) {
        res.status(400).json({ error: "invalid_phase" });
        return;
      }
      patch.phase = body.phase;
    }

    if (body.verifiedProgressPercent !== undefined) {
      const n = Number(body.verifiedProgressPercent);
      if (!Number.isFinite(n) || n < 0 || n > 100) {
        res.status(400).json({ error: "invalid_progress" });
        return;
      }
      patch.verifiedProgressPercent = Math.round(n);
    }

    if (body.milestones !== undefined) {
      const milestones = validMilestones(body.milestones);
      if (!milestones) {
        res.status(400).json({ error: "invalid_milestones" });
        return;
      }
      patch.milestones = milestones;
    }

    if (body.pendingApprovals !== undefined) {
      const approvals = validApprovals(body.pendingApprovals);
      if (!approvals) {
        res.status(400).json({ error: "invalid_approvals" });
        return;
      }
      patch.pendingApprovals = approvals;
    }

    if (body.dailyUpdates !== undefined) {
      const updates = validDailyUpdates(body.dailyUpdates);
      if (!updates) {
        res.status(400).json({ error: "invalid_daily_updates" });
        return;
      }
      patch.dailyUpdates = updates;
    } else if (body.addDailyUpdate !== undefined) {
      const entry = body.addDailyUpdate;
      const date = entry && sanitize(entry.date, 32);
      const summary = entry && sanitize(entry.summary, 2000);
      if (!date || !summary) {
        res.status(400).json({ error: "invalid_daily_update" });
        return;
      }
      const list = Array.isArray(existing.dailyUpdates) ? existing.dailyUpdates.slice() : [];
      list.push({ date, summary, postedBy: session.username });
      patch.dailyUpdates = list;
    }

    if (!Object.keys(patch).length) {
      res.status(400).json({ error: "nothing_to_update" });
      return;
    }

    patch.updatedAt = new Date().toISOString();
    patch.updatedBy = session.username;
    const merged = Object.assign({}, existing, patch);
    await store.saveProject(clientId, merged);
    res.status(200).json({ clientId, project: merged });
    return;
  }

  res.status(405).json({ error: "method_not_allowed" });
};
