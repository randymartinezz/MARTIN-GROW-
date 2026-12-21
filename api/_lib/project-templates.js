"use strict";

/* ====================================================================
   Client project templates — the initial, factual state of a client
   project, applied once when the project is created (or onto an empty
   existing project). Statuses here mirror the agency's internal
   tracker at the time the template was written; nothing is marked
   "done" unless it was approved and verified. Progress is never stored
   as a typed percentage — the portal derives it from milestones.
   ==================================================================== */

const roadmaps = require("./roadmap-templates");

function a(category, text, status) {
  return { category, text, status: status || "scheduled" };
}

// Day records from a roadmap template, with real status/activities laid
// over the days that have them.
function withRoadmap(key, overlay) {
  return (roadmaps.getRoadmap(key) || []).map((rd) => {
    const o = overlay[rd.day] || {};
    return { day: rd.day, title: rd.title, summary: rd.summary, plan: rd.plan || [], status: o.status || "scheduled", activities: o.activities || [] };
  });
}

const TEMPLATES = {
  "verano-desert-14d": {
    label: "VERANO DESERT® — Transformación digital 14 días",
    // Fixed-length plan: delivery is always start (day 0) + 14 days.
    fixedDays: 14,
    // Client brand mark shown in the portal (white, for the dark UI).
    // Looked up by the project's `template` key, so it isn't stored in
    // the project record itself.
    logo: "/assets/clients/verano-desert/logo-white.png",
    // Client-facing day titles come from the approved roadmap
    // (roadmap-templates.js); only the days already worked on carry a
    // real status and activities. Every other day starts as scheduled
    // with no activities, so nothing planned is shown as done.
    days: withRoadmap("verano-desert-14d", {
      0: {
        status: "awaiting_approval",
        activities: [
          a("infra", "Auditoría de la infraestructura existente (sitio, hosting y boletos)", "awaiting_approval"),
          a("brand", "Arquitectura creativa de seis capítulos definida", "done"),
          a("web", "Hero cinemático móvil preparado en vista previa", "awaiting_approval"),
        ],
      },
      1: {
        status: "scheduled",
        activities: [
          a("infra", "Auditoría técnica de código, hosting y pagos (solo lectura)", "in_progress"),
          a("seo", "Línea base de rendimiento y SEO", "in_progress"),
          a("gbp", "Verificar elegibilidad de Google Business Profile", "blocked"),
          a("email", "Revisión de DNS y del correo actual", "blocked"),
        ],
      },
    }),
    project: {
      businessName: "VERANO DESERT®",
      projectName: "Transformación digital — 14 días",
      startDate: "2026-12-18",
      deliveryDate: "2027-01-01",
      timezone: "America/Santo_Domingo",
      status: "in_progress",
      phase: "discover",
      phases: [
        { key: "discover", label: "Discover", startDay: 0, endDay: 3 },
        { key: "build", label: "Build", startDay: 4, endDay: 8 },
        { key: "connect", label: "Connect", startDay: 9, endDay: 11 },
        { key: "refine_launch", label: "Refine & Launch", startDay: 12, endDay: 14 },
      ],
      currentActivity:
        "Hero cinemático móvil listo en vista previa, esperando tu aprobación. En paralelo: revisión técnica de solo lectura del código, hosting y flujo de pagos existente.",
      nextSteps:
        "Con el Hero aprobado, diseño móvil de los seis capítulos y optimización de imágenes sobre la vista previa, sin tocar producción.",
      milestones: [
        { id: "m-audit", title: "Auditoría de infraestructura existente", phase: "discover", status: "awaiting_approval", note: "Auditoría entregada; pendiente de revisión final." },
        { id: "m-architecture", title: "Arquitectura creativa de seis capítulos definida", phase: "discover", status: "done", completedAt: "2026-12-18" },
        { id: "m-hero", title: "Hero cinemático móvil", phase: "discover", status: "awaiting_approval", note: "Vista previa preparada; pendiente de tu aprobación." },
        { id: "m-mobile", title: "Experiencia móvil completa aprobada", phase: "discover", status: "upcoming" },
        { id: "m-chapters", title: "Seis capítulos construidos en vista previa", phase: "build", status: "upcoming" },
        { id: "m-partners", title: "Sección de patrocinadores y formulario APLICAR", phase: "build", status: "upcoming" },
        { id: "m-shop", title: "Tienda y gorra (pagos en modo prueba)", phase: "build", status: "upcoming" },
        { id: "m-connect", title: "Analítica, formularios y SEO técnico conectados", phase: "connect", status: "upcoming" },
        { id: "m-qa", title: "QA completo y revisión del cliente", phase: "connect", status: "upcoming" },
        { id: "m-launch", title: "Lanzamiento a producción", phase: "refine_launch", status: "upcoming" },
        { id: "m-handover", title: "Entrega final y aprobación", phase: "refine_launch", status: "upcoming" },
      ],
      pendingApprovals: [
        {
          id: "a-hero",
          title: "Hero cinemático móvil",
          description: "Revisa la vista previa en tu teléfono y confirma si lo apruebas o qué ajustar.",
          requestedAt: "2026-12-18",
          status: "pending",
        },
      ],
      dailyUpdates: [
        { id: "u-audit", date: "2026-12-18", title: "Infraestructura existente auditada", summary: "Revisamos el sitio actual, su hosting y el flujo de boletos para preservar todo lo que ya funciona.", status: "published" },
        { id: "u-architecture", date: "2026-12-18", title: "Arquitectura creativa de seis capítulos definida", summary: "La nueva experiencia se organiza en seis capítulos narrativos, diseñados primero para móvil.", status: "published" },
        { id: "u-hero-preview", date: "2026-12-18", title: "Hero cinemático móvil preparado en vista previa", summary: "El primer capítulo está listo para revisarse en una vista previa privada. Producción no ha cambiado.", status: "published" },
        { id: "u-hero-pending", date: "2026-12-18", title: "Aprobación del Hero pendiente", summary: "El Hero no se marcará como completado hasta que lo apruebes y quede verificado.", status: "published" },
      ],
    },
  },

  // Standard onboarding for any new MARTIN GROW® client. Seeds only the
  // structure: the 14-day roadmap goes in as a DRAFT the admin adapts
  // and approves before the client sees it. No milestones, approvals or
  // updates are invented.
  "mg-standard-14d": {
    label: "Mvrtin Grow® · Transformación 14 días (estándar)",
    roadmap: "mg-standard-14d",
    fixedDays: 14,
    project: {
      projectName: "Transformación digital — 14 días",
      timezone: "America/Santo_Domingo",
      status: "in_progress",
      phase: "discover",
      phases: roadmaps.standardPhases(),
      currentActivity: "",
      nextSteps: "",
      milestones: [],
      pendingApprovals: [],
      dailyUpdates: [],
    },
  },
};

function getTemplateRoadmap(key) {
  const t = TEMPLATES[key];
  return t && t.roadmap ? t.roadmap : null;
}

function getTemplateFixedDays(key) {
  const t = TEMPLATES[key];
  return t && t.fixedDays ? t.fixedDays : null;
}

function getTemplateLogo(key) {
  const t = TEMPLATES[key];
  return t && t.logo ? t.logo : null;
}

function getTemplateDays(key) {
  const t = TEMPLATES[key];
  return t && Array.isArray(t.days) ? JSON.parse(JSON.stringify(t.days)) : [];
}

function listTemplates() {
  return Object.keys(TEMPLATES).map((key) => ({ key, label: TEMPLATES[key].label }));
}

// Deep copy so callers can mutate freely without touching the template.
function getTemplate(key) {
  const t = TEMPLATES[key];
  if (!t) return null;
  const project = JSON.parse(JSON.stringify(t.project));
  if (Array.isArray(t.days)) project.days = JSON.parse(JSON.stringify(t.days));
  return project;
}

module.exports = { listTemplates, getTemplate, getTemplateLogo, getTemplateDays, getTemplateRoadmap, getTemplateFixedDays };
