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
const roadmaps = require("./roadmap-templates");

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

// ---- Schedule -----------------------------------------------------------
// A project counts its days either as calendar days (default) or as
// business days (Mon-Fri, minus the project's own holidays). The start
// date IS Day 1 and the last day (delivery) is counted inclusively, so a
// 14-day plan starting Dec 18 delivers on Dec 31. Day 0 is the
// preparation day just before the start. Every date comes from dayDate().
const SCHEDULE_TYPES = ["calendar", "business"];

function scheduleOf(project) {
  return project && project.schedule === "business" ? "business" : "calendar";
}

function holidaysOf(project) {
  return Array.isArray(project.holidays) ? project.holidays.filter((d) => isDate(d)) : [];
}

function isWorkday(project, iso) {
  const dow = new Date(iso + "T00:00:00Z").getUTCDay();
  return dow !== 0 && dow !== 6 && holidaysOf(project).indexOf(iso) === -1;
}

// First working day of the project: the start date itself, or for a
// business schedule the first workday on or after it.
function firstDayOf(project) {
  let d = project.startDate;
  if (scheduleOf(project) === "business") {
    for (let i = 0; i < 30 && !isWorkday(project, d); i++) d = addDaysIso(d, 1);
  }
  return d;
}

// Date of day n (1 = start date, 0 = preparation day before it).
function dayDate(project, n) {
  if (!isDate(project.startDate) || !Number.isInteger(n) || n < 0) return null;
  if (scheduleOf(project) === "calendar") return addDaysIso(project.startDate, n - 1);
  let d = firstDayOf(project);
  if (n === 0) {
    do d = addDaysIso(d, -1); while (!isWorkday(project, d));
    return d;
  }
  for (let i = 1; i < n; ) {
    d = addDaysIso(d, 1);
    if (isWorkday(project, d)) i++;
  }
  return d;
}

// A 14-day template project always ends on day 14, whatever delivery
// date was typed, so the board can never lose or gain a day.
function fixedDaysOf(project) {
  return project.template ? templates.getTemplateFixedDays(project.template) : null;
}

function deliveryDateOf(project) {
  const fixed = fixedDaysOf(project);
  if (fixed && model_isDate(project.startDate)) return dayDate(project, fixed);
  return project.deliveryDate;
}

function totalDaysOf(project) {
  const fixed = fixedDaysOf(project);
  if (fixed && isDate(project.startDate)) return fixed;
  if (!isDate(project.startDate) || !isDate(project.deliveryDate)) return null;
  if (project.deliveryDate < project.startDate) return null;
  if (scheduleOf(project) === "calendar") return daysBetween(project.startDate, project.deliveryDate) + 1;
  let n = 0;
  for (let d = firstDayOf(project); d <= project.deliveryDate && n < 400; d = addDaysIso(d, 1)) {
    if (isWorkday(project, d)) n++;
  }
  return n;
}

function dayDatesOf(project, total) {
  const out = [];
  if (total == null || total < 0) return out;
  for (let i = 0; i <= total; i++) out.push(dayDate(project, i));
  return out;
}

// Index of the project day a date falls in: the last day whose date is on
// or before it (a weekend in a business schedule belongs to Friday).
function dayIndexOf(dates, iso) {
  let idx = -1;
  for (let i = 0; i < dates.length; i++) if (dates[i] && dates[i] <= iso) idx = i;
  return idx;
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
// Client-facing day list, enforced here rather than in the browser:
//  - past days and today: title, summary, true status and activities;
//    a past day stored as "scheduled" shows "in_progress", never "done";
//  - future days: LOCKED. Only the day number, its date and the approved
//    title are sent; summary, status detail and activities stay on the
//    server until the day arrives in the project's own timezone.
function publicDays(project, metrics) {
  const today = metrics.calendarDay;
  const state = metrics.calendarState;
  const dates = metrics.dayDates || [];
  return daysOf(project)
    .filter((d) => d && Number.isInteger(d.day) && (metrics.totalDays == null || d.day <= metrics.totalDays))
    .map((d) => {
      const isFuture = state === "not_started" || state === "unknown" || (state === "active" && d.day > today);
      const date = dates[d.day] || (model_isDate(project.startDate) ? addDaysIso(project.startDate, d.day - 1) : null);
      if (isFuture) {
        return { day: d.day, date, title: d.title || "", locked: true, status: "scheduled", summary: "", plan: [] };
      }
      let status = DAY_STATUSES.indexOf(d.status) !== -1 ? d.status : "scheduled";
      if (status === "scheduled") status = "in_progress";
      return {
        day: d.day,
        date,
        title: d.title || "",
        locked: false,
        summary: d.summary || "",
        status,
        // Only the approved plan (max 3 items) reaches the client. The
        // day's tracker tasks and internal notes stay on the server.
        plan: planOf(project, d),
      };
    })
    .sort((x, y) => x.day - y.day);
}

// Approved planned activities of a day: the ones published with the
// roadmap, or for a roadmap published before plans existed, the plan of
// the roadmap it came from. Never derived from tracker tasks.
function planOf(project, d) {
  let plan = Array.isArray(d.plan) ? d.plan : null;
  if (!plan) {
    const source = project.roadmapSource && project.roadmapSource !== "manual" ? project.roadmapSource : project.template ? templates.getTemplateRoadmap(project.template) : null;
    plan = source ? roadmaps.roadmapPlan(source, d.day) : [];
  }
  return plan.filter((x) => typeof x === "string" && x).slice(0, roadmaps.MAX_PLAN_ITEMS);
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
  const totalDays = totalDaysOf(project);
  const dayDates = dayDatesOf(project, totalDays);

  let calendarDay = null;
  let calendarState = "unknown";
  if (totalDays != null && totalDays > 0 && dayDates.length) {
    if (today < dayDates[1]) calendarState = "not_started";
    else if (today > dayDates[totalDays]) calendarState = "past_deadline";
    else calendarState = "active";
    calendarDay = calendarState === "not_started" ? 0 : calendarState === "past_deadline" ? totalDays : dayIndexOf(dayDates, today);
  }
  const elapsed = calendarState === "not_started" ? -1 : calendarDay;

  const published = normalizeUpdates(project.dailyUpdates).filter((u) => u.status === "published" && isDate(u.date) && u.date <= today);
  const workdayDates = Array.from(new Set(published.map((u) => u.date))).sort();

  const milestones = Array.isArray(project.milestones) ? project.milestones : [];
  const done = milestones.filter((m) => m.status === "done").length;
  const total = milestones.length;

  const documentedDays = Array.from(new Set(workdayDates.map((d) => dayIndexOf(dayDates, d)).filter((n) => n >= 0))).sort((a, b) => a - b);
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
    schedule: scheduleOf(project),
    dayDates,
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
    // "Actividad actual" on the client is built from today's approved
    // plan; the admin's free-text activity / next-steps notes stay internal.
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
  dayDate,
  SCHEDULE_TYPES,
  DEFAULT_TIMEZONE,
  isDate,
  todayIn,
  normalizeUpdates,
  computeMetrics,
  publicView,
};
