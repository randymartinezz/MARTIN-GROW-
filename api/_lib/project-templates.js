"use strict";

/* ====================================================================
   Client project templates — the initial, factual state of a client
   project, applied once when the project is created (or onto an empty
   existing project). Statuses here mirror the agency's internal
   tracker at the time the template was written; nothing is marked
   "done" unless it was approved and verified. Progress is never stored
   as a typed percentage — the portal derives it from milestones.
   ==================================================================== */

const TEMPLATES = {
  "verano-desert-14d": {
    label: "VERANO DESERT® — Transformación digital 14 días",
    // Client brand mark shown in the portal (white, for the dark UI).
    // Looked up by the project's `template` key, so it isn't stored in
    // the project record itself.
    logo: "/assets/clients/verano-desert/logo-white.png",
    // Planned focus per calendar day (index = day number, 0 = kickoff),
    // from the agency's schedule. Shown to the client only as
    // "Programado" — never as completed work.
    dailyPlan: [
      "Inicio del proyecto: revisión de la propuesta, auditoría inicial y alcance.",
      "Auditoría técnica de solo lectura (código, hosting y pagos) · línea base de rendimiento y SEO · elegibilidad de Google Business Profile.",
      "Análisis de brechas por entregable · arquitectura de las nuevas secciones · brief de la gorra.",
      "Aprobaciones: experiencia móvil, plan técnico, correos de socios y diseño de gorra · solicitud de métricas.",
      "Optimización de las páginas existentes y de la experiencia móvil · estructura de eventos.",
      "Sección de patrocinadores y formulario APLICAR · archivo de marca.",
      "Diseño final de la gorra e imágenes de lanzamiento · correos corporativos de socios.",
      "Día de reserva (festivo).",
      "Tienda y página de producto (pagos en modo prueba) · analítica y formularios.",
      "SEO técnico · estructura de métricas · QA completo.",
      "Revisión del cliente y publicación en producción · migración del correo corporativo.",
      "Verificación posterior al lanzamiento · venta de la gorra en vivo · Google Business Profile y Search Console.",
      "Monitoreo · preparación de los documentos de entrega.",
      "Recorrido de entrega con los socios.",
      "Entrega final y aprobación.",
    ],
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
};

function getTemplateLogo(key) {
  const t = TEMPLATES[key];
  return t && t.logo ? t.logo : null;
}

function getTemplateDailyPlan(key) {
  const t = TEMPLATES[key];
  return t && Array.isArray(t.dailyPlan) ? t.dailyPlan.slice() : [];
}

function listTemplates() {
  return Object.keys(TEMPLATES).map((key) => ({ key, label: TEMPLATES[key].label }));
}

// Deep copy so callers can mutate freely without touching the template.
function getTemplate(key) {
  const t = TEMPLATES[key];
  return t ? JSON.parse(JSON.stringify(t.project)) : null;
}

module.exports = { listTemplates, getTemplate, getTemplateLogo, getTemplateDailyPlan };
