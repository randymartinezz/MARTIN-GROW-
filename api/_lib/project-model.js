"use strict";

/* ====================================================================
   Client project model — shared by the admin endpoints (write) and the
   client portal endpoint (read). Keeps three measures strictly apart:

     - calendar day:        Day N of the timeline, from the dates alone
     - documented workdays: distinct dates with a PUBLISHED update
     - milestone progress:  milestones marked done (approved + verified)
                            over all milestones

   The progress percentage is always derived from milestones; there is
   no free-typed percentage anywhere, so it can't drift from reality.
   ==================================================================== */

const templates = require("./project-templates");

const DEFAULT_PHASES = [
  { key: "discover", label: "Discover" },
  { key: "build", label: "Build" },
  { key: "connect", label: "Connect" },
  { key: "refine_launch", label: "Refine & Launch" },
];
const PHASE_KEYS = DEFAULT_PHASES.map((p) => p.key);
const MILESTONE_STATUSES = ["upcoming", "in_progress", "awaiting_approval", "done"];
const APPROVAL_STATUSES = ["pending", "approved", "rejected"];
const UPDATE_STATUSES = ["draft", "published"];
const PROJECT_STATUSES = ["in_progress", "paused", "delivered"];
const DAY_STATUSES = ["scheduled", "in_progress", "awaiting_approval", "blocked", "done"];
const ACTIVITY_CATEGORIES = ["web", "email", "gbp", "seo", "sponsors", "brand", "infra", "analytics", "merch", "content", "internal", "delivery"];

function addDaysIso(iso, n) {
  const t = Date.parse(iso + "T00:00:00Z") + n * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}

// A 14-day template project always ends on day 14 (start + 14), whatever
// delivery date was typed, so the board can never lose or gain a day.
function deliveryDateOf(project) {
  const fixed = project.template ? templates.getTemplateFixedDays(project.template) : null;
  if (fixed && model_isDate(project.startDate)) return addDaysIso(project.startDate, fixed);
  return project.deliveryDate;
}

// Stored day records, or the template's plan when the project predates
// day records. Never derived from anything but those two sources. A
// project that has its own roadmap (draft or published) never falls back
// to a template, so an unapproved plan can't leak through it.
function daysOf(project) {
  if (Array.isArray(project.days) && (project.days.length || project.roadmapDraft || project.roadmapPublishedAt)) return project.days;
  return project.template ? templates.getTemplateDays(project.template) : [];
}

// Client-facing day list. A future day is always shown as scheduled,
// whatever was stored, so planned work can never read as done. A
// scheduled day that has started (today or earlier) shows as in progress
// until the agency sets its real status.
function publicDays(project, metrics) {
  const today = metrics.calendarDay;
  const state = metrics.calendarState;
  return daysOf(project)
    .filter((d) => d && Number.isInteger(d.day))
    .map((d) => {
      const isFuture = state === "not_started" || (state === "active" && d.day > today);
      let status = DAY_STATUSES.indexOf(d.status) !== -1 ? d.status : "scheduled";
      if (isFuture) status = "scheduled";
      else if (status === "scheduled") status = "in_progress";
      return {
        day: d.day,
        date: model_isDate(project.startDate) ? addDaysIso(project.startDate, d.day) : null,
        title: d.title || "",
        summary: d.summary || "",
        status,
        // "internal" activities belong to the agency's own layer and never
        // reach the client.
        activities: (Array.isArray(d.activities) ? d.activities : []).filter((a) => a && a.category !== "internal").map((a) => ({
          category: ACTIVITY_CATEGORIES.indexOf(a.category) !== -1 ? a.category : "internal",
          text: a.text || "",
          status: isFuture ? "scheduled" : DAY_STATUSES.indexOf(a.status) !== -1 ? a.status : "scheduled",
        })),
      };
    })
    .sort((x, y) => x.day - y.day);
}

function model_isDate(s) {
  return isDate(s);
}
const DEFAULT_TIMEZONE = "America/Santo_Domingo";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isDate(s) {
  return typeof s === "string" && DATE_RE.test(s);
}

function todayIn(timezone, now) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone || DEFAULT_TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now || new Date());
  } catch (err) {
    return (now || new Date()).toISOString().slice(0, 10);
  }
}

function daysBetween(a, b) {
  if (!isDate(a) || !isDate(b)) return null;
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
}

function phasesOf(project) {
  const list = Array.isArray(project.phases) && project.phases.length ? project.phases : DEFAULT_PHASES;
  return list.map((p) => ({
    key: p.key,
    label: p.label,
    startDay: Number.isFinite(p.startDay) ? p.startDay : null,
    endDay: Number.isFinite(p.endDay) ? p.endDay : null,
  }));
}

