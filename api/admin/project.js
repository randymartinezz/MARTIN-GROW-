"use strict";

/* ====================================================================
   GET   /api/admin/project?clientId=<id>   — full project record, plus
         derived metrics and exactly what the client portal will show.
   PATCH /api/admin/project { clientId, ...fields } — merge-and-save
         update, same shape as api/admin/lead.js's PATCH. Supported:
           businessName, projectName, startDate, deliveryDate, timezone,
           schedule ("calendar" | "business"), holidays [YYYY-MM-DD],
           status, phase, currentActivity, nextSteps,
           milestones[], pendingApprovals[],
           days[]  — status, client activities and the internal layer
                     (tasks, owner, dependencies, notes, evidence). Day
                     titles/summaries are NOT changed here: they belong
                     to the roadmap and need approval (below).
           roadmapDraft [{ day, title, summary }]  — save the draft
           loadRoadmap "<key>"   — load a roadmap template as the draft
           publishRoadmap true   — approve the draft and publish it to
                                   the client (owner + manager)
           discardRoadmap true   — drop the draft
           addDailyUpdate { date, title, summary, status }
           updateAction { id, action: publish|unpublish|delete }
           applyTemplate "<key>"  (only fills empty lists — never
                                   overwrites existing work)
           account { username, action: disable|enable|reset_password,
                     password }
   DELETE /api/admin/project?clientId=<id> — remove a project that has
         no client accounts (e.g. a leftover test record). Projects with
         accounts are refused, so a live client can't be deleted by
         accident.

   Progress is never accepted as a number: the portal derives it from
   milestones marked "done" (approved + verified). Daily updates are
   drafts until explicitly published; only published ones reach the
   client portal.
   ==================================================================== */

const store = require("../_lib/store");
const auth = require("../_lib/auth");
const model = require("../_lib/project-model");
const templates = require("../_lib/project-templates");
const roadmaps = require("../_lib/roadmap-templates");

const CLIENT_ID_PATTERN = /^[a-z0-9-]{2,64}$/;
const ID_PATTERN = /^[a-z0-9_-]{1,64}$/i;

function sanitize(v, max) {
  if (typeof v !== "string") return "";
  return v.slice(0, max || 500).trim();
}

function genId(prefix) {
  return prefix + "-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function validTimezone(tz) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch (err) {
    return false;
  }
}

function validMilestones(list, previous, today) {
  if (!Array.isArray(list)) return null;
  const prevById = {};
  (previous || []).forEach((m) => {
    if (m && m.id) prevById[m.id] = m;
  });
  const out = [];
  for (const m of list) {
    if (!m || typeof m !== "object") return null;
    if (model.MILESTONE_STATUSES.indexOf(m.status) === -1) return null;
    const title = sanitize(m.title, 200);
    if (!title) return null;
    const id = ID_PATTERN.test(m.id || "") ? m.id : genId("m");
    const prev = prevById[id];
    let completedAt = null;
    if (m.status === "done") {
      // Keep the original completion date; stamp today only on the
      // transition into "done".
      completedAt = prev && prev.status === "done" && prev.completedAt ? prev.completedAt : model.isDate(m.completedAt) ? m.completedAt : today;
    }
    out.push({
      id,
      title,
      phase: model.PHASE_KEYS.indexOf(m.phase) !== -1 ? m.phase : "discover",
      status: m.status,
      note: sanitize(m.note, 300),
      completedAt,
    });
  }
  return out;
}

