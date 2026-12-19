"use strict";

/* ====================================================================
   14-day roadmap templates — the client-facing plan of a MARTIN GROW®
   transformation: one short title and one short, general description
   per day. Day 0 is preparation (the agreed start date); days 1-14
   follow it and day 14 is always delivery / launch.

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

function r(day, title, summary) {
  return { day, title, summary };
}

const ROADMAPS = {
  // Neutral plan for any new client. Assumes no merchandise, ticketing,
  // sponsorships or store: the admin adds those only if they are in the
  // client's approved scope.
  "mg-standard-14d": {
    label: "MARTIN GROW® · Hoja de ruta estándar (14 días)",
    days: [
      r(0, "Preparación y alcance", "Bienvenida, accesos y confirmación del alcance aprobado."),
      r(1, "Diagnóstico inicial", "Revisión de lo que ya existe para partir de una base clara."),
      r(2, "Infraestructura corporativa", "Dominio, correo y accesos ordenados y seguros."),
      r(3, "Dirección creativa", "Línea visual y tono que guiarán toda la transformación."),
      r(4, "Diseño de la experiencia", "Estructura y recorrido pensados primero para móvil."),
      r(5, "Transformación web I", "Construcción de las primeras secciones del sitio."),
      r(6, "Transformación web II", "Continuación del sitio con el contenido aprobado."),
      r(7, "Transformación web III", "Cierre de las secciones y ajustes de detalle."),
      r(8, "Oportunidades comerciales", "Canales para captar clientes según el alcance acordado."),
      r(9, "Integraciones digitales", "Conexión de las herramientas acordadas: formularios, reservas o analítica."),
      r(10, "Presencia y posicionamiento", "Visibilidad en buscadores y perfiles del negocio."),
      r(11, "Contenido y activos de marca", "Piezas y materiales de marca listos para usar."),
      r(12, "Optimización general", "Velocidad, calidad y revisión de cada detalle."),
      r(13, "Validación y lanzamiento", "Revisión contigo y publicación."),
      r(14, "Entrega de transformación", "Entrega final, recorrido y documentación."),
    ],
  },

  // VERANO DESERT® roadmap approved by the agency on Dec 19, 2026.
  "verano-desert-14d": {
    label: "VERANO DESERT® · Hoja de ruta aprobada",
    days: [
      r(0, "Preparación y alcance", "Revisión de la propuesta, auditoría inicial de lo que ya existe y dirección creativa."),
      r(1, "Diagnóstico inicial", "Revisión de todo lo que ya funciona antes de tocar nada."),
      r(2, "Infraestructura corporativa", "Dominio, correo y accesos de los socios en orden."),
      r(3, "Dirección creativa", "Línea visual de la nueva experiencia VERANO DESERT®."),
      r(4, "Diseño de la experiencia", "Recorrido completo pensado primero para móvil."),
      r(5, "Transformación web I", "Primeros capítulos del nuevo sitio."),
      r(6, "Transformación web II", "Continuación de los capítulos con el contenido aprobado."),
      r(7, "Transformación web III", "Cierre del sitio y ajustes de detalle."),
      r(8, "Oportunidades comerciales", "Patrocinios y nuevas vías de ingreso."),
      r(9, "Integraciones digitales", "Boletos, formularios y medición conectados."),
      r(10, "Presencia y posicionamiento", "Google y buscadores trabajando a favor de la marca."),
      r(11, "Merchandising oficial", "Producto oficial de la marca listo para la venta."),
      r(12, "Optimización general", "Velocidad, calidad y revisión de cada detalle."),
      r(13, "Validación y lanzamiento", "Revisión con los socios y publicación."),
      r(14, "Entrega de transformación", "Entrega final, recorrido y documentación."),
    ],
  },
};

function listRoadmaps() {
  return Object.keys(ROADMAPS).map((key) => ({ key, label: ROADMAPS[key].label }));
}

// Deep copy of a roadmap's days, or null for an unknown key.
function getRoadmap(key) {
  const t = ROADMAPS[key];
  return t ? JSON.parse(JSON.stringify(t.days)) : null;
}

function standardPhases() {
  return JSON.parse(JSON.stringify(STANDARD_PHASES));
}

module.exports = { LAUNCH_DAY, listRoadmaps, getRoadmap, standardPhases };
