/* ====================================================================
   Agent Office — the "Agentes" page of the CRM.

   A pre-rendered 3D office (admin/office/) with one hotspot per desk, and
   a panel with the selected agent's details and master prompt. Their
   descriptions live here; prompts, notes and the tasks on each desk come
   from /api/admin/agents, which also checks every permission. Nothing on
   this page runs an agent. MGAgents.lead() shows a lead's tasks on its
   record (Astra and Contactos).
   ==================================================================== */
(function () {
  "use strict";

  var API = "/api/admin/agents";
  var PLATFORMS = {
    astra: { name: "ChatGPT Astra", url: "https://chatgpt.com/", label: "Abrir ChatGPT" },
    chatgpt: { name: "ChatGPT", url: "https://chatgpt.com/", label: "Abrir ChatGPT" },
    claude: { name: "Claude Cloud", url: "https://claude.ai/", label: "Abrir Claude" },
    // Inside the CRM: the same tab, and a page some accounts can't open.
    crm: { name: "Finanzas › CFO Intelligence", url: "#/finance/cfo", label: "Abrir CFO Intelligence", inside: true },
  };

  // Geometry of the render, in percentages of the office image. box: hotspot;
  // shape: its outline; tag and plate: where its label goes
  // (below the desk, or over the nameplate on phones); head and arms: x, y, width, height and the point they
  // turn around; eyes: inside the head; near: the part its close-up covers.
  var AGENTS = [
    {
      key: "sales", name: "Sales Agent", role: "Prospecting & Sales Intelligence", platform: "astra",
      purpose: "Encuentra, verifica y califica negocios que pueden ser clientes de Mvrtin Grow®.",
      when: "Cuando necesitas una lista nueva de prospectos por zona, categoría o tipo de negocio.",
      tasks: [
        "Investigar prospectos.",
        "Verificar que el negocio existe y que sus datos de contacto son correctos.",
        "Calificar cada negocio según su potencial.",
        "Preparar la lista en CSV, lista para importar al CRM.",
        "Redactar borradores del primer mensaje de WhatsApp.",
      ],
      flow: [
        "Define la zona, la categoría y cuántos negocios buscas.",
        "Copia el prompt maestro y pégalo en ChatGPT Astra con ese encargo.",
        "El agente investiga, verifica y califica los negocios.",
        "Descarga el CSV e impórtalo en Astra › Importar investigación.",
        "Una persona revisa cada borrador antes de contactar por WhatsApp.",
      ],
      input: ["Ciudad o zona", "Categoría o tipo de negocio", "Cantidad de prospectos", "Criterios para calificar o descartar"],
      output: ["CSV de prospectos listo para el CRM", "Calificación de cada negocio", "Borrador del primer mensaje de WhatsApp"],
      limits: ["No envía mensajes: el primer contacto siempre lo hace una persona.", "La importación al CRM es manual."],
    },
    {
      key: "business", name: "Business Smart Agent", role: "Business Intelligence", platform: "astra",
      purpose: "Analiza a fondo un negocio y prepara un diagnóstico comercial personalizado.",
      when: "Cuando un prospecto ya mostró interés y quieres llegar a la conversación con un diagnóstico.",
      tasks: [
        "Auditar un negocio a la vez.",
        "Detectar oportunidades digitales.",
        "Proponer recomendaciones estratégicas.",
        "Preparar el diagnóstico comercial personalizado.",
      ],
      flow: [
        "Cuando un lead se marca como Interesado, su diagnóstico aparece en Tareas.",
        "El agente audita el negocio y prepara el diagnóstico. Con la tarea nocturna activa, Claude lo hace solo y está listo a las 7:00 a. m.",
        "Si lo necesitas antes, abre la tarea, copia el encargo, pégalo en ChatGPT Astra y guarda el resultado.",
        "El diagnóstico queda en la ficha del lead.",
        "Una persona revisa el diagnóstico antes de compartirlo.",
      ],
      input: ["Nombre y ubicación del negocio", "Web y redes sociales", "Lo que el prospecto ha dicho que necesita"],
      output: ["Auditoría del negocio", "Oportunidades digitales", "Recomendaciones estratégicas", "Diagnóstico comercial para el prospecto"],
      limits: ["Trabaja con un solo negocio por encargo.", "No empieza hasta que el lead se marca como Interesado."],
    },
    {
      key: "content", name: "Content Creator Agent", role: "Content Strategy & Creation", platform: "chatgpt",
      purpose: "Desarrolla ideas, estrategias y textos para la comunicación de Mvrtin Grow®.",
      when: "Cuando planificas contenido o necesitas un caption, un guion o una pieza de marketing.",
      tasks: [
        "Proponer ideas de contenido.",
        "Definir estrategias de comunicación.",
        "Escribir captions y guiones.",
        "Preparar materiales de marketing.",
        "Apoyar la planificación de contenido de la marca.",
      ],
      flow: [
        "Cuando el cliente cierra, su tarea aparece aquí con el diagnóstico incluido.",
        "Define el objetivo, el canal y el formato.",
        "Copia el prompt maestro y pégalo en ChatGPT con ese encargo.",
        "El agente propone ideas y desarrolla la que elijas.",
        "Una persona revisa el tono y los datos.",
        "El contenido aprobado pasa a publicación o a Video Editor Agent.",
      ],
      input: ["Objetivo de la pieza", "Canal y formato", "Público", "Tema, oferta o referencia"],
      output: ["Ideas y estrategia de contenido", "Captions", "Guiones", "Textos de marketing"],
      limits: ["No publica en redes sociales."],
    },
    {
      key: "video", name: "Video Editor Agent", role: "Video Production & Editing", platform: "claude",
      purpose: "Apoya la producción de video: planificación, instrucciones de edición y preparación del material.",
      when: "Cuando tienes un guion o material grabado y necesitas un plan claro para editarlo.",
      tasks: [
        "Planificar la producción.",
        "Escribir instrucciones de edición.",
        "Organizar el flujo de trabajo de cada video.",
        "Preparar el contenido audiovisual para la edición.",
      ],
      flow: [
        "Cuando el cliente cierra, su tarea aparece aquí con el diagnóstico incluido.",
        "Reúne el guion, el material y las referencias.",
        "Copia el prompt maestro y pégalo en Claude Cloud con ese encargo.",
        "El agente prepara el plan y las instrucciones de edición.",
        "Una persona edita el video en su herramienta con esas instrucciones.",
        "El equipo revisa el resultado antes de publicarlo.",
      ],
      input: ["Guion o idea del video", "Lista del material grabado", "Formato, duración y canal", "Referencias de estilo"],
      output: ["Plan de producción", "Instrucciones de edición", "Lista del material y los textos en pantalla"],
      limits: ["No está verificado que pueda renderizar o editar videos directamente.", "La conexión con herramientas de video se confirma caso por caso."],
    },
    {
      key: "cfo", name: "CFO Agent", role: "Corporate CFO & Financial Control", platform: "crm",
      purpose: "Protege la liquidez y la rentabilidad de Mvrtin Grow® con análisis basados en los registros de Finanzas.",
      when: "Antes de aprobar un gasto fijo, una contratación o una distribución, y para la revisión semanal y el cierre del mes.",
      tasks: [
        "Vigilar cobros, gastos, flujo de caja y cuentas por cobrar.",
        "Evaluar la rentabilidad de cada proyecto.",
        "Preparar la revisión semanal y el cierre mensual provisional.",
        "Evaluar gastos nuevos, contrataciones y reinversión.",
        "Señalar los datos que faltan en lugar de estimarlos.",
      ],
      flow: [
        "Registra los pagos y los gastos del mes en Finanzas.",
        "Confirma en CFO Intelligence que los gastos del mes están completos.",
        "Revisa los indicadores, las alertas y los datos que faltan.",
        "Escribe tu consulta: el informe del mes se incluye solo.",
        "Una persona toma la decisión y la ejecuta.",
      ],
      input: ["Pagos y contratos registrados", "Gastos fijos y variables del mes", "Saldo y movimientos del banco", "La decisión que quieres evaluar"],
      output: ["CFO Assessment con recomendación", "Revisión semanal", "Cierre mensual provisional", "Lista de datos que faltan"],
      limits: ["Solo lectura: no hace pagos, transferencias, reembolsos ni cambios en los registros.", "Solo lo ven las cuentas con permiso de Finanzas.", "No sustituye a un contador ni a un asesor fiscal."],
    },
  ];
  var SIZE = [1800, 1116];
  var GLASS = [
    "49.00% 39.28%, 48.78% 14.63%, 71.50% 9.19%, 70.85% 32.94%",
    "82.95% 48.30%, 84.19% 22.42%, 92.20% 30.84%, 90.52% 58.01%",
  ];
  var GEOMETRY = {
    sales: {
      near: [33.62, 32.76, 30, 56],
      box: [42.61, 41.85, 22.67, 34.41], tag: [53.94, 77.05], plate: [55.23, 67.8],
      head: [45.17, 41.76, 6.89, 10.3, 49.24, 88.95], arml: [43.94, 53.32, 5.94, 6.18, 36.51, 25.21], armr: [50.72, 51.52, 3.44, 7.17, 13.7, 24.09], eyes: [[55.4, 66.95, 9.03, 14.93], [83.47, 60.17, 7.19, 15.02]],
      shape: "0% 53%, 6% 9%, 21% 1%, 25% 0%, 29% 0%, 85% 14%, 100% 51%, 100% 60%, 99% 78%, 19% 98%, 15% 99%, 11% 96%, 7% 91%, 4% 86%, 1% 81%, 0% 75%, 0% 58%",
    },
    business: {
      near: [55.86, 20.12, 30, 56],
      box: [65.39, 29.21, 20.72, 30.91], tag: [75.75, 60.93], plate: [77.14, 52.71],
      head: [67.72, 29.12, 6.28, 9.41, 46.65, 89.77], arml: [66.56, 39.7, 5.61, 5.56, 33.58, 26.44], armr: [72.83, 38.17, 2.83, 6.36, 1.4, 25.71], eyes: [[52.14, 65.71, 9.06, 15.06], [81.25, 61.84, 7.45, 15.14]],
      shape: "0% 81%, 0% 71%, 1% 62%, 1% 53%, 5% 10%, 20% 1%, 24% 0%, 29% 0%, 86% 14%, 100% 51%, 100% 58%, 98% 75%, 98% 81%, 17% 100%, 13% 97%, 4% 88%, 0% 83%",
    },
    content: {
      near: [14.81, 18.87, 30, 56],
      box: [24.22, 27.87, 20.56, 28.94], tag: [34.5, 57.61], plate: [35.62, 51.21],
      head: [26.67, 27.87, 6.28, 9.32, 51.82, 89.84], arml: [25.67, 38.35, 5.17, 5.56, 39.18, 26.08], armr: [31.67, 36.83, 3.44, 6.36, 23.06, 25.81], eyes: [[54.12, 64.55, 9.08, 15.08], [82.46, 57.73, 7.38, 15.15]],
      shape: "0% 57%, 8% 11%, 19% 2%, 23% 1%, 28% 0%, 32% 1%, 86% 15%, 100% 54%, 98% 82%, 98% 87%, 26% 100%, 2% 85%, 1% 65%",
    },
    video: {
      near: [38.3, 10.8, 30, 56],
      box: [48.28, 19.89, 18.56, 28.23], tag: [57.56, 48.92], plate: [58.98, 41.65],
      head: [50.39, 19.8, 5.83, 8.78, 49.06, 90.41], arml: [49.39, 29.75, 5.06, 5.02, 35.41, 26.46], armr: [55.11, 28.32, 2.83, 5.73, 12.17, 27.68], eyes: [[53.05, 63.56, 9.03, 15.17], [81.85, 58.78, 7.39, 15.23]],
      shape: "0% 54%, 6% 11%, 19% 2%, 24% 0%, 31% 0%, 89% 15%, 99% 48%, 99% 54%, 100% 83%, 20% 100%, 0% 77%, 0% 66%",
    },
    cfo: {
      near: [10.69, 43.24, 30, 56],
      box: [19.06, 52.33, 24.61, 37.19], tag: [31.36, 90.32], plate: [32.54, 80.29],
      head: [21.94, 52.24, 7.5, 11.02, 52.17, 88.1], arml: [20.83, 64.52, 6.06, 6.9, 39.26, 24.38], armr: [27.94, 62.46, 4.06, 7.97, 23.64, 23.55], eyes: [[43.21, 69.47, 8.97, 14.79], [73.59, 64.26, 8.13, 14.9]],
      shape: "0% 53%, 9% 8%, 19% 2%, 23% 0%, 30% 0%, 85% 14%, 99% 50%, 100% 60%, 100% 76%, 98% 79%, 12% 100%, 7% 92%, 3% 81%, 2% 77%, 1% 63%, 0% 55%",
    },
  };

  var TABS = [["overview", "Overview"], ["queue", "Tareas"], ["flow", "Workflow"], ["prompt", "Prompt"], ["notes", "Notas"]];
  var ERRORS = {
    version_conflict: "Otra persona cambió este agente mientras editabas. Copia tu texto, recarga la página y vuelve a guardar.",
    empty_prompt: "Escribe el prompt antes de guardarlo.",
    no_changes: "El texto es igual a la versión publicada.",
    too_long: "El texto es demasiado largo.",
    forbidden: "Tu cuenta no puede editar los agentes.",
    unauthenticated: "Tu sesión terminó. Copia tu texto y vuelve a entrar.",
    empty_result: "Pega el resultado antes de guardarlo.",
    task_not_found: "Esta tarea ya no está disponible.",
    task_cancelled: "El lead cambió de etapa y esta tarea se canceló.",
    nothing_to_review: "Esta tarea no tiene un resultado por revisar.",
    store_not_configured: "La base de datos no está conectada en este entorno.",
  };

  var root = null;
  var panel = null;
  var data = null;       // { canEdit, byKey, tasks, nightly } from the server
  var failed = null;     // error code of the last load
  var current = null;    // selected agent key
  var tab = "overview";
  var editing = null;    // "prompt", "notes" or "result" while its editor is open
  var editRev = 0;       // revision the open editor started from
  var saving = false;
  var taskId = null;     // task open in the "Tareas" tab
  var opened = null;     // { task, brief } of that task, or { error }
  var opener = null;     // where the focus returns when the panel closes
  var sheet = window.matchMedia("(max-width: 1279px)"); // panel over the page

  function esc(s) {
    return String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }
  // An agent's answer: headings, lists, tables, bold and web links. All of
  // it is escaped first, so the text can't bring its own HTML.
  function inline(s) {
    return esc(s)
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s()]+)\)|(https?:\/\/[^\s()|*]+[^\s()|*.,;:])/g, function (m, label, url, bare) {
        return '<a href="' + (url || bare) + '" target="_blank" rel="noopener noreferrer nofollow">' + (label || bare) + "</a>";
      })
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
  }
  function rich(text) {
    var cells = function (l) { return l.trim().replace(/^\||\|$/g, "").split("|"); };
    var row = function (l, tag) { return "<tr>" + cells(l).map(function (c) { return "<" + tag + ">" + inline(c.trim()) + "</" + tag + ">"; }).join("") + "</tr>"; };
    var lines = String(text).split("\n"), html = "";
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i], m;
      if (/^\s*\|/.test(l) && /^\s*\|[\s:|-]+$/.test(lines[i + 1] || "")) {
        html += '<div class="ag-table"><table><thead>' + row(l, "th") + "</thead><tbody>";
        for (i += 2; i < lines.length && /^\s*\|/.test(lines[i]); i++) html += row(lines[i], "td");
        i--;
        html += "</tbody></table></div>";
      } else if ((m = /^#{1,6}\s+(.+)$/.exec(l))) html += "<h5>" + inline(m[1]) + "</h5>";
      else if ((m = /^\s*[-*•]\s+(.+)$/.exec(l))) html += '<p class="ag-li">' + inline(m[1]) + "</p>";
      else if (l.trim() && !/^\s*-{3,}\s*$/.test(l)) html += "<p>" + inline(l) + "</p>";
    }
    return html;
  }
  function $(sel) { return root.querySelector(sel); }
  function all(sel) { return Array.prototype.slice.call(root.querySelectorAll(sel)); }
  function agent(key) { return AGENTS.filter(function (a) { return a.key === key; })[0]; }
  function remote(key) { return data && data.byKey[key]; }

  function request(url, body) {
    return fetch(url, {
      method: body ? "POST" : "GET",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, data: d }; });
    }, function () { return { ok: false, data: {} }; });
  }
  function message(code) { return ERRORS[code] || "No se pudo completar. Inténtalo de nuevo."; }
  function toast(text, kind) {
    var el = document.createElement("div");
    el.className = "mg-toast mg-toast--" + (kind || "info");
    el.setAttribute("role", kind === "error" ? "alert" : "status");
    el.textContent = text;
    document.getElementById("mg-toasts").appendChild(el);
    requestAnimationFrame(function () { el.classList.add("is-in"); });
    setTimeout(function () { el.classList.remove("is-in"); setTimeout(function () { el.remove(); }, 250); }, kind === "error" ? 6000 : 3200);
  }
  function date(ms) {
    return new Intl.DateTimeFormat("es", { timeZone: "America/Santo_Domingo", day: "numeric", month: "short", year: "numeric" }).format(new Date(ms));
  }
  function icon(d) { return '<svg class="mg-ico" viewBox="0 0 24 24" aria-hidden="true">' + d + "</svg>"; }
  var ICON = {
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2.2"/><path d="M15.5 8.5V6a1.8 1.8 0 0 0-1.8-1.8H6.3A1.8 1.8 0 0 0 4.5 6v7.6a1.8 1.8 0 0 0 1.8 1.8h2.2"/>',
    next: '<path d="M9.5 6l6 6-6 6"/>',
  };

  // Loading and errors are not the same as "no prompt yet".
  function status(key) {
    var r = remote(key);
    if (!r) return { cls: "unknown", text: failed ? "No disponible" : "Cargando…" };
    return r.status === "ready" ? { cls: "ready", text: "Configurado" } : { cls: "pending", text: "Pending configuration" };
  }
  function pill(key) { var s = status(key); return '<span class="admin-pill admin-pill--' + { ready: "active", pending: "pending", unknown: "nuevo" }[s.cls] + '">' + s.text + "</span>"; }

  /* ------------------------------- Tasks -------------------------------- */
  var TASK_STATUS = { pending: ["pending", "Pendiente"], review: ["agendado", "Por revisar"], done: ["active", "Revisado"] };
  var TASK_NAMES = { business: "Diagnóstico", content: "Contenido", video: "Video" };
  function taskPill(t) { return '<span class="admin-pill admin-pill--' + TASK_STATUS[t.status][0] + '">' + TASK_STATUS[t.status][1] + "</span>"; }
  function tasksOf(key) { return data ? data.tasks.filter(function (t) { return t.agent === key; }) : []; }
  function openTasks(key) { return tasksOf(key).filter(function (t) { return t.status !== "done"; }); }
  function countText(n) { return n + (n === 1 ? " tarea" : " tareas"); }
  function why(t) {
    return (t.trigger.type === "won" ? "Cliente cerrado" : "Lead interesado") + " · " + date(t.trigger.at) + " · " + (t.trigger.by === "whatsapp" ? "WhatsApp" : t.trigger.by);
  }

  /* ------------------------------- Page -------------------------------- */
  // Office images are cached for a year (vercel.json): change the number
  // whenever one of them changes.
  var PHONE = "(max-width: 640px)";
  function office(name) { return "/admin/office/" + name + ".webp?v=3"; }
  // Downloads the office ahead of time, so the page opens with it ready.
  function warm() {
    if (root || (navigator.connection && navigator.connection.saveData)) return;
    [window.matchMedia(PHONE).matches ? "office-phone" : "office"].concat(
      AGENTS.reduce(function (list, a) { return list.concat(a.key + "-head", a.key + "-arml", a.key + "-armr"); }, [])
    ).forEach(function (name) { new Image().src = office(name); });
  }
  // A robot's close-up: its surroundings and its moving parts in high
  // resolution, laid over the office while the camera is near (see visit).
  function nearName(key) { return "near-" + key + (window.matchMedia(PHONE).matches ? "" : "-wide"); }
  function warmNear() {
    if (navigator.connection && navigator.connection.saveData) return;
    AGENTS.forEach(function (a) {
      [nearName(a.key), "near-" + a.key + "-head", "near-" + a.key + "-arml", "near-" + a.key + "-armr"].forEach(function (name) { new Image().src = office(name); });
    });
  }
  // The office appears complete: a robot is never seen without its head.
  function reveal() {
    var stage = $(".ag-stage"), img = $(".ag-office__img");
    var parts = all(".ag-office__img, .ag-part img"), left = parts.length;
    var done = function () {
      if (--left > 0) return;
      stage.classList.add("is-ready");
      $(".ag-wait").hidden = true;
      warmNear();
    };
    parts.forEach(function (el) {
      if (el.complete) return done();
      el.addEventListener("load", done, { once: true });
      el.addEventListener("error", done, { once: true });
    });
    // The lit desk repeats the picture on screen, which depends on the width.
    var lit = function () { stage.style.setProperty("--ag-img", 'url("' + img.currentSrc + '")'); };
    if (img.complete) lit();
    img.addEventListener("load", lit);
  }
  function pct(v) { return v + "%"; }
  function place(r) { return "left:" + pct(r[0]) + ";top:" + pct(r[1]) + ";width:" + pct(r[2]) + ";height:" + pct(r[3]); }
  function part(key, name, inner) {
    var r = GEOMETRY[key][name];
    return '<div class="ag-part ag-' + name + '" style="' + place(r) + ";transform-origin:" + pct(r[4]) + " " + pct(r[5]) + '"><img src="' + office(key + "-" + name) + '" alt="" />' + (inner || "") + "</div>";
  }
  function station(a, i) {
    var g = GEOMETRY[a.key];
    var eyes = '<span class="ag-eyes">' + g.eyes.map(function (e) { return '<i style="' + place(e) + '"></i>'; }).join("") + "</span>";
    return '<div class="ag-lit" data-lit="' + a.key + '" style="--ag-mask:url(' + office("mask-" + a.key) + ')"></div>' +
      '<div class="ag-bot" data-bot="' + a.key + '" style="--ag-at:' + -1.7 * i + 's">' +
        part(a.key, "arml") + part(a.key, "armr") + part(a.key, "head", eyes) +
      "</div>";
  }
  // On top of the desks, so no robot covers another one's hotspot.
  function hotspot(a) {
    var g = GEOMETRY[a.key];
    return '<button type="button" class="ag-spot" data-agent="' + a.key + '" aria-haspopup="dialog" style="' + place(g.box) + ";clip-path:polygon(" + g.shape + ')"><span class="ag-sr">' + esc(a.name) + "</span></button>" +
      '<span class="ag-tag" data-tag="' + a.key + '" aria-hidden="true" style="--x:' + pct(g.tag[0]) + ";--y:" + pct(g.tag[1]) + '"><i></i><small></small></span>' +
      '<span class="ag-count" data-count="' + a.key + '" aria-hidden="true" style="left:' + pct(g.plate[0] + 8.2) + ";top:" + pct(g.plate[1] - 5.4) + '" hidden></span>';
  }
  function render() {
    root.innerHTML =
      '<div class="ag-layout"><div class="ag-main">' +
        '<div class="mg-page-head"><div><h1 class="mg-greeting">Agent Office</h1><p class="mg-page-sub ag-sub">Centro operativo de los agentes internos de Mvrtin Grow®.</p></div></div>' +
        '<section class="ag-office" aria-label="Oficina virtual"><div class="ag-stage">' +
          GLASS.map(function (p) { return '<div class="ag-glass" style="clip-path:polygon(' + p + ')"></div>'; }).join("") +
          '<p class="ag-wait" role="status">Preparando la oficina…</p>' +
          // Phones get their own render, with larger names on the desks.
          '<picture><source media="' + PHONE + '" srcset="' + office("office-phone") + '" />' +
          '<img class="ag-office__img" fetchpriority="high" src="' + office("office") + '" srcset="' + office("office-1000") + " 1000w, " + office("office") + " " + SIZE[0] + 'w" sizes="(max-width: 900px) 100vw, 75vw" width="' + SIZE[0] + '" height="' + SIZE[1] + '" alt="Oficina en 3D de piedra clara y cristal con cinco robots trabajando, cada uno en su escritorio frente a su iMac." /></picture>' +
          AGENTS.map(station).join("") + AGENTS.map(hotspot).join("") +
        "</div></section>" +
        '<p class="admin-error-text ag-load-error" role="alert" hidden></p>' +
        '<dl class="ag-stats"><div class="admin-card"><dt>Tareas pendientes</dt><dd id="ag-n-tasks">—</dd></div><div class="admin-card"><dt>Por revisar</dt><dd id="ag-n-review">—</dd></div><div class="admin-card"><dt>Agentes configurados</dt><dd id="ag-n-ready">—</dd></div></dl>' +
        '<section class="admin-card ag-system"><h2 class="mg-block-title">Sistema de Agentes</h2><div class="ag-cards">' +
          AGENTS.map(function (a) {
            return '<button type="button" class="ag-card" data-agent="' + a.key + '" aria-haspopup="dialog"><img src="' + office("avatar-" + a.key) + '" width="160" height="160" alt="" loading="lazy" />' +
              '<span class="ag-card__text"><b>' + esc(a.name) + "</b><small>" + esc(a.role) + '</small><span data-pill="' + a.key + '"></span></span>' + icon(ICON.next) + "</button>";
          }).join("") +
        "</div></section>" +
      '</div><div class="ag-scrim" hidden></div><aside class="admin-card ag-panel" role="dialog" aria-labelledby="ag-title" hidden></aside></div>';
    panel = $(".ag-panel");
    all("[data-agent]").forEach(function (b) {
      var key = b.getAttribute("data-agent");
      var open = function () { if (select(key)) opener = b; };
      b.addEventListener("click", b.classList.contains("ag-spot") ? function () { visit(key, open); } : open);
      ["pointerenter", "focus"].forEach(function (t) { b.addEventListener(t, function () { light(key); }); });
      ["pointerleave", "blur"].forEach(function (t) { b.addEventListener(t, function () { light(null); }); });
    });
    $(".ag-scrim").addEventListener("click", function () { close(); });
    paint();
  }

  // The desk under the pointer, or the open one, is lit.
  function light(hover) {
    var on = hover || current;
    $(".ag-stage").classList.toggle("has-lit", Boolean(on));
    all("[data-lit]").forEach(function (el) { el.classList.toggle("is-on", el.getAttribute("data-lit") === on); });
    all("[data-bot]").forEach(function (el) { el.classList.toggle("is-on", el.getAttribute("data-bot") === on); });
    all("[data-tag]").forEach(function (el) { el.classList.toggle("is-on", el.getAttribute("data-tag") === on); });
  }
  function paint() {
    AGENTS.forEach(function (a) {
      $('[data-pill="' + a.key + '"]').innerHTML = pill(a.key);
      var t = $('[data-tag="' + a.key + '"]');
      var n = openTasks(a.key).length;
      t.setAttribute("data-status", status(a.key).cls);
      t.querySelector("small").textContent = (n ? countText(n) + " · " : "") + status(a.key).text;
      var badge = $('[data-count="' + a.key + '"]');
      badge.hidden = !n;
      badge.textContent = n;
      $('.ag-spot[data-agent="' + a.key + '"] .ag-sr').textContent = a.name + (n ? ", " + countText(n) : "");
    });
    all("[data-agent]").forEach(function (b) {
      var on = b.getAttribute("data-agent") === current;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-expanded", on ? "true" : "false");
    });
    var ready = AGENTS.filter(function (a) { return status(a.key).cls === "ready"; }).length;
    function total(st) { return data ? data.tasks.filter(function (t) { return t.status === st; }).length : "—"; }
    $("#ag-n-tasks").textContent = total("pending");
    $("#ag-n-review").textContent = total("review");
    $("#ag-n-ready").textContent = data ? ready + " de " + AGENTS.length : "—";
    var err = $(".ag-load-error");
    err.hidden = !failed;
    err.textContent = failed ? "No se pudieron cargar los agentes. " + message(failed) : "";
    light(null);
  }

  /* ------------------------------- Panel ------------------------------- */
  function bullets(items, tag) { return "<" + (tag || "ul") + ">" + items.map(function (t) { return "<li>" + esc(t) + "</li>"; }).join("") + "</" + (tag || "ul") + ">"; }
  function block(title, html, cls) { return '<section class="ag-block ' + (cls || "") + '"><h3>' + title + "</h3>" + html + "</section>"; }

  function promptBlock(a) {
    var r = remote(a.key);
    if (!r) return block("Prompt maestro", '<p class="ag-empty">' + (failed ? esc(message(failed)) : "Cargando…") + "</p>");
    var p = r.prompt;
    var html = p
      ? '<p class="ag-version">v' + p.version + " · Actualizado: " + esc(date(p.at)) + " · " + esc(p.by) + '</p><pre class="ag-prompt" tabindex="0" aria-label="Prompt maestro">' + esc(p.text) + "</pre>"
      : '<p class="ag-pending"><b>Pending configuration</b>' + (data.canEdit ? "Este agente aún no tiene un prompt maestro. Publícalo para poder copiarlo." : "El owner o un manager debe publicar el prompt maestro de este agente.") + "</p>";
    html += '<button type="button" class="admin-btn ag-copy" data-do="copy"' + (p ? "" : " disabled") + ">" + icon(ICON.copy) + "<span>Copiar prompt</span></button>";
    if (data.canEdit && tab === "prompt") {
      if (r.draft) html += '<p class="ag-draft">Hay un borrador sin publicar de ' + esc(r.draft.by) + ", del " + esc(date(r.draft.at)) + ".</p>";
      html += '<div class="admin-btn-row"><button type="button" class="admin-btn admin-btn--ghost" data-do="edit">' + (r.draft ? "Seguir con el borrador" : p ? "Editar prompt" : "Configurar prompt") + "</button>" +
        (r.draft ? '<button type="button" class="admin-btn admin-btn--ghost" data-do="discard">Descartar borrador</button>' : "") +
        (p && p.version > 1 ? '<button type="button" class="admin-btn admin-btn--ghost" data-do="history">Versiones anteriores</button>' : "") + '</div><div class="ag-history"></div>';
    }
    return block("Prompt maestro", html);
  }
  function editor(kind) {
    if (kind === "result") {
      return '<form class="ag-editor admin-field"><label for="ag-text">Resultado del agente</label><textarea id="ag-text" spellcheck="false" maxlength="60000" placeholder="Pega aquí lo que respondió el agente.">\n' + esc(opened.task.result ? opened.task.result.text : "") + "</textarea>" +
        '<p class="admin-hint">Se guarda en la ficha del lead y queda por revisar.</p><div class="admin-btn-row"><button type="submit" class="admin-btn">Guardar resultado</button><button type="button" class="admin-btn admin-btn--ghost" data-do="cancel">Cancelar</button></div><p class="admin-error-text" role="alert" hidden></p></form>';
    }
    var r = remote(current);
    var source = kind === "notes" ? r.notes : r.draft || r.prompt;
    var label = kind === "notes" ? "Notas operativas" : "Prompt maestro";
    return '<form class="ag-editor admin-field"><label for="ag-text">' + label + '</label><textarea id="ag-text" spellcheck="false" maxlength="' + (kind === "notes" ? 8000 : 60000) + '" placeholder="' + (kind === "notes" ? "Acuerdos, ajustes y cosas que el equipo debe saber." : "Pega o escribe aquí el prompt completo.") + '">\n' + esc(source ? source.text : "") + "</textarea>" +
      (kind === "prompt" ? '<p class="admin-hint">Publicar crea la versión ' + ((r.prompt ? r.prompt.version : 0) + 1) + ". El borrador solo lo ven owner y manager.</p>" : "") +
      '<div class="admin-btn-row">' + (kind === "prompt"
        ? '<button type="submit" class="admin-btn">Publicar prompt</button><button type="button" class="admin-btn admin-btn--ghost" data-do="draft">Guardar borrador</button>'
        : '<button type="submit" class="admin-btn">Guardar notas</button>') +
      '<button type="button" class="admin-btn admin-btn--ghost" data-do="cancel">Cancelar</button></div><p class="admin-error-text" role="alert" hidden></p></form>';
  }
  var WAITING = {
    sales: "Este agente empieza el proceso: su lista de prospectos se importa en Astra.",
    business: "Sin tareas. Llega una cuando un lead se marca como Interesado.",
    content: "Sin tareas. Llega una cuando el cliente cierra (Ganado en el Pipeline).",
    video: "Sin tareas. Llega una cuando el cliente cierra (Ganado en el Pipeline).",
    cfo: "Este agente no recibe tareas: se le consulta en Finanzas › CFO Intelligence.",
  };
  function queueBody(a) {
    if (!data) return block("Tareas", '<p class="ag-empty">' + (failed ? esc(message(failed)) : "Cargando…") + "</p>");
    var rows = function (list) {
      return '<div class="ag-tasks">' + list.map(function (t) {
        return '<button type="button" class="ag-task" data-task="' + esc(t.id) + '"><span><b>' + esc(t.title) + "</b><small>" + esc(why(t)) + "</small></span>" + taskPill(t) + "</button>";
      }).join("") + "</div>";
    };
    var open = openTasks(a.key), done = tasksOf(a.key).filter(function (t) { return t.status === "done"; });
    var nightly = a.key === "business" && data.nightly && open.some(function (t) { return t.status === "pending"; })
      ? '<p class="admin-hint ag-nightly">Claude hace los diagnósticos pendientes esta noche. Estarán aquí a las 7:00 a. m.</p>' : "";
    return block("Tareas", open.length ? rows(open) + nightly : '<p class="ag-empty">' + WAITING[a.key] + "</p>") + (done.length ? block("Revisadas", rows(done)) : "");
  }
  function taskBody(a) {
    var back = '<button type="button" class="admin-btn admin-btn--ghost admin-btn--xs ag-back" data-do="back">← Todas las tareas</button>';
    if (!opened) return back + block("Tarea", '<p class="ag-empty">Cargando…</p>');
    if (opened.error) return back + block("Tarea", '<p class="ag-empty">' + esc(message(opened.error)) + "</p>");
    var t = opened.task;
    var r = remote(a.key);
    var ready = r && r.prompt;
    var pf = PLATFORMS[a.platform];
    var lead = t.prospectId ? "#/astra/" + t.prospectId : "#/pipeline/" + t.oppId;
    var html = back + block(esc(t.title), "<p>" + esc(why(t)) + (t.trigger.note ? ". " + esc(t.trigger.note) : "") + "</p>" +
      '<div class="ag-task__meta">' + (TASK_STATUS[t.status] ? taskPill(t) : "") + '<a class="ag-link" href="' + esc(lead) + '">' + (t.prospectId ? "Abrir el lead" : "Abrir la oportunidad") + "</a></div>");
    if (t.status === "cancelled") return html + block("Cancelada", '<p class="ag-empty">' + esc(ERRORS.task_cancelled) + "</p>");
    var result = t.result
      ? block("Resultado", '<p class="ag-version">Guardado: ' + esc(date(t.result.at)) + " · " + esc(t.result.by) + (t.reviewed ? " · Revisado por " + esc(t.reviewed.by) : "") + '</p><div class="ag-result" tabindex="0">' + rich(t.result.text) + "</div>" +
        '<div class="admin-btn-row">' + (t.status === "review" && data.canEdit ? '<button type="button" class="admin-btn" data-do="review">Marcar como revisado</button>' : "") +
        '<button type="button" class="admin-btn admin-btn--ghost" data-do="edit-result">Editar</button><button type="button" class="admin-btn admin-btn--ghost" data-do="copy-result">Copiar</button></div>')
      : "";
    return html + result + block("Encargo",
      (ready ? "<p>Lleva el prompt maestro y los datos de este lead. Pégalo en " + esc(pf.name) + ".</p>" : '<p class="ag-pending"><b>Falta el prompt maestro</b>Por ahora se copian solo los datos del lead.</p>') +
      '<button type="button" class="admin-btn ag-copy' + (t.result ? " admin-btn--ghost" : "") + '" data-do="copy-brief">' + icon(ICON.copy) + "<span>Copiar encargo</span></button>" +
      '<details class="ag-brief"><summary>Ver los datos del lead</summary><pre class="ag-prompt" tabindex="0">' + esc(opened.brief) + "</pre></details>" +
      '<a class="ag-link" href="' + pf.url + '" target="_blank" rel="noopener noreferrer">' + pf.label + " ↗</a>" +
      (t.result ? "" : '<div class="admin-btn-row"><button type="button" class="admin-btn admin-btn--ghost" data-do="edit-result">Pegar el resultado</button></div>'));
  }
  // The list on the desks follows the task that was just read or saved.
  function keep(task) {
    var list = data.tasks.filter(function (t) { return t.id !== task.id; });
    data.tasks = task.status === "cancelled" ? list : list.concat(task).sort(function (x, y) { return x.createdAt < y.createdAt ? -1 : 1; });
  }
  function openTask(id) {
    taskId = id;
    opened = null;
    tab = "queue";
    setHash();
    request(API + "?task=" + encodeURIComponent(id)).then(function (res) {
      if (taskId !== id || editing) return;
      opened = res.ok ? res.data : { error: res.data.error || "network" };
      if (res.ok && data) { keep(res.data.task); paint(); }
      renderPanel();
    });
  }

  function body(a) {
    if (editing) return editor(editing);
    if (tab === "queue") return taskId ? taskBody(a) : queueBody(a);
    if (tab === "flow") return block("Responsabilidades", bullets(a.tasks), "ag-checks") + block("Workflow", bullets(a.flow, "ol"), "ag-steps") + block("Información necesaria", bullets(a.input)) + block("Resultado esperado", bullets(a.output));
    if (tab === "prompt") return promptBlock(a);
    if (tab === "notes") {
      var r = remote(a.key);
      var n = r && r.notes;
      return block("Límites", bullets(a.limits)) + block("Notas operativas",
        (n ? '<p class="ag-notes">' + esc(n.text) + '</p><p class="ag-version">Actualizado: ' + esc(date(n.at)) + " · " + esc(n.by) + "</p>" : '<p class="ag-empty">' + (r ? "Sin notas del equipo." : failed ? esc(message(failed)) : "Cargando…") + "</p>") +
        (r && data.canEdit ? '<div class="admin-btn-row"><button type="button" class="admin-btn admin-btn--ghost" data-do="edit-notes">' + (n ? "Editar notas" : "Agregar notas") + "</button></div>" : ""));
    }
    var pf = PLATFORMS[a.platform];
    return block("Propósito", "<p>" + esc(a.purpose) + "</p>") + block("Cuándo usarlo", "<p>" + esc(a.when) + "</p>") +
      '<div class="ag-pair">' + block("Información necesaria", bullets(a.input)) + block("Resultado esperado", bullets(a.output)) + "</div>" +
      block("Plataforma", pf.inside
        ? "<p>Trabaja dentro del CRM, en " + esc(pf.name) + ', con acceso de solo lectura.</p><a class="ag-link" href="' + pf.url + '">' + pf.label + "</a>"
        : "<p>Se usa en " + esc(pf.name) + ". El CRM prepara el encargo y guarda el resultado, pero no ejecuta al agente.</p><a class=\"ag-link\" href=\"" + pf.url + '" target="_blank" rel="noopener noreferrer">' + pf.label + " ↗</a>") + promptBlock(a);
  }
  function renderPanel() {
    var a = agent(current);
    panel.innerHTML =
      '<header class="ag-panel__head"><img src="' + office("avatar-" + a.key) + '" width="160" height="160" alt="" /><div><h2 id="ag-title" tabindex="-1">' + esc(a.name) + "</h2><p>" + esc(a.role) + "</p><p>Opera en: <b>" + esc(PLATFORMS[a.platform].name) + "</b></p>" + pill(a.key) + "</div>" +
      '<button type="button" class="admin-modal__close" data-do="close" aria-label="Cerrar">' + "✕</button></header>" +
      '<div class="admin-view-toggle ag-tabs" role="tablist" aria-label="Secciones del agente">' + TABS.map(function (t) {
        var on = t[0] === tab;
        return '<button type="button" role="tab" class="' + (on ? "is-active" : "") + '" id="ag-tab-' + t[0] + '" data-tab="' + t[0] + '" aria-controls="ag-body" aria-selected="' + on + '" tabindex="' + (on ? 0 : -1) + '">' + t[1] + (t[0] === "queue" && openTasks(current).length ? " (" + openTasks(current).length + ")" : "") + "</button>";
      }).join("") + '</div><div class="ag-body" id="ag-body" role="tabpanel" aria-labelledby="ag-tab-' + tab + '">' + body(a) + "</div>";
    var active = panel.querySelector('[aria-selected="true"]');
    var strip = active.parentNode;
    strip.scrollLeft = active.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2;
  }

  function dirty() {
    var t = panel && panel.querySelector("#ag-text");
    return Boolean(t) && t.value !== t.defaultValue;
  }
  // True when the editor may be closed.
  function release() {
    if (saving) return false;
    if (dirty() && !window.confirm("Tienes cambios sin guardar. ¿Descartarlos?")) return false;
    editing = null;
    return true;
  }
  function setModal() {
    var over = !panel.hidden && sheet.matches;
    $(".ag-scrim").hidden = !over;
    panel.setAttribute("aria-modal", over ? "true" : "false");
    document.documentElement.classList.toggle("ag-lock", over);
  }
  function setHash() { history.replaceState(null, "", "#/agents" + (current ? "/" + (taskId || current) : "")); }

  function select(key) {
    if (key === current) { setModal(); focusTitle(); return true; }
    if (!release()) return false;
    current = key;
    taskId = null;
    // A desk with work opens on its tasks.
    tab = openTasks(key).length ? "queue" : "overview";
    panel.hidden = false;
    $(".ag-layout").classList.add("is-open");
    renderPanel();
    panel.scrollTop = 0;
    setModal();
    paint();
    setHash();
    focusTitle();
    return true;
  }

  /* Tapping a robot: the camera moves in on it, alone in the light, moves back
     and then its panel opens (then). A tap or a key skips to the panel.
     Every frame is drawn on one canvas over the page. Safari on iPhone does not
     show the robots' pieces when they move inside an office that is moving
     too, so nothing here depends on how the browser stacks its layers. */
  var VISIT_MS = 1500;
  var endVisit = null; // removes the canvas while the camera is moving
  // How near the camera is, from 0 to 1, at a point of the visit.
  function nearness(t) {
    var p = t < 0.36 ? t / 0.36 : t < 0.66 ? 1 : (1 - t) / 0.34;
    return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(2 - 2 * p, 3) / 2;
  }
  function visit(key, then) {
    var stage = $(".ag-stage"), view = window.visualViewport;
    if (endVisit) return;
    if (key === current || editing || !stage.classList.contains("is-ready") ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches || (view && view.scale > ZOOM_ON)) return then();
    var from = stage.getBoundingClientRect(), head = GEOMETRY[key].head;
    var W = window.innerWidth, H = window.innerHeight, dpr = Math.min(window.devicePixelRatio || 1, 3);
    var cam = document.createElement("canvas"), c = cam.getContext("2d");
    if (!c) return then();
    cam.className = "ag-cam";
    cam.setAttribute("aria-hidden", "true");
    cam.width = Math.round(W * dpr);
    cam.height = Math.round(H * dpr);
    cam.style.width = W + "px";
    cam.style.height = H + "px";

    // The head ends up about a third of a phone's width, over the middle.
    var scale = Math.max(1.5, Math.min(W * 0.32, H * 0.24) / (from.width * head[2] / 100));
    var left = W / 2 - from.width * scale * (head[0] + head[2] / 2) / 100;
    var top = H * 0.42 - from.height * scale * (head[1] + head[3]) / 100;

    // The close-up in high resolution. Until a piece arrives, the one on the
    // page is drawn in its place: a robot is never left without it.
    var sharp = {};
    [nearName(key)].concat(["head", "arml", "armr"].map(function (name) { return "near-" + key + "-" + name; })).forEach(function (name) {
      sharp[name] = new Image();
      sharp[name].src = office(name);
    });
    var usable = function (img) { return img && img.complete && img.naturalWidth; };
    var image = $(".ag-office__img");
    var bots = AGENTS.map(function (a) {
      var bot = $('[data-bot="' + a.key + '"]');
      return {
        parts: ["arml", "armr", "head"].map(function (name) {
          var el = bot.querySelector(".ag-" + name);
          return { el: el, img: el.querySelector("img"), hd: a.key === key ? sharp["near-" + key + "-" + name] : null, box: GEOMETRY[a.key][name] };
        }),
        gaze: bot.querySelector(".ag-eyes"),
        eyes: GEOMETRY[a.key].eyes.map(function (box, i) { return { el: bot.querySelectorAll(".ag-eyes i")[i], box: box }; }),
      };
    });
    var badges = all(".ag-count").filter(function (el) { return !el.hidden; }).map(function (el) {
      var r = el.getBoundingClientRect();
      return { x: r.left - from.left + r.width / 2, y: r.top - from.top + r.height / 2, w: r.width, h: r.height, text: el.textContent, font: getComputedStyle(el).fontSize };
    });

    // Applies the movement that el has on the page right now, around (x, y).
    // k: how much larger than on the page it is drawn.
    function follow(el, x, y, k) {
      var t = getComputedStyle(el).transform;
      if (!t || t === "none") return;
      var m = new DOMMatrix(t);
      c.translate(x, y);
      c.transform(m.a, m.b, m.c, m.d, m.e * k, m.f * k);
      c.translate(-x, -y);
    }
    function draw(near) {
      var k = 1 + (scale - 1) * near, w = from.width * k, h = from.height * k;
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.clearRect(0, 0, W, H);
      c.globalAlpha = near;
      c.fillStyle = "#141210";
      c.fillRect(0, 0, W, H);
      c.globalAlpha = 1;
      c.save();
      c.translate(from.left + (left - from.left) * near, from.top + (top - from.top) * near);
      // The shadow under the office and its window panes.
      c.save();
      c.translate(w * 0.54, h * 0.93);
      c.rotate(-8 * Math.PI / 180);
      c.scale(w * 0.42, h * 0.1);
      var shade = c.createRadialGradient(0, 0, 0, 0, 0, 1);
      shade.addColorStop(0, "rgba(0,0,0,0.42)");
      shade.addColorStop(1, "rgba(0,0,0,0)");
      c.fillStyle = shade;
      c.fillRect(-1, -1, 2, 2);
      c.restore();
      c.fillStyle = "rgba(110,106,102,0.18)";
      GLASS.forEach(function (pane) {
        c.beginPath();
        pane.split(", ").forEach(function (p) { p = p.split(" "); c.lineTo(w * parseFloat(p[0]) / 100, h * parseFloat(p[1]) / 100); });
        c.fill();
      });
      c.drawImage(image, 0, 0, w, h);
      var area = GEOMETRY[key].near, close = sharp[nearName(key)];
      if (usable(close)) c.drawImage(close, w * area[0] / 100, h * area[1] / 100, w * area[2] / 100, h * area[3] / 100);
      bots.forEach(function (bot) {
        bot.parts.forEach(function (part) {
          var b = part.box, x = w * b[0] / 100, y = h * b[1] / 100, pw = w * b[2] / 100, ph = h * b[3] / 100;
          c.save();
          follow(part.el, x + pw * b[4] / 100, y + ph * b[5] / 100, k);
          var img = usable(part.hd) ? part.hd : part.img;
          if (usable(img)) c.drawImage(img, x, y, pw, ph);
          if (part.el.classList.contains("ag-head")) {
            follow(bot.gaze, x + pw / 2, y + ph / 2, k);
            bot.eyes.forEach(function (eye) {
              var rx = pw * eye.box[2] / 200, ry = ph * eye.box[3] / 200, cx = x + pw * eye.box[0] / 100 + rx, cy = y + ph * eye.box[1] / 100 + ry;
              c.save();
              follow(eye.el, cx, cy, k);
              c.translate(cx, cy);
              c.scale(rx, ry);
              var light = c.createRadialGradient(0, -0.16, 0, 0, -0.16, 1.5);
              light.addColorStop(0, "#fff");
              light.addColorStop(0.45, "#c9e2ff");
              light.addColorStop(1, "#6db0ff");
              c.fillStyle = light;
              c.shadowColor = "rgba(96,170,255,0.85)";
              c.shadowBlur = 5 * k * dpr;
              c.beginPath();
              c.arc(0, 0, 1, 0, 2 * Math.PI);
              c.fill();
              c.restore();
            });
          }
          c.restore();
        });
      });
      badges.forEach(function (b) {
        var r = b.h / 2 - 0.75, side = b.w / 2 - b.h / 2;
        c.save();
        c.translate(b.x * k, b.y * k);
        c.scale(k, k);
        c.beginPath();
        c.arc(-side, 0, r, Math.PI / 2, Math.PI * 1.5);
        c.arc(side, 0, r, -Math.PI / 2, Math.PI / 2);
        c.closePath();
        c.fillStyle = "#15120f";
        c.fill();
        c.lineWidth = 1.5;
        c.strokeStyle = c.fillStyle = "#fff";
        c.stroke();
        c.font = "700 " + b.font + " " + getComputedStyle(document.body).fontFamily;
        c.textAlign = "center";
        c.textBaseline = "middle";
        c.fillText(b.text, 0, 0.5);
        c.restore();
      });
      c.restore();
      // The light stays on the robot.
      c.save();
      c.globalAlpha = near;
      c.translate(W * 0.52, H * 0.52);
      c.scale(Math.min(W * 0.62, H * 0.52), H * 0.43);
      var dark = c.createRadialGradient(0, 0, 0.52, 0, 0, 1);
      dark.addColorStop(0, "rgba(12,11,10,0)");
      dark.addColorStop(1, "rgba(12,11,10,0.86)");
      c.fillStyle = dark;
      c.fillRect(-9, -9, 18, 18);
      c.restore();
    }

    var over = false, began = null;
    endVisit = function () {
      over = true;
      endVisit = null;
      document.removeEventListener("keydown", skip, true);
      window.removeEventListener("resize", finish);
      stage.style.opacity = "";
      cam.remove();
      cam.width = cam.height = 0; // Safari keeps a canvas in memory for a while
    };
    function finish() { if (!over) { endVisit(); then(); } }
    function skip(e) { e.preventDefault(); e.stopPropagation(); finish(); }
    function frame(now) {
      if (over) return;
      if (began === null) began = now;
      var t = (now - began) / VISIT_MS;
      if (t >= 1) return finish();
      try { draw(nearness(t)); } catch (e) { return finish(); }
      // Hidden once the canvas shows the same picture. Its robots keep moving.
      stage.style.opacity = "0";
      requestAnimationFrame(frame);
    }
    document.body.appendChild(cam);
    cam.addEventListener("click", finish);
    document.addEventListener("keydown", skip, true);
    window.addEventListener("resize", finish);
    var ready = Promise.all(Object.keys(sharp).map(function (name) { return sharp[name].decode().catch(function () {}); }));
    Promise.race([ready, new Promise(function (go) { setTimeout(go, 600); })]).then(function () { requestAnimationFrame(frame); });
  }
  function focusTitle() { panel.querySelector("#ag-title").focus({ preventScroll: true }); }
  function close() {
    if (!current || !release()) return;
    current = null;
    taskId = null;
    panel.hidden = true;
    $(".ag-layout").classList.remove("is-open");
    setModal();
    paint();
    setHash();
    if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    light(null);
  }
  function openTab(name) {
    if (!release()) return;
    tab = name;
    taskId = null;
    setHash();
    renderPanel();
    panel.querySelector('[aria-selected="true"]').focus({ preventScroll: true });
  }
  function edit(kind) {
    editing = kind;
    editRev = kind === "result" ? opened.task.version : remote(current).rev;
    renderPanel();
    panel.querySelector("#ag-text").focus();
  }

  function copy(text, okText) {
    var done = navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject();
    done.then(function () { toast(okText || "Prompt copiado."); }, function () { toast("No se pudo copiar: selecciónalo y cópialo a mano.", "error"); });
  }
  function save(action, text, okText) {
    if (saving) return;
    var key = current;
    var onTask = action === "result" || action === "review";
    var rev = editing ? editRev : onTask ? opened.task.version : remote(key).rev;
    saving = true;
    Array.prototype.slice.call(panel.querySelectorAll(".ag-body button, #ag-text")).forEach(function (b) { b.disabled = true; });
    request(API, onTask ? { task: taskId, action: action, text: text, version: rev } : { agent: key, action: action, text: text, rev: rev }).then(function (res) {
      saving = false;
      if (res.ok) {
        if (onTask) { opened.task = res.data.task; keep(res.data.task); } else data.byKey[key] = res.data.agent;
        editing = null;
        renderPanel();
        paint();
        toast(okText);
        return;
      }
      // The text stays in the editor so nothing typed is lost.
      Array.prototype.slice.call(panel.querySelectorAll(".ag-body button, #ag-text")).forEach(function (b) { b.disabled = false; });
      var err = panel.querySelector(".ag-editor .admin-error-text");
      if (err) { err.textContent = message(res.data.error); err.hidden = false; } else toast(message(res.data.error), "error");
    });
  }
  function showHistory(button) {
    var key = current;
    button.disabled = true;
    request(API + "?history=" + key).then(function (res) {
      var box = panel.querySelector(".ag-history");
      if (key !== current || !box) return;
      button.disabled = false;
      if (!res.ok) { toast(message(res.data.error), "error"); return; }
      button.hidden = true;
      box.innerHTML = res.data.versions.map(function (v, i) {
        return "<details><summary>v" + v.version + " · " + esc(date(v.at)) + " · " + esc(v.by) + '</summary><pre class="ag-prompt" tabindex="0">' + esc(v.text) + '</pre><button type="button" class="admin-btn admin-btn--ghost admin-btn--xs" data-old="' + i + '">Copiar esta versión</button></details>';
      }).join("");
      box.onclick = function (e) {
        var b = e.target.closest("[data-old]");
        if (b) copy(res.data.versions[Number(b.getAttribute("data-old"))].text);
      };
    });
  }

  function onPanelClick(e) {
    var b = e.target.closest("button");
    if (!b || !panel.contains(b)) return;
    if (b.hasAttribute("data-tab")) { openTab(b.getAttribute("data-tab")); return; }
    if (b.hasAttribute("data-task")) { openTask(b.getAttribute("data-task")); renderPanel(); focusTitle(); return; }
    var act = b.getAttribute("data-do");
    if (act === "close") close();
    else if (act === "copy") copy(remote(current).prompt.text);
    else if (act === "edit") edit("prompt");
    else if (act === "edit-notes") edit("notes");
    else if (act === "edit-result") edit("result");
    else if (act === "back") openTab("queue");
    else if (act === "copy-result") copy(opened.task.result.text, "Resultado copiado.");
    else if (act === "copy-brief") {
      var prompt = remote(current) && remote(current).prompt;
      copy((prompt ? prompt.text.trim() + "\n\n----------\n\n" : "") + opened.brief, prompt ? "Encargo copiado." : "Datos del lead copiados.");
    } else if (act === "review") save("review", undefined, "Marcado como revisado.");
    else if (act === "cancel") { if (release()) renderPanel(); }
    else if (act === "draft") save("draft", panel.querySelector("#ag-text").value, "Borrador guardado.");
    else if (act === "history") showHistory(b);
    else if (act === "discard" && window.confirm("¿Descartar el borrador? No se puede recuperar.")) save("discard_draft", undefined, "Borrador descartado.");
  }
  function onKey(e) {
    if (!current || root.hidden || document.querySelector(".admin-modal-backdrop:not([hidden]), body.mg-drawer-open")) return;
    if (e.key === "Escape") { close(); return; }
    var i = TABS.map(function (t) { return t[0]; }).indexOf(tab);
    if (e.target.getAttribute("role") === "tab" && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
      e.preventDefault();
      openTab(TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length][0]);
    } else if (e.key === "Tab" && sheet.matches) {
      var f = Array.prototype.slice.call(panel.querySelectorAll('button:not([disabled]):not([tabindex="-1"]), a[href], textarea:not([disabled]), summary, pre')).filter(function (el) { return el.getClientRects().length; });
      var out = !panel.contains(document.activeElement);
      if (e.shiftKey ? out || document.activeElement === f[0] || document.activeElement.id === "ag-title" : out || document.activeElement === f[f.length - 1]) {
        e.preventDefault();
        f[e.shiftKey ? f.length - 1 : 0].focus();
      }
    }
  }

  /* ------------------------------ Entry -------------------------------- */
  function fetchAll() {
    var fresh = !data;
    request(API).then(function (res) {
      failed = res.ok ? null : res.data.error || "network";
      if (res.ok) {
        data = { canEdit: res.data.canEdit, byKey: {}, tasks: res.data.tasks, nightly: res.data.nightly };
        res.data.agents.forEach(function (a) { data.byKey[a.key] = a; });
      }
      paint();
      if (!current || editing) return;
      if (fresh && tab === "overview" && openTasks(current).length) tab = "queue";
      renderPanel();
    });
  }
  /* Pinch zoom on phones and tablets. The browser redraws every layer of the
     page at the zoomed size, and the blurred cards and glass are large ones:
     enough to run Safari out of memory, which blanks or reloads the page.
     While zoomed, .ag-zoomed turns the blur off; the robots keep working. */
  var ZOOM_ON = 1.05;
  var touching = false; // a pinch is in progress
  function zoom() {
    var on = !root.hidden && (touching || window.visualViewport.scale > ZOOM_ON);
    document.documentElement.classList.toggle("ag-zoomed", on);
  }
  function watchZoom() {
    if (!window.visualViewport || !window.matchMedia("(any-pointer: coarse)").matches) return;
    // From the second finger on: before the first enlarged frame is drawn.
    document.addEventListener("touchstart", function (e) { if (e.touches.length > 1) { touching = true; zoom(); } }, { passive: true });
    ["touchend", "touchcancel"].forEach(function (t) {
      document.addEventListener(t, function (e) { if (touching && !e.touches.length) { touching = false; zoom(); } }, { passive: true });
    });
    window.visualViewport.addEventListener("resize", zoom);
  }
  function load(key) {
    if (!root) {
      root = document.getElementById("view-agents");
      render();
      reveal();
      watchZoom();
      panel.addEventListener("click", onPanelClick);
      panel.addEventListener("submit", function (e) {
        e.preventDefault();
        var text = panel.querySelector("#ag-text").value;
        if (editing === "result") save("result", text, "Resultado guardado en la ficha del lead.");
        else if (editing === "notes") save("notes", text, "Notas guardadas.");
        else save("publish", text, "Prompt publicado.");
      });
      document.addEventListener("keydown", onKey);
      window.addEventListener("beforeunload", function (e) { if (dirty()) e.preventDefault(); });
      sheet.addEventListener("change", setModal);
    }
    if (window.visualViewport) zoom(); // back on this page, maybe still zoomed
    // An open editor keeps the revision it started from, so a save made
    // meanwhile by someone else is reported instead of overwritten.
    if (!editing) fetchAll();
    // #/agents/<agent> or #/agents/<task id>, which starts with the agent.
    var desk = String(key || "").split("-")[0];
    if (agent(desk)) {
      if (select(desk) && key !== desk && taskId !== key && release()) { openTask(key); renderPanel(); }
    }
    else if (current) setTimeout(function () { if (!root.hidden) { setHash(); setModal(); } });
  }
  // Another page was opened: an unsaved text stays here until the return.
  function leave() {
    if (endVisit) endVisit();
    document.documentElement.classList.remove("ag-lock", "ag-zoomed");
  }

  /* A lead's record: its tasks, with the results to read. query: "prospect=<id>"
     or "contact=<id>". The box stays hidden when there are none. */
  function lead(box, query) {
    box.hidden = true;
    box.setAttribute("data-lead", query);
    request(API + "?" + query).then(function (res) {
      if (box.getAttribute("data-lead") !== query || !res.ok || !res.data.tasks.length) return;
      box.innerHTML = '<h3 class="admin-crm-h">Trabajo de los agentes</h3>' + res.data.tasks.map(function (t) {
        var name = agent(t.agent).name;
        return '<div class="ag-block ag-lead"><div class="ag-lead__head"><div><b>' + TASK_NAMES[t.agent] + "</b><small>" + esc(name) + " · " + esc(t.title) + "</small></div>" + taskPill(t) + "</div>" +
          (t.result ? '<details><summary>Ver resultado · ' + esc(date(t.result.at)) + " · " + esc(t.result.by) + '</summary><div class="ag-result" tabindex="0">' + rich(t.result.text) + "</div></details>" : "") +
          '<a class="ag-link" href="#/agents/' + esc(t.id) + '">' + (t.status === "review" ? "Revisar en la oficina" : "Abrir en la oficina") + "</a></div>";
      }).join("");
      box.hidden = false;
    });
    box.onclick = function (e) {
      var modal = e.target.closest("a.ag-link") && box.closest(".admin-modal-backdrop");
      if (modal) modal.hidden = true;
    };
  }

  if (/^#\/agents/.test(location.hash)) warm();
  window.MGAgents = { warm: warm, load: load, leave: leave, lead: lead, rich: rich };
})();
