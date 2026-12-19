"use strict";

/* ====================================================================
   Client project templates — the initial, factual state of a client
   project, applied once when the project is created (or onto an empty
   existing project). Statuses here mirror the agency's internal
   tracker at the time the template was written; nothing is marked
   "done" unless it was approved and verified. Progress is never stored
   as a typed percentage — the portal derives it from milestones.
   ==================================================================== */

function a(category, text, status) {
  return { category, text, status: status || "scheduled" };
}
function d(day, title, summary, status, activities) {
  return { day, title, summary, status, activities };
}

const TEMPLATES = {
  "verano-desert-14d": {
    label: "VERANO DESERT® — Transformación digital 14 días",
    // Client brand mark shown in the portal (white, for the dark UI).
    // Looked up by the project's `template` key, so it isn't stored in
    // the project record itself.
    logo: "/assets/clients/verano-desert/logo-white.png",
    // Day-by-day plan (index = day number; 0 = preparation on Dec 18,
    // 1-14 = Dec 19 - Jan 1), from the agency's schedule. Copied into a
    // new project as `days`; statuses reflect the tracker when written.
    // Future work is only ever shown to the client as "scheduled".
    days: [
      d(0, "Preparación y alcance", "Revisión de la propuesta, auditoría inicial de lo que ya existe y dirección creativa.", "awaiting_approval", [
        a("infra", "Auditoría de la infraestructura existente (sitio, hosting y boletos)", "awaiting_approval"),
        a("brand", "Arquitectura creativa de seis capítulos definida", "done"),
        a("web", "Hero cinemático móvil preparado en vista previa", "awaiting_approval"),
      ]),
      d(1, "Auditoría técnica y líneas base", "Revisión de solo lectura de todo lo que ya funciona antes de tocar nada.", "scheduled", [
        a("infra", "Auditoría técnica de código, hosting y pagos (solo lectura)", "in_progress"),
        a("seo", "Línea base de rendimiento y SEO", "in_progress"),
        a("gbp", "Verificar elegibilidad de Google Business Profile", "blocked"),
        a("email", "Revisión de DNS y del correo actual", "blocked"),
      ]),
      d(2, "Análisis y arquitectura", "Qué existe, qué falta y cómo se organiza cada entregable.", "scheduled", [
        a("web", "Análisis de brechas por entregable"),
        a("web", "Arquitectura de nuevas secciones: eventos, archivo, patrocinios y tienda"),
        a("merch", "Brief de diseño de la gorra"),
        a("content", "Inventario de fotos y ediciones para el archivo"),
      ]),
      d(3, "Aprobaciones clave", "Día de decisiones para poder construir sin pausas.", "scheduled", [
        a("web", "Aprobación de la experiencia móvil completa"),
        a("internal", "Plan técnico: rama de trabajo, vista previa y respaldo"),
        a("email", "Proveedor y cuentas de correo de los socios"),
        a("merch", "Aprobación del diseño de la gorra"),
        a("sponsors", "Solicitud de métricas a los socios"),
      ]),
      d(4, "Optimización del sitio actual", "Mejoras sobre lo que ya existe, primero en móvil.", "scheduled", [
        a("web", "Navegación, diseño y experiencia móvil"),
        a("infra", "Estructura de próximos eventos y solicitud VIP"),
      ]),
      d(5, "Patrocinios y archivo", "Infraestructura comercial para patrocinadores y memoria de la marca.", "scheduled", [
        a("sponsors", "Sección de patrocinadores y formulario APLICAR"),
        a("brand", "Archivo de ediciones verificadas"),
      ]),
      d(6, "Gorra y correo corporativo", "Producto de marca y cuentas de correo de los socios.", "scheduled", [
        a("merch", "Diseño final de la gorra"),
        a("brand", "Imágenes de lanzamiento"),
        a("email", "Creación de las cuentas de correo de los socios"),
      ]),
      d(7, "Día de reserva", "Festivo: margen para absorber cualquier retraso.", "scheduled", [
        a("internal", "Reserva del calendario"),
      ]),
      d(8, "Tienda y analítica", "Venta de la gorra en modo prueba y medición del sitio.", "scheduled", [
        a("merch", "Página de producto con pagos en modo prueba"),
        a("analytics", "Eventos clave y formularios conectados"),
        a("infra", "Configuración reutilizable de boletos para futuras ediciones"),
      ]),
      d(9, "SEO y control de calidad", "Todo revisado antes de mostrarlo al cliente.", "scheduled", [
        a("seo", "SEO técnico: robots, sitemap y metadatos"),
        a("sponsors", "Estructura de métricas para patrocinadores"),
        a("internal", "QA completo, incluida la venta de boletos en modo prueba"),
      ]),
      d(10, "Revisión y lanzamiento", "Revisión con los socios y publicación.", "scheduled", [
        a("web", "Revisión del cliente y publicación en producción"),
        a("email", "Migración del correo corporativo (DNS/MX)"),
      ]),
      d(11, "Después del lanzamiento", "Verificación en vivo y activación de canales.", "scheduled", [
        a("web", "Verificación del sitio en producción"),
        a("merch", "Venta de la gorra en vivo"),
        a("gbp", "Optimización de Google Business Profile (si es elegible)"),
        a("seo", "Search Console y envío del sitemap"),
      ]),
      d(12, "Monitoreo", "Estabilidad y preparación de la entrega.", "scheduled", [
        a("internal", "Monitoreo del sitio y de los formularios"),
        a("delivery", "Documentos de entrega"),
      ]),
      d(13, "Recorrido de entrega", "Repaso de todo lo construido con los socios.", "scheduled", [
        a("delivery", "Recorrido guiado con los socios"),
      ]),
      d(14, "Entrega final", "Paquete final y aprobación.", "scheduled", [
        a("delivery", "Entrega del paquete final y aprobación"),
      ]),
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

module.exports = { listTemplates, getTemplate, getTemplateLogo, getTemplateDays };