function validApprovals(list, previous, today) {
  if (!Array.isArray(list)) return null;
  const prevById = {};
  (previous || []).forEach((a) => {
    if (a && a.id) prevById[a.id] = a;
  });
  const out = [];
  for (const a of list) {
    if (!a || typeof a !== "object") return null;
    if (model.APPROVAL_STATUSES.indexOf(a.status) === -1) return null;
    const title = sanitize(a.title, 200);
    if (!title) return null;
    const id = ID_PATTERN.test(a.id || "") ? a.id : genId("a");
    const prev = prevById[id];
    let decidedAt = null;
    if (a.status !== "pending") decidedAt = prev && prev.status === a.status && prev.decidedAt ? prev.decidedAt : today;
    out.push({
      id,
      title,
      description: sanitize(a.description, 1000),
      requestedAt: model.isDate(a.requestedAt) ? a.requestedAt : prev && prev.requestedAt ? prev.requestedAt : today,
      status: a.status,
      decidedAt,
    });
  }
  return out;
}

const INTERNAL_FIELDS = { tasks: 4000, owner: 200, dependencies: 1000, notes: 4000, evidence: 4000 };

function validInternal(v) {
  const out = {};
  if (!v || typeof v !== "object") return out;
  Object.keys(INTERNAL_FIELDS).forEach((k) => {
    const val = sanitize(v[k], INTERNAL_FIELDS[k]);
    if (val) out[k] = val;
  });
  return out;
}

// Status, activities and internal notes per day. Titles and summaries
// are kept from the stored record: they only change through the
// roadmap draft → approve → publish flow.
function validDays(list, previous) {
  if (!Array.isArray(list) || list.length > 40) return null;
  const prevByDay = {};
  (previous || []).forEach((p) => { if (p && Number.isInteger(p.day)) prevByDay[p.day] = p; });
  const out = [];
  const seen = {};
  for (const d of list) {
    if (!d || typeof d !== "object") return null;
    const day = Number(d.day);
    if (!Number.isInteger(day) || day < 0 || day > 60 || seen[day]) return null;
    seen[day] = true;
    if (model.DAY_STATUSES.indexOf(d.status) === -1) return null;
    const acts = Array.isArray(d.activities) ? d.activities : [];
    if (acts.length > 20) return null;
    const activities = [];
    for (const a of acts) {
      if (!a || typeof a !== "object") return null;
      const text = sanitize(a.text, 240);
      if (!text) continue;
      if (model.ACTIVITY_CATEGORIES.indexOf(a.category) === -1) return null;
      if (model.DAY_STATUSES.indexOf(a.status) === -1) return null;
      activities.push({ category: a.category, text, status: a.status });
    }
    const prev = prevByDay[day] || {};
    // Title, summary and plan are the approved client roadmap: they only
    // change through publishRoadmap, so a tracker sync can't overwrite them.
    const rec = { day, title: prev.title || "", summary: prev.summary || "", status: d.status, activities };
    if (Array.isArray(prev.plan)) rec.plan = prev.plan;
    const internal = d.internal !== undefined ? validInternal(d.internal) : prev.internal;
    if (internal && Object.keys(internal).length) rec.internal = internal;
    out.push(rec);
  }
  return out.sort((x, y) => x.day - y.day);
}

function validRoadmap(list) {
  if (!Array.isArray(list) || !list.length || list.length > 40) return null;
  const out = [];
  const seen = {};
  for (const d of list) {
    if (!d || typeof d !== "object") return null;
    const day = Number(d.day);
    if (!Number.isInteger(day) || day < 0 || day > 60 || seen[day]) return null;
    seen[day] = true;
    const plan = (Array.isArray(d.plan) ? d.plan : []).map((x) => sanitize(x, 140)).filter(Boolean);
    if (plan.length > roadmaps.MAX_PLAN_ITEMS) return null;
    out.push({ day, title: sanitize(d.title, 120), summary: sanitize(d.summary, 500), plan });
  }
  return out.sort((x, y) => x.day - y.day);
}

function parseBody(req) {
  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch (e) {
      body = {};
    }
  }
  return body || {};
}

