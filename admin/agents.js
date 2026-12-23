/* ====================================================================
   Agent Office — the "Agentes" page of the CRM.

   A pre-rendered 3D office (admin/office/) with one hotspot per desk, and
   a panel with the selected agent's details and master prompt. The four
   descriptions live here; prompts and notes come from /api/admin/agents,
   which also checks every permission. Nothing on this page runs an agent.
   ==================================================================== */
(function () {
  "use strict";

  var API = "/api/admin/agents";
  var PLATFORMS = {
    astra: { name: "ChatGPT Astra", url: "https://chatgpt.com/", label: "Abrir ChatGPT" },
    chatgpt: { name: "ChatGPT", url: "https://chatgpt.com/", label: "Abrir ChatGPT" },
    claude: { name: "Claude Cloud", url: "https://claude.ai/", label: "Abrir Claude" },
  };

  // Geometry of the render, in percentages of the office image. box: hotspot;
  // shape: its outline; tag and plate: where its label goes
  // (below the desk, or over the nameplate on phones); head and arms: x, y, width, height and the point they
  // turn around; eyes: inside the head; screen: SVG matrix of the monitor.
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
        "Confirma en el CRM que el prospecto mostró interés.",
        "Reúne sus datos, sus enlaces y lo que ha dicho.",
        "Copia el prompt maestro y pégalo en ChatGPT Astra con esa información.",
        "El agente audita el negocio y prepara el diagnóstico.",
        "Una persona revisa el diagnóstico antes de compartirlo.",
      ],
      input: ["Nombre y ubicación del negocio", "Web y redes sociales", "Lo que el prospecto ha dicho que necesita"],
      output: ["Auditoría del negocio", "Oportunidades digitales", "Recomendaciones estratégicas", "Diagnóstico comercial para el prospecto"],
      limits: ["Trabaja con un solo negocio por encargo.", "El diagnóstico no se guarda solo en el CRM."],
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
  ];
  var SIZE = [1800, 1116];
  var GLASS = [
    "11.73% 50.26%, 10.08% 21.39%, 29.43% 16.76%, 30.26% 44.89%",
    "30.61% 44.79%, 29.80% 16.67%, 50.18% 11.79%, 50.18% 39.11%",
    "50.51% 39.02%, 50.52% 11.71%, 68.66% 7.36%, 67.96% 33.96%",
    "68.90% 34.11%, 69.63% 7.49%, 79.78% 18.16%, 78.58% 46.52%",
    "78.77% 46.76%, 79.98% 18.37%, 91.03% 29.98%, 89.23% 60.17%",
    "71.70% 35.66%, 70.90% 34.89%, 69.84% 34.26%, 68.60% 33.83%, 67.26% 33.61%, 65.90% 33.62%, 64.62% 33.86%, 13.20% 51.82%, 11.80% 52.38%, 10.58% 53.16%, 9.62% 54.12%, 9.00% 55.21%, 8.75% 56.34%, 8.90% 57.45%, 21.61% 95.35%, 22.37% 96.83%, 23.56% 98.04%, 25.11% 98.90%, 26.90% 99.34%, 28.80% 99.31%, 30.66% 98.83%, 92.73% 74.87%, 94.02% 74.16%, 94.95% 73.17%, 95.49% 71.98%, 95.58% 70.68%, 95.24% 69.36%, 94.50% 68.10%",
  ];
  var GEOMETRY = {
    sales: {
      box: [35.67, 43.28, 24.94, 38.44], tag: [48.14, 82.52], plate: [49.8, 72.6], screen: [1.55, -0.177, -0.03, 1.359, 883.584, 590.118],
      head: [37.67, 43.19, 9.11, 12.63, 49.8, 88.33], arml: [38.33, 58.6, 5.28, 5.38, 25.36, 8.91], armr: [44.67, 56.36, 2.56, 6.72, 16.45, 14.64], eyes: [[43.79, 67.47, 7.58, 13.79], [69.81, 64.64, 6.93, 13.84]],
      shape: "0% 55%, 6% 14%, 7% 12%, 15% 4%, 18% 2%, 21% 1%, 25% 0%, 29% 0%, 89% 19%, 100% 53%, 96% 80%, 94% 82%, 90% 83%, 40% 94%, 16% 100%, 12% 96%, 6% 88%, 5% 85%, 0% 56%",
    },
    business: {
      box: [61.22, 29.21, 22.67, 34.77], tag: [72.56, 64.78], plate: [74.4, 55.9], screen: [1.377, -0.147, -0.117, 1.275, 1324.872, 421.435],
      head: [62.83, 29.12, 8.33, 11.38, 47.68, 90.49], arml: [63.33, 43.28, 5.17, 4.66, 22.97, 9.6], armr: [69.22, 41.49, 2.11, 5.73, 1.22, 13.77], eyes: [[39.52, 67.14, 7.42, 14.01], [65.87, 67.33, 7.19, 14.0]],
      shape: "0% 56%, 4% 14%, 13% 5%, 16% 3%, 19% 1%, 24% 0%, 28% 0%, 89% 19%, 100% 53%, 95% 81%, 89% 84%, 80% 86%, 74% 87%, 23% 98%, 18% 99%, 10% 93%, 3% 86%, 0% 57%",
    },
    content: {
      box: [16.5, 29.03, 22.0, 35.66], tag: [27.5, 65.5], plate: [29.1, 54.7], screen: [1.451, -0.148, 0.047, 1.279, 516.384, 428.365],
      head: [18.44, 28.94, 8.44, 12.19, 51.58, 91.02], arml: [19.17, 43.91, 4.67, 4.75, 27.67, 9.52], armr: [24.83, 42.03, 2.72, 5.91, 28.13, 14.76], eyes: [[46.05, 69.46, 7.63, 13.15], [71.59, 65.38, 6.79, 13.21]],
      shape: "0% 56%, 8% 16%, 16% 3%, 19% 1%, 29% 0%, 93% 21%, 100% 49%, 95% 84%, 68% 89%, 22% 98%, 17% 99%, 11% 95%, 7% 88%, 6% 86%, 0% 58%",
    },
    video: {
      box: [42.5, 18.55, 19.72, 31.81], tag: [52.36, 51.16], plate: [55.4, 43], screen: [1.306, -0.126, -0.042, 1.207, 970.146, 295.193],
      head: [44.17, 18.46, 7.72, 10.66, 49.16, 91.44], arml: [44.67, 31.72, 4.56, 4.3, 25.32, 11.1], armr: [50.11, 30.2, 2.11, 5.2, 12.26, 14.43], eyes: [[40.71, 65.85, 7.45, 14.08], [66.93, 64.62, 7.08, 14.09]],
      shape: "0% 56%, 6% 15%, 13% 7%, 15% 5%, 19% 2%, 23% 1%, 30% 0%, 35% 1%, 95% 20%, 100% 48%, 99% 85%, 29% 99%, 23% 100%, 4% 78%, 0% 57%",
    },
  };

  var TABS = [["overview", "Overview"], ["tasks", "Tareas"], ["flow", "Workflow"], ["prompt", "Prompt"], ["notes", "Notas"]];
  var ERRORS = {
    version_conflict: "Otra persona cambió este agente mientras editabas. Copia tu texto, recarga la página y vuelve a guardar.",
    empty_prompt: "Escribe el prompt antes de guardarlo.",
    no_changes: "El texto es igual a la versión publicada.",
    too_long: "El texto es demasiado largo.",
    forbidden: "Tu cuenta no puede editar los agentes.",
    unauthenticated: "Tu sesión terminó. Copia tu texto y vuelve a entrar.",
    store_not_configured: "La base de datos no está conectada en este entorno.",
  };

  var root = null;
  var panel = null;
  var data = null;       // { canEdit, byKey } from the server
  var failed = null;     // error code of the last load
  var current = null;    // selected agent key
  var tab = "overview";
  var editing = null;    // "prompt" or "notes" while its editor is open
  var editRev = 0;       // revision the open editor started from
  var saving = false;
  var opener = null;     // where the focus returns when the panel closes
  var sheet = window.matchMedia("(max-width: 1279px)"); // panel over the page

  function esc(s) {
    return String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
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

  /* ------------------------------- Page -------------------------------- */
  function pct(v) { return v + "%"; }
  // What each agent's monitor shows, drawn on a 100 x 57 screen.
  var SCREENS = {
    sales: [8, 24, 40].map(function (y, i) {
      return '<g class="ag-s-row" style="animation-delay:' + i * 0.7 + 's"><circle cx="14" cy="' + (y + 4) + '" r="5"/><rect x="25" y="' + y + '" width="' + [44, 34, 40][i] + '" height="3.4" rx="1.7"/><rect x="25" y="' + (y + 6) + '" width="26" height="2.6" rx="1.3" opacity=".45"/><path d="M82 ' + (y + 4) + 'l3 3 6-6"/></g>';
    }).join(""),
    business: [16, 24, 20, 32, 40].map(function (h, i) {
      return '<rect class="ag-s-bar" style="animation-delay:' + i * 0.25 + 's" x="' + (14 + i * 15) + '" y="' + (49 - h) + '" width="9" height="' + h + '" rx="1.5"/>';
    }).join(""),
    content: [70, 78, 58, 74, 40].map(function (w, i) {
      return '<rect class="ag-s-line" style="animation-delay:' + i * 0.9 + 's" x="11" y="' + (9 + i * 9) + '" width="' + w + '" height="3.6" rx="1.8"/>';
    }).join(""),
    video: '<path class="ag-s-play" d="M44 8l14 8-14 8z"/><g opacity=".6"><rect x="10" y="33" width="34" height="6" rx="1.5"/><rect x="47" y="33" width="22" height="6" rx="1.5"/><rect x="72" y="33" width="18" height="6" rx="1.5"/><rect x="10" y="43" width="20" height="6" rx="1.5"/><rect x="33" y="43" width="44" height="6" rx="1.5"/></g><rect class="ag-s-head" x="10" y="29" width="1.6" height="24" rx=".8"/>',
  };
  function place(r) { return "left:" + pct(r[0]) + ";top:" + pct(r[1]) + ";width:" + pct(r[2]) + ";height:" + pct(r[3]); }
  function part(key, name, inner) {
    var r = GEOMETRY[key][name];
    return '<div class="ag-part ag-' + name + '" style="' + place(r) + ";transform-origin:" + pct(r[4]) + " " + pct(r[5]) + '"><img src="/admin/office/' + key + "-" + name + '.webp" alt="" />' + (inner || "") + "</div>";
  }
  function station(a, i) {
    var g = GEOMETRY[a.key];
    var eyes = '<span class="ag-eyes">' + g.eyes.map(function (e) { return '<i style="' + place(e) + '"></i>'; }).join("") + "</span>";
    return '<div class="ag-lit" data-lit="' + a.key + '" style="--ag-mask:url(/admin/office/mask-' + a.key + '.webp)"></div>' +
      '<div class="ag-bot" data-bot="' + a.key + '" style="--ag-at:' + -1.7 * i + 's">' +
        '<svg viewBox="0 0 ' + SIZE.join(" ") + '" aria-hidden="true"><g transform="matrix(' + g.screen.join(" ") + ')">' + SCREENS[a.key] + "</g></svg>" +
        part(a.key, "arml") + part(a.key, "armr") + part(a.key, "head", eyes) +
      "</div>";
  }
  // On top of the four desks, so no robot covers another one's hotspot.
  function hotspot(a) {
    var g = GEOMETRY[a.key];
    return '<button type="button" class="ag-spot" data-agent="' + a.key + '" aria-haspopup="dialog" style="' + place(g.box) + ";clip-path:polygon(" + g.shape + ')"><span class="ag-sr">' + esc(a.name) + "</span></button>" +
      '<span class="ag-tag" data-tag="' + a.key + '" aria-hidden="true" style="--x:' + pct(g.tag[0]) + ";--y:" + pct(g.tag[1]) + ";--plate-x:" + pct(g.plate[0]) + ";--plate-y:" + pct(g.plate[1]) + '"><i></i><b>' + esc(a.name.replace(/ Agent$/, "")) + "</b><small></small></span>";
  }
  function render() {
    root.innerHTML =
      '<div class="ag-layout"><div class="ag-main">' +
        '<div class="mg-page-head"><div><h1 class="mg-greeting">Agent Office</h1><p class="mg-page-sub ag-sub">Centro operativo de los agentes internos de Mvrtin Grow®.</p></div></div>' +
        '<section class="ag-office" aria-label="Oficina virtual"><div class="ag-stage">' +
          GLASS.map(function (p) { return '<div class="ag-glass" style="clip-path:polygon(' + p + ')"></div>'; }).join("") +
          '<img class="ag-office__img" src="/admin/office/office.webp" srcset="/admin/office/office-1000.webp 1000w, /admin/office/office.webp ' + SIZE[0] + 'w" sizes="(max-width: 900px) 100vw, 75vw" width="' + SIZE[0] + '" height="' + SIZE[1] + '" alt="Oficina de cristal en 3D con cuatro robots trabajando, cada uno en su escritorio." />' +
          AGENTS.map(station).join("") + AGENTS.map(hotspot).join("") +
        "</div></section>" +
        '<p class="admin-error-text ag-load-error" role="alert" hidden></p>' +
        '<dl class="ag-stats"><div class="admin-card"><dt>Agentes</dt><dd>' + AGENTS.length + '</dd></div><div class="admin-card"><dt>Configurados</dt><dd id="ag-n-ready">—</dd></div><div class="admin-card"><dt>Pending configuration</dt><dd id="ag-n-pending">—</dd></div></dl>' +
        '<section class="admin-card ag-system"><h2 class="mg-block-title">Sistema de Agentes</h2><div class="ag-cards">' +
          AGENTS.map(function (a) {
            return '<button type="button" class="ag-card" data-agent="' + a.key + '" aria-haspopup="dialog"><img src="/admin/office/avatar-' + a.key + '.webp" width="160" height="160" alt="" loading="lazy" />' +
              '<span class="ag-card__text"><b>' + esc(a.name) + "</b><small>" + esc(a.role) + '</small><span data-pill="' + a.key + '"></span></span>' + icon(ICON.next) + "</button>";
          }).join("") +
        "</div></section>" +
      '</div><div class="ag-scrim" hidden></div><aside class="admin-card ag-panel" role="dialog" aria-labelledby="ag-title" hidden></aside></div>';
    panel = $(".ag-panel");
    all("[data-agent]").forEach(function (b) {
      var key = b.getAttribute("data-agent");
      b.addEventListener("click", function () { if (select(key)) opener = b; });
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
      t.setAttribute("data-status", status(a.key).cls);
      t.querySelector("small").textContent = status(a.key).text;
    });
    all("[data-agent]").forEach(function (b) {
      var on = b.getAttribute("data-agent") === current;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-expanded", on ? "true" : "false");
    });
    var ready = AGENTS.filter(function (a) { return status(a.key).cls === "ready"; }).length;
    $("#ag-n-ready").textContent = data ? ready : "—";
    $("#ag-n-pending").textContent = data ? AGENTS.length - ready : "—";
    var err = $(".ag-load-error");
    err.hidden = !failed;
    err.textContent = failed ? "No se pudieron cargar los prompts. " + message(failed) : "";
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
  function body(a) {
    if (editing) return editor(editing);
    if (tab === "tasks") return block("Responsabilidades", bullets(a.tasks), "ag-checks");
    if (tab === "flow") return block("Workflow", bullets(a.flow, "ol"), "ag-steps") + block("Información necesaria", bullets(a.input)) + block("Resultado esperado", bullets(a.output));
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
      block("Plataforma", "<p>Se usa en " + esc(pf.name) + ". El CRM guarda el prompt, pero no ejecuta al agente ni registra su trabajo.</p><a class=\"ag-link\" href=\"" + pf.url + '" target="_blank" rel="noopener noreferrer">' + pf.label + " ↗</a>") + promptBlock(a);
  }
  function renderPanel() {
    var a = agent(current);
    panel.innerHTML =
      '<header class="ag-panel__head"><img src="/admin/office/avatar-' + a.key + '.webp" width="160" height="160" alt="" /><div><h2 id="ag-title" tabindex="-1">' + esc(a.name) + "</h2><p>" + esc(a.role) + "</p><p>Opera en: <b>" + esc(PLATFORMS[a.platform].name) + "</b></p>" + pill(a.key) + "</div>" +
      '<button type="button" class="admin-modal__close" data-do="close" aria-label="Cerrar">' + "✕</button></header>" +
      '<div class="admin-view-toggle ag-tabs" role="tablist" aria-label="Secciones del agente">' + TABS.map(function (t) {
        var on = t[0] === tab;
        return '<button type="button" role="tab" class="' + (on ? "is-active" : "") + '" id="ag-tab-' + t[0] + '" data-tab="' + t[0] + '" aria-controls="ag-body" aria-selected="' + on + '" tabindex="' + (on ? 0 : -1) + '">' + t[1] + "</button>";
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
  function setHash() { history.replaceState(null, "", "#/agents" + (current ? "/" + current : "")); }

  function select(key) {
    if (key === current) { setModal(); focusTitle(); return true; }
    if (!release()) return false;
    current = key;
    tab = "overview";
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
  function focusTitle() { panel.querySelector("#ag-title").focus({ preventScroll: true }); }
  function close() {
    if (!current || !release()) return;
    current = null;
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
    renderPanel();
    panel.querySelector('[aria-selected="true"]').focus({ preventScroll: true });
  }
  function edit(kind) {
    editing = kind;
    editRev = remote(current).rev;
    renderPanel();
    panel.querySelector("#ag-text").focus();
  }

  function copy(text) {
    var done = navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject();
    done.then(function () { toast("Prompt copiado."); }, function () { toast("No se pudo copiar: selecciónalo y cópialo a mano.", "error"); });
  }
  function save(action, text, okText) {
    if (saving) return;
    var key = current;
    saving = true;
    Array.prototype.slice.call(panel.querySelectorAll(".ag-body button, #ag-text")).forEach(function (b) { b.disabled = true; });
    request(API, { agent: key, action: action, text: text, rev: editing ? editRev : remote(key).rev }).then(function (res) {
      saving = false;
      if (res.ok) {
        data.byKey[key] = res.data.agent;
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
    var act = b.getAttribute("data-do");
    if (act === "close") close();
    else if (act === "copy") copy(remote(current).prompt.text);
    else if (act === "edit") edit("prompt");
    else if (act === "edit-notes") edit("notes");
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
    request(API).then(function (res) {
      failed = res.ok ? null : res.data.error || "network";
      if (res.ok) {
        data = { canEdit: res.data.canEdit, byKey: {} };
        res.data.agents.forEach(function (a) { data.byKey[a.key] = a; });
      }
      paint();
      if (current && !editing) renderPanel();
    });
  }
  function load(key) {
    if (!root) {
      root = document.getElementById("view-agents");
      render();
      panel.addEventListener("click", onPanelClick);
      panel.addEventListener("submit", function (e) {
        e.preventDefault();
        var text = panel.querySelector("#ag-text").value;
        if (editing === "notes") save("notes", text, "Notas guardadas.");
        else save("publish", text, "Prompt publicado.");
      });
      document.addEventListener("keydown", onKey);
      window.addEventListener("beforeunload", function (e) { if (dirty()) e.preventDefault(); });
      sheet.addEventListener("change", setModal);
    }
    // An open editor keeps the revision it started from, so a save made
    // meanwhile by someone else is reported instead of overwritten.
    if (!editing) fetchAll();
    if (agent(key)) select(key);
    else if (current) setTimeout(function () { if (!root.hidden) { setHash(); setModal(); } });
  }
  // Another page was opened: an unsaved text stays here until the return.
  function leave() { document.documentElement.classList.remove("ag-lock"); }

  window.MGAgents = { load: load, leave: leave };
})();
