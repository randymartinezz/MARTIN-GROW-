"use strict";

/* ====================================================================
   Builds a new client project record — the exact logic the Clientes
   "+ Nuevo cliente" form has always used (moved here unchanged so the
   CRM's won-deal onboarding creates projects the same way). A 14-day
   roadmap template still starts as a DRAFT that staff approve and
   publish before the client sees it.
   ==================================================================== */

const model = require("./project-model");
const templates = require("./project-templates");
const roadmaps = require("./roadmap-templates");

function sanitize(v, max) {
  if (typeof v !== "string") return "";
  return v.slice(0, max || 200).trim();
}

// body: { businessName?, startDate?, deliveryDate?, schedule?, phase?, template? }
// Returns { project } (not saved) or { error }.
function buildProject(clientId, body, by) {
  const seeded = body.template ? templates.getTemplate(String(body.template)) : null;
  if (body.template && !seeded) {
    return { error: "invalid_template" };
  }
  const base = seeded || {
    businessName: sanitize(body.businessName, 200) || clientId,
    startDate: sanitize(body.startDate, 32),
    deliveryDate: sanitize(body.deliveryDate, 32),
    timezone: model.DEFAULT_TIMEZONE,
    schedule: model.SCHEDULE_TYPES.indexOf(body.schedule) !== -1 ? body.schedule : "calendar",
    status: "in_progress",
    phase: model.PHASE_KEYS.indexOf(body.phase) !== -1 ? body.phase : "discover",
    milestones: [],
    currentActivity: "",
    nextSteps: "",
    pendingApprovals: [],
    dailyUpdates: [],
  };
  if (seeded) {
    // Typed values win over the template's, so a template can be
    // reused for another client with different dates/name.
    if (sanitize(body.businessName, 200)) base.businessName = sanitize(body.businessName, 200);
    if (model.isDate(body.startDate)) base.startDate = body.startDate;
    if (model.isDate(body.deliveryDate)) base.deliveryDate = body.deliveryDate;
    base.template = String(body.template);
    if (!base.businessName) base.businessName = clientId;
    // A 14-day roadmap template: day 14 is delivery, so the delivery
    // date follows the agreed start date unless one was typed. The
    // roadmap itself starts as a draft the admin approves before the
    // client sees it.
    if (model.SCHEDULE_TYPES.indexOf(body.schedule) !== -1) base.schedule = body.schedule;
    const roadmapKey = templates.getTemplateRoadmap(base.template);
    if (roadmapKey) {
      if (!model.isDate(base.startDate)) {
        return { error: "start_date_required" };
      }
      base.deliveryDate = model.dayDate(base, roadmaps.LAUNCH_DAY);
      base.days = [];
      base.roadmapDraft = { source: roadmapKey, days: roadmaps.getRoadmap(roadmapKey), updatedAt: new Date().toISOString(), updatedBy: by };
    }
    const stamp = new Date().toISOString();
    base.dailyUpdates = base.dailyUpdates.map((u) => Object.assign({}, u, { publishedAt: u.status === "published" ? stamp : null, postedBy: by }));
  }
  const project = Object.assign({ clientId }, base, {
    updatedAt: new Date().toISOString(),
    updatedBy: by,
  });
  return { project };
}

module.exports = { buildProject };