async function accountAction(req, res, session, clientId, account) {
  const username = sanitize(account && account.username, 32).toLowerCase();
  const user = username ? await store.getClientUser(username) : null;
  if (!user || user.clientId !== clientId) {
    res.status(404).json({ error: "account_not_found" });
    return;
  }
  if (account.action === "disable" || account.action === "enable") {
    user.disabled = account.action === "disable";
  } else if (account.action === "reset_password") {
    const password = typeof account.password === "string" ? account.password : "";
    if (password.length < 10) {
      res.status(400).json({ error: "weak_password" });
      return;
    }
    user.passwordHash = await auth.hashPassword(password);
  } else {
    res.status(400).json({ error: "invalid_action" });
    return;
  }
  user.updatedAt = new Date().toISOString();
  await store.saveClientUser(username, user);
  res.status(200).json({ ok: true, username, disabled: Boolean(user.disabled) });
}

async function accountSummaries(clientId) {
  const usernames = await store.listClientAccountsForProject(clientId);
  const users = await Promise.all(usernames.map((u) => store.getClientUser(u)));
  return usernames.map((u, i) => ({
    username: u,
    disabled: Boolean(users[i] && users[i].disabled),
    createdAt: (users[i] && users[i].createdAt) || null,
  }));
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
    const full = Object.assign({}, project, { dailyUpdates: model.normalizeUpdates(project.dailyUpdates), days: model.daysOf(project), deliveryDate: model.deliveryDateOf(project) });
    res.status(200).json({
      project: full,
      metrics: model.computeMetrics(project),
      clientView: model.publicView(project),
      accounts: await accountSummaries(clientId),
      templates: templates.listTemplates(),
      roadmaps: roadmaps.listRoadmaps(),
    });
    return;
  }

  if (req.method === "DELETE") {
    const clientId = sanitize((req.query && req.query.clientId) || "", 64).toLowerCase();
    if (!clientId || !CLIENT_ID_PATTERN.test(clientId)) {
      res.status(400).json({ error: "invalid_client_id" });
      return;
    }
    const accounts = await store.listClientAccountsForProject(clientId);
    if (accounts.length) {
      res.status(409).json({ error: "has_accounts" });
      return;
    }
    await store.deleteProject(clientId);
    res.status(200).json({ ok: true, clientId });
    return;
  }

  if (req.method === "PATCH") {
    const body = parseBody(req);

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

    if (body.account !== undefined) {
      await accountAction(req, res, session, clientId, body.account);
      return;
    }

    const today = model.todayIn(existing.timezone);
    const patch = {};

    if (typeof body.businessName === "string") patch.businessName = sanitize(body.businessName, 200);
    if (typeof body.projectName === "string") patch.projectName = sanitize(body.projectName, 200);
    if (typeof body.currentActivity === "string") patch.currentActivity = sanitize(body.currentActivity, 1000);
    if (typeof body.nextSteps === "string") patch.nextSteps = sanitize(body.nextSteps, 1000);

    for (const field of ["startDate", "deliveryDate"]) {
      if (body[field] !== undefined) {
        if (body[field] !== "" && !model.isDate(body[field])) {
          res.status(400).json({ error: "invalid_" + field });
          return;
        }
        patch[field] = body[field];
      }
    }

    if (body.schedule !== undefined) {
      if (model.SCHEDULE_TYPES.indexOf(body.schedule) === -1) {
        res.status(400).json({ error: "invalid_schedule" });
        return;
      }
      patch.schedule = body.schedule;
    }
    if (body.holidays !== undefined) {
      if (!Array.isArray(body.holidays) || body.holidays.length > 60 || body.holidays.some((d) => !model.isDate(d))) {
        res.status(400).json({ error: "invalid_holidays" });
        return;
      }
      patch.holidays = Array.from(new Set(body.holidays)).sort();
    }

    // 14-day template projects: delivery always follows the start date
    // (day 14 of the project's own calendar or business-day schedule).
    if (existing.template && templates.getTemplateFixedDays(existing.template)) {
      const next = Object.assign({}, existing, patch);
      if (model.isDate(next.startDate)) {
        const due = model.deliveryDateOf(next);
        if (due !== existing.deliveryDate) patch.deliveryDate = due;
      }
    }

    if (body.timezone !== undefined) {
      if (typeof body.timezone !== "string" || !validTimezone(body.timezone)) {
        res.status(400).json({ error: "invalid_timezone" });
        return;
      }
      patch.timezone = body.timezone;
    }

    if (body.status !== undefined) {
      if (model.PROJECT_STATUSES.indexOf(body.status) === -1) {
        res.status(400).json({ error: "invalid_status" });
        return;
      }
      patch.status = body.status;
    }

    if (body.phase !== undefined) {
      if (model.PHASE_KEYS.indexOf(body.phase) === -1) {
        res.status(400).json({ error: "invalid_phase" });
        return;
      }
      patch.phase = body.phase;
    }

    if (body.milestones !== undefined) {
      const milestones = validMilestones(body.milestones, existing.milestones, today);
      if (!milestones) {
        res.status(400).json({ error: "invalid_milestones" });
        return;
      }
      patch.milestones = milestones;
    }

    if (body.days !== undefined) {
      const days = validDays(body.days, model.daysOf(existing));
      if (!days) {
        res.status(400).json({ error: "invalid_days" });
        return;
      }
      patch.days = days;
    }

    if (body.pendingApprovals !== undefined) {
      const approvals = validApprovals(body.pendingApprovals, existing.pendingApprovals, today);
      if (!approvals) {
        res.status(400).json({ error: "invalid_approvals" });
        return;
      }
      patch.pendingApprovals = approvals;
    }

    const updates = model.normalizeUpdates(existing.dailyUpdates);

    if (body.addDailyUpdate !== undefined) {
      const entry = body.addDailyUpdate || {};
      const date = sanitize(entry.date, 32);
      const title = sanitize(entry.title, 160);
      const summary = sanitize(entry.summary, 2000);
      const status = entry.status === "published" ? "published" : "draft";
      if (!model.isDate(date) || !title) {
        res.status(400).json({ error: "invalid_daily_update" });
        return;
      }
      updates.push({
        id: genId("u"),
        date,
        title,
        summary,
        status,
        publishedAt: status === "published" ? new Date().toISOString() : null,
        postedBy: session.username,
      });
      patch.dailyUpdates = updates;
    }

    if (body.updateAction !== undefined) {
      const act = body.updateAction || {};
      const idx = updates.findIndex((u) => u.id === act.id);
      if (idx === -1) {
        res.status(404).json({ error: "update_not_found" });
        return;
      }
      if (act.action === "publish") {
        updates[idx].status = "published";
        updates[idx].publishedAt = new Date().toISOString();
        updates[idx].publishedBy = session.username;
      } else if (act.action === "unpublish") {
        updates[idx].status = "draft";
        updates[idx].publishedAt = null;
      } else if (act.action === "delete") {
        updates.splice(idx, 1);
      } else {
        res.status(400).json({ error: "invalid_action" });
        return;
      }
      patch.dailyUpdates = updates;
    }

    if (body.roadmapDraft !== undefined) {
      const draftDays = validRoadmap(body.roadmapDraft);
      if (!draftDays) {
        res.status(400).json({ error: "invalid_roadmap" });
        return;
      }
      patch.roadmapDraft = {
        source: (existing.roadmapDraft && existing.roadmapDraft.source) || "manual",
        days: draftDays,
        updatedAt: new Date().toISOString(),
        updatedBy: session.username,
      };
    }

    if (body.loadRoadmap !== undefined) {
      const key = String(body.loadRoadmap);
      const draftDays = roadmaps.getRoadmap(key);
      if (!draftDays) {
        res.status(400).json({ error: "invalid_roadmap_template" });
        return;
      }
      patch.roadmapDraft = { source: key, days: draftDays, updatedAt: new Date().toISOString(), updatedBy: session.username };
      if (!Array.isArray(existing.phases) || !existing.phases.length) patch.phases = roadmaps.standardPhases();
    }

    if (body.discardRoadmap === true) {
      patch.roadmapDraft = null;
    }

    if (body.publishRoadmap === true) {
      const draft = patch.roadmapDraft || existing.roadmapDraft;
      if (!draft || !Array.isArray(draft.days) || !draft.days.length) {
        res.status(400).json({ error: "no_roadmap_draft" });
        return;
      }
      if (draft.days.some((d) => !d.title)) {
        res.status(400).json({ error: "roadmap_missing_titles" });
        return;
      }
      // Titles and summaries change; status, activities and internal
      // notes of each day are kept exactly as they were.
      const byDay = {};
      (patch.days || model.daysOf(existing)).forEach((d) => { if (d && Number.isInteger(d.day)) byDay[d.day] = Object.assign({}, d); });
      draft.days.forEach((d) => {
        const rec = byDay[d.day] || { day: d.day, status: "scheduled", activities: [] };
        rec.title = d.title;
        rec.summary = d.summary;
        rec.plan = Array.isArray(d.plan) ? d.plan.slice(0, roadmaps.MAX_PLAN_ITEMS) : [];
        byDay[d.day] = rec;
      });
      patch.days = Object.keys(byDay).map((k) => byDay[k]).sort((x, y) => x.day - y.day);
      patch.roadmapDraft = null;
      patch.roadmapPublishedAt = new Date().toISOString();
      patch.roadmapPublishedBy = session.username;
      patch.roadmapSource = draft.source || "manual";
    }

    if (body.applyTemplate !== undefined) {
      const t = templates.getTemplate(String(body.applyTemplate));
      if (!t) {
        res.status(400).json({ error: "invalid_template" });
        return;
      }
      const isEmpty = (v) => !Array.isArray(v) || !v.length;
      if (isEmpty(existing.milestones)) patch.milestones = t.milestones;
      if (isEmpty(existing.pendingApprovals)) patch.pendingApprovals = t.pendingApprovals;
      if (isEmpty(existing.dailyUpdates)) {
        const stamp = new Date().toISOString();
        patch.dailyUpdates = t.dailyUpdates.map((u) => Object.assign({}, u, { publishedAt: u.status === "published" ? stamp : null, postedBy: session.username }));
      }
      if (isEmpty(existing.phases)) patch.phases = t.phases;
      if (isEmpty(existing.days) && Array.isArray(t.days)) patch.days = t.days;
      const roadmapKey = templates.getTemplateRoadmap(String(body.applyTemplate));
      if (roadmapKey && isEmpty(existing.days) && !existing.roadmapDraft) {
        patch.days = [];
        patch.roadmapDraft = { source: roadmapKey, days: roadmaps.getRoadmap(roadmapKey), updatedAt: new Date().toISOString(), updatedBy: session.username };
      }
      ["projectName", "timezone", "status", "currentActivity", "nextSteps", "startDate", "deliveryDate"].forEach((k) => {
        if (!existing[k]) patch[k] = t[k];
      });
      patch.template = String(body.applyTemplate);
    }

    if (!Object.keys(patch).length) {
      res.status(400).json({ error: "nothing_to_update" });
      return;
    }

    patch.updatedAt = new Date().toISOString();
    patch.updatedBy = session.username;
    const merged = Object.assign({}, existing, patch);
    if (merged.roadmapDraft === null) delete merged.roadmapDraft;
    // Legacy field from before progress was derived — drop it so it
    // can never be read as the real number.
    delete merged.verifiedProgressPercent;
    await store.saveProject(clientId, merged);
    res.status(200).json({
      clientId,
      project: Object.assign({}, merged, { dailyUpdates: model.normalizeUpdates(merged.dailyUpdates), days: model.daysOf(merged) }),
      metrics: model.computeMetrics(merged),
      clientView: model.publicView(merged),
    });
    return;
  }

  res.status(405).json({ error: "method_not_allowed" });
};
