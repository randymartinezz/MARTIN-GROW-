"use strict";

/* ====================================================================
   14-day roadmap templates — the client-facing plan of a Mvrtin Grow®
   transformation: one short title and one short, general description
   per day, plus up to 3 planned activities. Day 1 is the start date,
   Day 0 the preparation before it, and day 14 is always delivery.

   A roadmap template never reaches a client directly. Loading one puts
   it in the project's roadmap DRAFT; an owner or manager adapts it to
   the client's approved scope and then approves and publishes it. Only
   then does the client see the titles. Status, activities and internal
   notes are separate and are never part of a roadmap template, so a
   template can't mark anything as started or done.
   ==================================================================== */

const LAUNCH_DAY = 14;

const STANDARD_PHASES = [
  { key: "discover", label: "Discover", startDay: 0, endDay: 3 },
  { key: "build", label: "Build", startDay: 4, endDay: 8 },
  { key: "connect", label: "Connect", startDay: 9, endDay: 11 },
  { key: "refine_launch", label: "Refine & Launch", startDay: 12, endDay: 14 },
];

function r(day, title, summary, plan) {
  return { day, title, summary, plan: plan || [] };
}

// Each day carries at most 3 short, client-friendly planned activities.
// They describe the plan, never progress: nothing here is ever shown as
// completed. Verified work reaches the client only through published
// updates and verified milestones.
const ROADMAPS = {
  // Neutral plan for any new client. Assumes no merchandise, ticketing,
  // sponsorships or store: the admin adds those only if they are in the
  // client's approved scope.
  "mg-standard-14d": {
    label: "Mvrtin Grow® · Hoja de ruta estándar (14 días)",
    days: [
      r(0, "Preparación y alcance", "Bienvenida, accesos y confirmación del alcance aprobado.", [
        "Revisión del alcance aprobado.",
        "Organización de accesos y materiales.",
        "Planificación de los 14 días.",
      ]),
      r(1, "Diagnóstico inicial", "Evaluación del negocio, infraestructura y objetivos.", [
        "Conocimiento y evaluación del negocio.",
        "Revisión general de su presencia e infraestructura digital.",
        "Identificación de oportunidades y definición de prioridades.",
      ]),
      r(2, "Infraestructura corporativa", "Dominio, correo y accesos ordenados y seguros.", [
        "Revisión del dominio y del correo corporativo.",
        "Organización segura de accesos.",
        "Base técnica para el nuevo sitio.",
      ]),
      r(3, "Dirección creativa", "Línea visual y tono que guiarán toda la transformación.", [
        "Definición de la línea visual.",
        "Tono, tipografía y color de la marca.",
        "Propuesta de dirección creativa.",
      ]),
      r(4, "Diseño de la experiencia", "Estructura y recorrido pensados primero para móvil.", [
        "Estructura del sitio y recorrido del visitante.",
        "Diseño pensado primero para móvil.",
        "Organización del contenido por secciones.",
      ]),
      r(5, "Transformación web I", "Construcción de las primeras secciones del sitio.", [
        "Construcción de las primeras secciones.",
        "Aplicación de la identidad visual.",
        "Revisión en móvil y escritorio.",
      ]),
      r(6, "Transformación web II", "Continuación del sitio con el contenido aprobado.", [
        "Desarrollo de nuevas secciones.",
        "Incorporación del contenido aprobado.",
        "Ajustes de diseño y lectura.",
      ]),
      r(7, "Transformación web III", "Cierre de las secciones y ajustes de detalle.", [
        "Cierre de las secciones del sitio.",
        "Ajustes de detalle y coherencia.",
        "Revisión general de la navegación.",
      ]),
      r(8, "Oportunidades comerciales", "Canales para captar clientes según el alcance acordado.", [
        "Identificación de canales de captación.",
        "Llamadas a la acción claras en el sitio.",
        "Prioridades comerciales para el lanzamiento.",
      ]),
      r(9, "Integraciones digitales", "Conexión de las herramientas acordadas: formularios, reservas o analítica.", [
        "Conexión de las herramientas acordadas.",
        "Configuración de la medición.",
        "Pruebas de funcionamiento.",
      ]),
      r(10, "Presencia y posicionamiento", "Visibilidad en buscadores y perfiles del negocio.", [
        "Optimización para buscadores.",
        "Perfiles del negocio en línea.",
        "Coherencia de la marca en canales digitales.",
      ]),
      r(11, "Contenido y activos de marca", "Piezas y materiales de marca listos para usar.", [
        "Piezas de contenido de la marca.",
        "Materiales listos para usar.",
        "Organización de los activos entregables.",
      ]),
      r(12, "Optimización general", "Velocidad, calidad y revisión de cada detalle.", [
        "Mejora de velocidad y rendimiento.",
        "Revisión de calidad en todos los dispositivos.",
        "Corrección de detalles finales.",
      ]),
      r(13, "Validación y lanzamiento", "Revisión contigo y publicación.", [
        "Revisión completa contigo.",
        "Ajustes finales acordados.",
        "Publicación.",
      ]),
      r(14, "Entrega de transformación", "Entrega final, recorrido y documentación.", [
        "Entrega final de la transformación.",
        "Recorrido guiado por lo realizado.",
        "Documentación y próximos pasos.",
      ]),
    ],
  },

  // VERANO DESERT® roadmap approved by the agency on Dec 19, 2026.
  "verano-desert-14d": {
    label: "VERANO DESERT® · Hoja de ruta aprobada",
    days: [
      r(0, "Preparación y alcance", "Revisión de la propuesta, auditoría inicial de lo que ya existe y dirección creativa.", [
        "Revisión de la propuesta y del alcance aprobado.",
        "Organización de accesos y materiales.",
        "Planificación de los 14 días.",
      ]),
      r(1, "Diagnóstico inicial", "Evaluación del negocio, infraestructura y objetivos.", [
        "Conocimiento y evaluación del negocio.",
        "Revisión general de su presencia e infraestructura digital.",
        "Identificación de oportunidades y definición de prioridades.",
      ]),
      r(2, "Infraestructura corporativa", "Dominio, correo y accesos de los socios en orden.", [
        "Revisión del dominio y del correo corporativo.",
        "Organización de accesos para los socios.",
        "Base técnica segura para el nuevo sitio.",
      ]),
      r(3, "Dirección creativa", "Línea visual de la nueva experiencia VERANO DESERT®.", [
        "Definición de la línea visual.",
        "Tono, tipografía y color de la experiencia.",
        "Propuesta de dirección creativa.",
      ]),
      r(4, "Diseño de la experiencia", "Recorrido completo pensado primero para móvil.", [
        "Estructura del sitio y recorrido del visitante.",
        "Diseño pensado primero para móvil.",
        "Organización del contenido por capítulos.",
      ]),
      r(5, "Transformación web I", "Primeros capítulos del nuevo sitio.", [
        "Construcción de los primeros capítulos.",
        "Aplicación de la identidad visual.",
        "Revisión en móvil y escritorio.",
      ]),
      r(6, "Transformación web II", "Continuación de los capítulos con el contenido aprobado.", [
        "Desarrollo de nuevos capítulos.",
        "Incorporación del contenido aprobado.",
        "Ajustes de diseño y lectura.",
      ]),
      r(7, "Transformación web III", "Cierre del sitio y ajustes de detalle.", [
        "Cierre de los capítulos del sitio.",
        "Ajustes de detalle y coherencia.",
        "Revisión general de la navegación.",
      ]),
      r(8, "Oportunidades comerciales", "Patrocinios y nuevas vías de ingreso.", [
        "Identificación de patrocinios y alianzas.",
        "Nuevas vías de ingreso para la marca.",
        "Materiales para presentar oportunidades.",
      ]),
      r(9, "Integraciones digitales", "Boletos, formularios y medición conectados.", [
        "Conexión de boletos y formularios.",
        "Configuración de la medición.",
        "Pruebas de funcionamiento.",
      ]),
      r(10, "Presencia y posicionamiento", "Google y buscadores trabajando a favor de la marca.", [
        "Optimización para buscadores.",
        "Perfil de la marca en Google.",
        "Coherencia de la marca en canales digitales.",
      ]),
      r(11, "Merchandising oficial", "Producto oficial de la marca listo para la venta.", [
        "Selección del producto oficial.",
        "Presentación del producto en el sitio.",
        "Preparación para la venta.",
      ]),
      r(12, "Optimización general", "Velocidad, calidad y revisión de cada detalle.", [
        "Mejora de velocidad y rendimiento.",
        "Revisión de calidad en todos los dispositivos.",
        "Corrección de detalles finales.",
      ]),
      r(13, "Validación y lanzamiento", "Revisión con los socios y publicación.", [
        "Revisión completa con los socios.",
        "Ajustes finales acordados.",
        "Publicación del nuevo sitio.",
      ]),
      r(14, "Entrega de transformación", "Entrega final, recorrido y documentación.", [
        "Entrega final de la transformación.",
        "Recorrido guiado por lo realizado.",
        "Documentación y próximos pasos.",
      ]),
    ],
  },
};

function listRoadmaps() {
  return Object.keys(ROADMAPS).map((key) => ({ key, label: ROADMAPS[key].label }));
}

// Deep copy of a roadmap's days, or null for an unknown key.
// Planned activities of one day of a roadmap (empty when unknown).
function roadmapPlan(key, day) {
  const t = ROADMAPS[key];
  const d = t && t.days.find((x) => x.day === day);
  return d ? d.plan.slice() : [];
}

function getRoadmap(key) {
  const t = ROADMAPS[key];
  return t ? JSON.parse(JSON.stringify(t.days)) : null;
}

function standardPhases() {
  return JSON.parse(JSON.stringify(STANDARD_PHASES));
}

module.exports = { LAUNCH_DAY, listRoadmaps, getRoadmap, roadmapPlan, standardPhases, MAX_PLAN_ITEMS: 3 };