// Older records stored updates without id/status; they were all
// visible to the client, so they're treated as published.
function normalizeUpdates(list) {
  if (!Array.isArray(list)) return [];
  return list.map((u, i) => ({
    id: u.id || "u-legacy-" + i,
    date: u.date,
    title: u.title || "",
    summary: u.summary || "",
    status: UPDATE_STATUSES.indexOf(u.status) !== -1 ? u.status : "published",
    publishedAt: u.publishedAt || null,
    publishedBy: u.publishedBy || "",
    postedBy: u.postedBy || "",
  }));
}

function computeMetrics(project, now) {
  const today = todayIn(project.timezone, now);
  const totalDays = daysBetween(project.startDate, deliveryDateOf(project));
  const elapsed = daysBetween(project.startDate, today);

  let calendarDay = null;
  let calendarState = "unknown";
  if (totalDays != null && totalDays > 0 && elapsed != null) {
    if (elapsed < 0) calendarState = "not_started";
    else if (elapsed > totalDays) calendarState = "past_deadline";
    else calendarState = "active";
    calendarDay = Math.max(0, Math.min(elapsed, totalDays));
  }

  const published = normalizeUpdates(project.dailyUpdates).filter((u) => u.status === "published" && isDate(u.date) && u.date <= today);
  const workdayDates = Array.from(new Set(published.map((u) => u.date))).sort();

  const milestones = Array.isArray(project.milestones) ? project.milestones : [];
  const done = milestones.filter((m) => m.status === "done").length;
  const total = milestones.length;

  const documentedDays = workdayDates.map((d) => daysBetween(project.startDate, d)).filter((n) => n != null);
  // A day counts as completed only once the agency marked it "done" and the
  // day has actually arrived; a future day can never show as completed.
  const lastStarted = calendarState === "past_deadline" ? totalDays : calendarState === "active" ? calendarDay : -1;
  const completedDays = daysOf(project)
    .filter((d) => d && d.status === "done" && Number.isInteger(d.day) && d.day <= lastStarted)
    .map((d) => d.day)
    .sort((a, b) => a - b);

  return {
    today,
    totalDays,
    calendarDay,
    calendarState,
    // Timeline board bindings.
    currentDay: calendarState === "active" ? calendarDay : null,
    completedDays,
    documentedDays,
    launchDay: totalDays,
    daysRemaining: totalDays != null && elapsed != null ? Math.max(0, totalDays - Math.max(elapsed, 0)) : null,
    documentedWorkdays: workdayDates.length,
    documentedDates: documentedDays,
    milestonesDone: done,
    milestonesTotal: total,
    milestonesAwaitingApproval: milestones.filter((m) => m.status === "awaiting_approval").length,
    verifiedProgressPercent: total ? Math.round((done / total) * 100) : 0,
  };
}

// Client-facing shape: named fields only, drafts removed, no internal
// author usernames or admin metadata. Anything not listed here never
// reaches /api/client/project.
function publicView(project, now) {
  const metrics = computeMetrics(project, now);
  const updates = normalizeUpdates(project.dailyUpdates)
    .filter((u) => u.status === "published")
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .map((u) => ({ id: u.id, date: u.date, title: u.title, summary: u.summary }));

  return {
    businessName: project.businessName,
    logoUrl: project.template ? templates.getTemplateLogo(project.template) : null,
    projectName: project.projectName || "",
    status: PROJECT_STATUSES.indexOf(project.status) !== -1 ? project.status : "in_progress",
    startDate: project.startDate,
    deliveryDate: deliveryDateOf(project),
    phase: project.phase,
    phases: phasesOf(project),
    milestones: (Array.isArray(project.milestones) ? project.milestones : []).map((m) => ({
      id: m.id,
      title: m.title,
      phase: m.phase,
      status: m.status,
      note: m.note || "",
      completedAt: m.status === "done" ? m.completedAt || null : null,
    })),
    currentActivity: project.currentActivity || "",
    nextSteps: project.nextSteps || "",
    pendingApprovals: (Array.isArray(project.pendingApprovals) ? project.pendingApprovals : []).map((a) => ({
      id: a.id,
      title: a.title,
      description: a.description || "",
      requestedAt: a.requestedAt || null,
      decidedAt: a.status !== "pending" ? a.decidedAt || null : null,
      status: a.status,
    })),
    dailyUpdates: updates,
    days: publicDays(project, metrics),
    // False while the roadmap is still a draft the agency hasn't approved.
    roadmapReady: daysOf(project).some((d) => d && d.title),
    metrics,
  };
}

module.exports = {
  DEFAULT_PHASES,
  PHASE_KEYS,
  MILESTONE_STATUSES,
  APPROVAL_STATUSES,
  UPDATE_STATUSES,
  PROJECT_STATUSES,
  DAY_STATUSES,
  ACTIVITY_CATEGORIES,
  daysOf,
  deliveryDateOf,
  DEFAULT_TIMEZONE,
  isDate,
  todayIn,
  normalizeUpdates,
  computeMetrics,
  publicView,
};
