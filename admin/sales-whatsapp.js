/* ====================================================================
   Astra prospecting + WhatsApp inbox + notifications for /admin.
   Server: /api/admin/outreach. Every permission is checked there; this
   file only hides what the account can't use.
   ==================================================================== */
(function () {
  "use strict";

  var API = "/api/admin/outreach";
  var user = null;
  var state = {
    prospects: [],
    stages: [],
    manualStages: [],
    bases: [],
    batches: [],
    owners: [],
    wa: null,
    stageFilter: "",
    ownerFilter: "",
    categoryFilter: "",
    locationFilter: "",
    q: "",
    astraView: "batches",
    groups: [],
    groupsNext: null,
    groupsLoading: false,
    openBatches: {},
    batchItems: {},
    convs: [],
    labels: [],
    convQ: "",
    unreadOnly: false,
    openConv: null,
    openProspectId: null,
    importValidated: null,
  };
  var pollTimer = null;
  var badgeTimer = null;

  /* ------------------------------ Helpers ------------------------------ */
  function api(path, options) {
    options = options || {};
    options.headers = Object.assign({ "Content-Type": "application/json" }, options.headers || {});
    options.credentials = "same-origin";
    return fetch(path, options).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) { return { ok: r.ok, status: r.status, data: data }; });
    }).catch(function () { return { ok: false, status: 0, data: { error: "network_error" } }; });
  }
  function call(r, method, body, query) {
    var qs = "?r=" + encodeURIComponent(r) + (query ? "&" + query : "");
    return api(API + qs, method ? { method: method, body: body ? JSON.stringify(body) : undefined } : undefined);
  }
  function esc(s) {
    return String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }
  function safeUrl(u) {
    return /^https:\/\//i.test(String(u || "")) || /^http:\/\//i.test(String(u || "")) ? String(u) : "#";
  }
  function toast(message, kind) {
    var wrap = document.getElementById("mg-toasts");
    if (!wrap) return;
    var el = document.createElement("div");
    el.className = "mg-toast mg-toast--" + (kind || "info");
    el.setAttribute("role", kind === "error" ? "alert" : "status");
    el.textContent = message;
    wrap.appendChild(el);
    requestAnimationFrame(function () { el.classList.add("is-in"); });
    setTimeout(function () { el.classList.remove("is-in"); setTimeout(function () { el.remove(); }, 250); }, kind === "error" ? 6000 : 3200);
  }
  function isManager() { return user && (user.role === "owner" || user.role === "manager"); }
  function fmtDateTime(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d)) return "";
    return d.toLocaleString("es-DO", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  }
  function fmtShort(ms) {
    if (!ms) return "";
    var d = new Date(ms);
    var now = new Date();
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString("es-DO", { hour: "numeric", minute: "2-digit" });
    return d.toLocaleDateString("es-DO", { day: "numeric", month: "short" });
  }
  function phoneFmt(digits) { return digits ? "+" + digits : ""; }

  var ERRORS = {
    forbidden: "No tienes permiso para esta acción.",
    nothing_to_undo: "No hay prospectos sin trabajar en este lote.",
    not_found: "No se encontró el registro.",
    contact_in_progress: "Ya hay una acción en curso con este prospecto. Espera un momento.",
    not_assigned: "El prospecto no tiene responsable asignado.",
    crm_contact_missing: "El prospecto no tiene contacto en el CRM. Vuelve a asignarlo.",
    pipeline_opp_busy: "El Pipeline está ocupado con este contacto. Inténtalo de nuevo.",
    version_conflict: "Alguien cambió este prospecto. Se recargó la versión actual.",
    authorization_required: "Elige la base de autorización para contactar antes de aprobar.",
    invalid_owner: "Elige un responsable activo.",
    not_approved: "Primero hay que aprobar el prospecto.",
    contact_blocked: "No se puede contactar a este prospecto ahora.",
    invalid_stage: "Esa etapa no aplica ahora.",
    window_closed: "Pasaron más de 24 horas desde su último mensaje. Responde desde la app WhatsApp Business.",
    sending_disabled: "Responder desde el CRM no está activado en este entorno.",
    empty_message: "Escribe un mensaje.",
    invalid_json: "El archivo JSON no es válido.",
    json_needs_array: "El JSON debe ser una lista de negocios o un objeto con «prospects».",
    no_rows: "El archivo no tiene filas.",
    empty_file: "El archivo está vacío.",
    too_many_rows: "Máximo 500 filas por archivo.",
    push_not_configured: "Faltan las claves VAPID en el servidor.",
    simulation_disabled: "La simulación solo existe en Preview.",
    network_error: "Sin conexión con el servidor.",
    do_not_contact: "Este prospecto pidió no ser contactado.",
    sync_unavailable: "La sincronización solo está disponible en Producción con la Cloud API conectada.",
    sync_already_requested: "Esta sincronización ya se pidió. Meta solo la permite una vez por conexión.",
  };
  function errText(res) {
    var e = res && res.data && res.data.error;
    if (!ERRORS[e] && /^pipeline_/.test(e || "")) return "No se pudo actualizar el Pipeline. El prospecto no cambió; inténtalo de nuevo.";
    return ERRORS[e] || "No se pudo completar (" + (e || res.status) + ").";
  }

  var PIPELINE_OK = "Contacto registrado y oportunidad actualizada en Pipeline.";
  var OPP_STAGE_LABELS = { nuevo_lead: "Nuevo lead", contacto_iniciado: "Contacto iniciado", llamada_agendada: "Llamada agendada", propuesta_enviada: "Propuesta enviada", negociacion: "Negociación", ganado: "Ganado", perdido: "Perdido" };

  var BLOCK_REASONS = {
    no_phone: "Sin número de WhatsApp válido.",
    do_not_contact: "Marcado como «No contactar».",
    no_authorization: "Falta registrar la base de autorización.",
    not_assigned: "Falta asignarlo a un vendedor.",
    not_owner: "Está asignado a otra persona.",
    not_interested: "Marcado como no interesado.",
  };
  var ORIGIN = {
    api: { label: "Verificado por API", cls: "ok" },
    app_echo: { label: "Enviado desde la app", cls: "ok" },
    history: { label: "Historial importado", cls: "muted" },
    crm_reply: { label: "Enviado desde el CRM", cls: "ok" },
    simulated: { label: "Simulación de Preview", cls: "warn" },
  };
  var STATUS_TICKS = { accepted: "✓", sent: "✓", delivered: "✓✓", read: "✓✓ leído", failed: "No entregado" };

  function stageLabel(id) {
    var s = state.stages.filter(function (x) { return x.id === id; })[0];
    return s ? s.label : id;
  }
  function stagePill(id, label) {
    return '<span class="sw-stage sw-stage--' + esc(id) + '">' + esc(label || stageLabel(id)) + "</span>";
  }
  function scoreChip(score) {
    if (score === null || score === undefined) return '<span class="sw-score sw-score--none">—</span>';
    var tier = score >= 75 ? "hi" : score >= 50 ? "mid" : "lo";
    return '<span class="sw-score sw-score--' + tier + '">' + esc(score) + "</span>";
  }

  /* ------------------------------- Modal ------------------------------- */
  function modal(id, title, wide) {
    var el = document.getElementById(id);
    if (!el) {
      el = document.createElement("div");
      el.className = "admin-modal-backdrop";
      el.id = id;
      el.hidden = true;
      el.innerHTML = '<div class="admin-modal admin-card' + (wide ? " admin-modal--wide" : "") + '" role="dialog" aria-modal="true" aria-labelledby="' + id + '-title">' +
        '<div class="admin-modal__head"><div class="admin-modal__title" id="' + id + '-title"></div><button type="button" class="admin-modal__close" aria-label="Cerrar">✕</button></div>' +
        '<div class="sw-modal-body"></div></div>';
      document.body.appendChild(el);
      el.querySelector(".admin-modal__close").addEventListener("click", function () { el.hidden = true; });
      el.addEventListener("click", function (e) { if (e.target === el) el.hidden = true; });
    }
    el.querySelector(".admin-modal__title").textContent = title;
    var wasHidden = el.hidden;
    el.hidden = false;
    if (wasHidden) el.querySelector(".admin-modal").scrollTop = 0;
    return el.querySelector(".sw-modal-body");
  }

  /* =============================== ASTRA =============================== */
  function astraRoot() { return document.getElementById("view-astra"); }

  var TABLE_HEAD = "<th>Negocio</th><th>Puntuación</th><th>Etapa</th><th>Responsable</th><th>WhatsApp</th><th>Actualizado</th>";

  function renderAstraShell() {
    var root = astraRoot();
    if (root.getAttribute("data-ready")) return;
    root.setAttribute("data-ready", "1");
    root.innerHTML =
      '<section class="admin-section admin-card">' +
        '<div class="admin-section__head">' +
          '<h2 class="admin-section__title">Astra · Prospección <small class="admin-count" id="sw-count"></small></h2>' +
          '<div class="admin-filters">' +
            '<button type="button" class="admin-btn admin-btn--ghost" id="sw-template" data-sw-manager>Plantilla CSV</button>' +
            '<button type="button" class="admin-btn admin-btn--ghost" id="sw-audit" data-sw-manager>Auditoría</button>' +
            '<button type="button" class="admin-btn" id="sw-import" data-sw-manager>Importar investigación</button>' +
          "</div>" +
        "</div>" +
        '<p class="admin-hint">Etapas de prospección, separadas del pipeline de ventas. Aprobar o asignar no crea oportunidades ni reuniones.</p>' +
        '<div class="sw-stagebar" id="sw-stagebar"></div>' +
        '<div class="mg-seg sw-viewseg" role="tablist" aria-label="Vista">' +
          '<button type="button" class="mg-seg__btn" role="tab" data-sw-view="batches">Por importación</button>' +
          '<button type="button" class="mg-seg__btn" role="tab" data-sw-view="all">Todos los prospectos</button>' +
        "</div>" +
        '<div id="sw-view-batches">' +
          '<div id="sw-groups"></div>' +
          '<p class="admin-empty" id="sw-groups-empty" hidden>Todavía no hay importaciones.</p>' +
          '<div class="sw-more"><button type="button" class="admin-btn admin-btn--ghost" id="sw-groups-more" hidden>Cargar importaciones anteriores</button></div>' +
        "</div>" +
        '<div id="sw-view-all" hidden>' +
          '<div class="admin-filters sw-allfilters">' +
            '<input type="search" id="sw-q" placeholder="Buscar negocio, categoría o zona…" />' +
            '<select id="sw-category" aria-label="Categoría"><option value="">Todas las categorías</option></select>' +
            '<select id="sw-location" aria-label="Ubicación"><option value="">Todas las ubicaciones</option></select>' +
            '<select id="sw-stage" aria-label="Etapa"><option value="">Todas las etapas</option></select>' +
            '<select id="sw-owner" aria-label="Responsable" data-sw-manager><option value="">Todo el equipo</option><option value="__none">Sin asignar</option></select>' +
          "</div>" +
          '<div class="admin-table-wrap"><table class="admin-table sw-table"><thead><tr>' + TABLE_HEAD + '</tr></thead><tbody id="sw-tbody"></tbody></table></div>' +
          '<p class="admin-empty" id="sw-empty" hidden>No hay prospectos en esta vista.</p>' +
        "</div>" +
      "</section>";
    root.querySelector("#sw-q").addEventListener("input", function (e) { state.q = e.target.value; renderProspects(); });
    root.querySelector("#sw-stage").addEventListener("change", function (e) { state.stageFilter = e.target.value; renderProspects(); });
    root.querySelector("#sw-owner").addEventListener("change", function (e) { state.ownerFilter = e.target.value; renderProspects(); });
    root.querySelector("#sw-category").addEventListener("change", function (e) { state.categoryFilter = e.target.value; renderProspects(); });
    root.querySelector("#sw-location").addEventListener("change", function (e) { state.locationFilter = e.target.value; renderProspects(); });
    Array.prototype.forEach.call(root.querySelectorAll("[data-sw-view]"), function (b) {
      b.addEventListener("click", function () { setAstraView(b.getAttribute("data-sw-view")); });
    });
    root.querySelector("#sw-groups-more").addEventListener("click", function () { loadGroups(false); });
    root.querySelector("#sw-import").addEventListener("click", openImport);
    root.querySelector("#sw-template").addEventListener("click", downloadTemplate);
    root.querySelector("#sw-audit").addEventListener("click", openAudit);
  }

  function loadAstra(openId) {
    renderAstraShell();
    Array.prototype.forEach.call(astraRoot().querySelectorAll("[data-sw-manager]"), function (el) { el.hidden = !isManager(); });
    return call("prospects").then(function (res) {
      if (!res.ok) { toast(errText(res), "error"); return; }
      var d = res.data;
      state.prospects = d.prospects || [];
      state.stages = d.stages || [];
      state.manualStages = d.manualStages || [];
      state.bases = d.bases || [];
      state.batches = d.batches || [];
      state.owners = d.owners || [];
      state.wa = d.whatsapp || null;
      var sel = astraRoot().querySelector("#sw-stage");
      if (sel.options.length <= 1) {
        state.stages.forEach(function (s) { var o = document.createElement("option"); o.value = s.id; o.textContent = s.label; sel.appendChild(o); });
      }
      var ow = astraRoot().querySelector("#sw-owner");
      while (ow.options.length > 2) ow.remove(2);
      state.owners.forEach(function (u) { var o = document.createElement("option"); o.value = u; o.textContent = u; ow.appendChild(o); });
      ow.value = state.ownerFilter;
      fillOptions("#sw-category", "category", state.categoryFilter, "Todas las categorías");
      fillOptions("#sw-location", "location", state.locationFilter, "Todas las ubicaciones");
      renderProspects();
      setAstraView(state.astraView);
      if (openId) openProspect(openId);
      return loadGroups(true);
    });
  }

  // Category and location choices come from the prospects this user sees.
  function fillOptions(sel, field, current, allLabel) {
    var el = astraRoot().querySelector(sel);
    var seen = {};
    state.prospects.forEach(function (p) { var v = ((p.business || {})[field] || "").trim(); if (v) seen[v] = true; });
    var values = Object.keys(seen).sort(function (a, b) { return a.localeCompare(b, "es"); });
    el.innerHTML = '<option value="">' + esc(allLabel) + "</option>" + values.map(function (v) { return '<option value="' + esc(v) + '">' + esc(v) + "</option>"; }).join("");
    el.value = values.indexOf(current) !== -1 ? current : "";
  }

  function setAstraView(v) {
    state.astraView = v === "all" ? "all" : "batches";
    var root = astraRoot();
    root.querySelector("#sw-view-batches").hidden = state.astraView !== "batches";
    root.querySelector("#sw-view-all").hidden = state.astraView !== "all";
    Array.prototype.forEach.call(root.querySelectorAll("[data-sw-view]"), function (b) {
      var on = b.getAttribute("data-sw-view") === state.astraView;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
  }

  function filtered() {
    var q = state.q.toLowerCase().trim();
    return state.prospects.filter(function (p) {
      if (state.stageFilter && p.stage !== state.stageFilter) return false;
      if (state.ownerFilter === "__none" && p.owner) return false;
      if (state.ownerFilter && state.ownerFilter !== "__none" && p.owner !== state.ownerFilter) return false;
      var b = p.business || {};
      if (state.categoryFilter && (b.category || "").trim() !== state.categoryFilter) return false;
      if (state.locationFilter && (b.location || "").trim() !== state.locationFilter) return false;
      if (!q) return true;
      return [b.name, b.category, b.location, b.domain].join(" ").toLowerCase().indexOf(q) !== -1;
    });
  }

  function renderProspects() {
    var root = astraRoot();
    var counts = {};
    state.prospects.forEach(function (p) { counts[p.stage] = (counts[p.stage] || 0) + 1; });
    var bar = root.querySelector("#sw-stagebar");
    bar.innerHTML = "";
    state.stages.forEach(function (s) {
      if (s.id === "rejected" && !counts.rejected) return;
      var b = document.createElement("button");
      b.type = "button";
      b.className = "sw-stagebar__item" + (state.stageFilter === s.id ? " is-active" : "");
      b.innerHTML = "<b>" + (counts[s.id] || 0) + "</b><span>" + esc(s.label) + "</span>";
      b.addEventListener("click", function () {
        state.stageFilter = state.stageFilter === s.id ? "" : s.id;
        root.querySelector("#sw-stage").value = state.stageFilter;
        if (state.stageFilter) setAstraView("all");
        renderProspects();
      });
      bar.appendChild(b);
    });
    var list = filtered();
    root.querySelector("#sw-count").textContent = list.length + (list.length !== state.prospects.length ? " de " + state.prospects.length : "");
    var tbody = root.querySelector("#sw-tbody");
    tbody.innerHTML = "";
    list.forEach(function (p) { tbody.appendChild(prospectRow(p)); });
    root.querySelector("#sw-empty").hidden = list.length > 0;
  }

  function prospectRow(p) {
      var b = p.business || {};
      var tr = document.createElement("tr");
      tr.className = "admin-row-click";
      tr.tabIndex = 0;
      tr.innerHTML =
        "<td><strong>" + esc(b.name) + "</strong>" + (p.interestFlag ? ' <span class="sw-flag" title="Interés detectado">●</span>' : "") +
          '<div class="sw-sub">' + esc([b.category, b.location].filter(Boolean).join(" · ")) + "</div></td>" +
        "<td>" + scoreChip(p.score) + "</td>" +
        "<td>" + stagePill(p.stage, p.stageLabel) + "</td>" +
        "<td>" + esc(p.owner || "Sin asignar") + "</td>" +
        "<td>" + (p.canContact ? '<span class="sw-wa sw-wa--ok">Listo</span>' : '<span class="sw-wa" title="' + esc(BLOCK_REASONS[p.contactBlockedReason] || "") + '">' + (p.waNumber ? "Bloqueado" : "Sin número") + "</span>") + "</td>" +
        "<td>" + esc(fmtDateTime(p.updatedAt)) + "</td>";
      tr.addEventListener("click", function () { openProspect(p.id); });
      tr.addEventListener("keydown", function (e) { if (e.key === "Enter") openProspect(p.id); });
      return tr;
  }

  /* --------------------------- Import batches --------------------------- */
  // Dates and times always in the business time zone, whatever the device.
  var TZ = "America/Santo_Domingo";
  function dayKey(iso) {
    var d = new Date(iso);
    if (!iso || isNaN(d)) return "";
    return d.toLocaleDateString("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
  }
  function dayLabel(iso) {
    var d = new Date(iso);
    if (!iso || isNaN(d)) return "Sin fecha";
    return d.toLocaleDateString("es-DO", { timeZone: TZ, day: "2-digit", month: "short", year: "numeric" }).replace(/\./g, "").replace(/ de /g, " ").toUpperCase();
  }
  function timeLabel(iso) {
    var d = new Date(iso);
    if (!iso || isNaN(d)) return "";
    return d.toLocaleTimeString("es-DO", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
  }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }
  function chip(cls, n, one, many) {
    n = n || 0;
    return '<span class="sw-chip ' + cls + '"><b>' + n + "</b> " + (n === 1 ? one : many) + "</span>";
  }

  function loadGroups(reset) {
    if (state.groupsLoading) return Promise.resolve();
    if (reset) { state.groups = []; state.groupsNext = 0; state.batchItems = {}; }
    if (state.groupsNext === null) return Promise.resolve();
    state.groupsLoading = true;
    var more = astraRoot().querySelector("#sw-groups-more");
    more.disabled = true;
    return call("batches", null, null, "offset=" + state.groupsNext + "&limit=10").then(function (res) {
      state.groupsLoading = false;
      more.disabled = false;
      if (!res.ok) { toast(errText(res), "error"); return; }
      var have = {};
      state.groups.forEach(function (g) { have[g.id] = true; });
      (res.data.batches || []).forEach(function (g) { if (!have[g.id]) state.groups.push(g); });
      state.groupsNext = res.data.nextOffset === undefined ? null : res.data.nextOffset;
      renderGroups();
      (res.data.batches || []).forEach(function (g) { if (state.openBatches[g.id]) fetchBatch(g.id); });
    });
  }

  function renderGroups() {
    var root = astraRoot();
    var box = root.querySelector("#sw-groups");
    box.innerHTML = "";
    var lastDay = null;
    var section = null;
    state.groups.forEach(function (g) {
      var key = g.legacy ? "legacy" : dayKey(g.createdAt);
      if (key !== lastDay) {
        lastDay = key;
        section = document.createElement("div");
        section.className = "sw-day";
        section.innerHTML = '<h3 class="sw-day__label">' + esc(g.legacy ? "Sin lote" : dayLabel(g.createdAt)) + "</h3>";
        box.appendChild(section);
      }
      section.appendChild(groupEl(g));
    });
    root.querySelector("#sw-groups-empty").hidden = state.groups.length > 0 || state.groupsLoading;
    root.querySelector("#sw-groups-more").hidden = state.groupsNext === null;
  }

  function groupEl(g) {
    var open = Boolean(state.openBatches[g.id]);
    var c = g.counts || {};
    var wrap = document.createElement("div");
    wrap.className = "sw-batch" + (open ? " is-open" : "");
    var meta = [];
    if (!g.legacy) meta.push(timeLabel(g.createdAt));
    meta.push(g.legacy ? "Importado antes de los lotes" : g.methodLabel);
    if (g.createdBy) meta.push(g.createdBy);
    if (g.filename) meta.push(g.filename);
    var title = g.name + " — " + plural(c.visible || 0, "prospecto", "prospectos");
    var report = g.importReport && (g.importReport.duplicates || g.importReport.invalid)
      ? '<span class="sw-batch__note">' + esc("Al importar: " + plural(g.importReport.duplicates, "duplicado", "duplicados") + " · " + g.importReport.invalid + " con errores") + "</span>"
      : "";
    wrap.innerHTML =
      '<button type="button" class="sw-batch__head" aria-expanded="' + open + '" aria-controls="sw-batch-' + esc(g.id) + '">' +
        '<span class="sw-batch__chev" aria-hidden="true">' + (open ? "▼" : "▶") + "</span>" +
        '<span class="sw-batch__main"><span class="sw-batch__name">' + esc(title) + "</span>" +
          '<span class="sw-sub">' + esc(meta.filter(Boolean).join(" · ")) + "</span>" + report + "</span>" +
        '<span class="sw-batch__counts">' +
          (isManager() ? chip("sw-chip--pending", c.pending, "pendiente", "pendientes") : "") +
          chip("", c.approved, "aprobado", "aprobados") +
          chip("sw-chip--ok", c.contacted, "contactado", "contactados") +
        "</span>" +
      "</button>" +
      '<div class="sw-batch__body" id="sw-batch-' + esc(g.id) + '"' + (open ? "" : " hidden") + "></div>";
    wrap.querySelector(".sw-batch__head").addEventListener("click", function () { toggleBatch(g.id); });
    if (open) fillBatchBody(wrap.querySelector(".sw-batch__body"), g.id);
    return wrap;
  }

  function fillBatchBody(body, id) {
    var items = state.batchItems[id];
    if (!items) {
      body.innerHTML = '<p class="sw-sub sw-batch__loading">Cargando prospectos…</p>';
      return;
    }
    if (!items.length) {
      body.innerHTML = '<p class="sw-sub sw-batch__loading">Ningún prospecto de este lote está visible para tu cuenta.</p>';
      return;
    }
    body.innerHTML = '<div class="admin-table-wrap"><table class="admin-table sw-table"><thead><tr>' + TABLE_HEAD + "</tr></thead><tbody></tbody></table></div>";
    var tb = body.querySelector("tbody");
    items.forEach(function (p) { tb.appendChild(prospectRow(p)); });
    if (isManager() && id !== "_legacy") {
      var foot = document.createElement("div");
      foot.className = "sw-batch__foot";
      foot.innerHTML = '<button type="button" class="admin-btn admin-btn--ghost mg-btn-danger sw-undo-btn">Deshacer importación</button>';
      foot.querySelector("button").addEventListener("click", function () { openUndo(id); });
      body.appendChild(foot);
    }
  }

  var KEEP_REASONS = {
    in_progress: "ya fue aprobado, asignado o vinculado al CRM",
    reviewed: "ya fue revisado y rechazado",
    whatsapp: "tiene actividad de WhatsApp",
    do_not_contact: "tiene «No contactar» registrado",
  };

  // Two steps: the server reports what it would remove, then the person confirms.
  function openUndo(id) {
    var g = state.groups.filter(function (x) { return x.id === id; })[0] || {};
    var body = modal("sw-undo-modal", "Deshacer importación");
    body.innerHTML = '<p class="sw-sub">Revisando el lote…</p>';
    call("batch-undo", "POST", { id: id, confirm: false }).then(function (res) {
      if (!res.ok) { body.innerHTML = '<p class="sw-err">' + esc(errText(res)) + "</p>"; return; }
      var plan = res.data.plan;
      var keep = plan.keep || [];
      body.innerHTML =
        "<p><strong>" + esc(plan.name || g.name || "") + "</strong></p>" +
        (plan.removable
          ? "<p>Se eliminarán <b>" + plural(plan.removable, "prospecto", "prospectos") + "</b> que entraron con este archivo y nadie ha trabajado todavía. Los negocios que ya existían antes de esta importación no se tocan.</p>"
          : "<p>No hay nada que eliminar: todos los prospectos de este lote ya tienen trabajo.</p>") +
        (keep.length
          ? '<h4 class="sw-h4">Se conservan ' + keep.length + "</h4><ul class=\"sw-list\">" + keep.map(function (k) { return "<li>" + esc(k.name) + ' <span class="sw-sub">· ' + esc(KEEP_REASONS[k.reason] || k.reason) + "</span></li>"; }).join("") + "</ul>"
          : "") +
        (plan.removable ? '<p class="sw-warn">Esta acción no se puede deshacer. Quedará registrada en la auditoría.</p>' : "") +
        '<div class="admin-btn-row">' +
          '<button type="button" class="admin-btn admin-btn--ghost" id="sw-undo-cancel">Cancelar</button>' +
          (plan.removable ? '<button type="button" class="admin-btn mg-btn-danger" id="sw-undo-go">Eliminar ' + plural(plan.removable, "prospecto", "prospectos") + "</button>" : "") +
        "</div>";
      body.querySelector("#sw-undo-cancel").addEventListener("click", function () { document.getElementById("sw-undo-modal").hidden = true; });
      var go = body.querySelector("#sw-undo-go");
      if (go) go.addEventListener("click", function () {
        go.disabled = true;
        call("batch-undo", "POST", { id: id, confirm: true }).then(function (r2) {
          if (!r2.ok) { go.disabled = false; toast(errText(r2), "error"); return; }
          document.getElementById("sw-undo-modal").hidden = true;
          toast(plural(r2.data.removed, "prospecto eliminado", "prospectos eliminados") + (r2.data.kept ? " · " + r2.data.kept + " conservados" : " · lote eliminado"), "success");
          delete state.batchItems[id];
          if (r2.data.batchDeleted) delete state.openBatches[id];
          loadAstra();
        });
      });
    });
  }

  function toggleBatch(id) {
    state.openBatches[id] = !state.openBatches[id];
    if (state.openBatches[id] && !state.batchItems[id]) fetchBatch(id);
    renderGroups();
  }

  // Reloads one batch: its prospects and its live counts.
  function fetchBatch(id) {
    return call("batch", null, null, "id=" + encodeURIComponent(id)).then(function (res) {
      if (!res.ok) {
        if (res.status === 404) { state.groups = state.groups.filter(function (g) { return g.id !== id; }); delete state.openBatches[id]; }
        else toast(errText(res), "error");
        renderGroups();
        return;
      }
      state.batchItems[id] = res.data.prospects || [];
      for (var i = 0; i < state.groups.length; i++) if (state.groups[i].id === res.data.batch.id) state.groups[i] = res.data.batch;
      renderGroups();
    });
  }

  function groupIdFor(p) {
    for (var id in state.batchItems) {
      var items = state.batchItems[id] || [];
      for (var i = 0; i < items.length; i++) if (items[i].id === p.id) return id;
    }
    var known = state.groups.some(function (g) { return g.id === p.batchId; });
    return known ? p.batchId : null;
  }

  /* ------------------------------ Import ------------------------------- */
  var TEMPLATE_HEADER = ["business_name", "category", "location", "website", "phone", "email", "instagram", "whatsapp", "sources", "opportunities", "findings", "score", "message"];
  function downloadTemplate() {
    var example = ["Nombre verificado del negocio", "Restaurante", "Bávaro, Punta Cana", "https://ejemplo.com", "+1 809 555 0000", "info@ejemplo.com", "@usuario", "https://wa.me/18095550000", "https://ejemplo.com/contacto | https://www.instagram.com/usuario/", "Sin reservas online | Web lenta en móvil", "Resumen de la investigación", "80", "Nota interna: el CRM no envía este texto"];
    var csv = TEMPLATE_HEADER.join(",") + "\n" + example.map(function (v) { return '"' + v.replace(/"/g, '""') + '"'; }).join(",") + "\n";
    var blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "astra-plantilla.csv";
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  function openImport() {
    state.importValidated = null;
    var body = modal("sw-import-modal", "Importar investigación de Astra", true);
    body.innerHTML =
      '<p class="admin-hint">CSV o JSON con los negocios que Astra investigó. Cada fila se valida, el teléfono se pasa a formato internacional y se buscan duplicados por nombre, dominio web, teléfono y email, en Astra y en el CRM. Todo entra como <b>Pendiente de aprobación</b>. El mensaje del archivo se guarda como nota interna; el borrador para enviar es la presentación de Mvrtin Grow®.</p>' +
      '<div class="admin-field"><label for="sw-file">Archivo (.csv o .json)</label><input type="file" id="sw-file" accept=".csv,.json,text/csv,application/json" /></div>' +
      '<div class="admin-field"><label for="sw-paste">O pega el contenido</label><textarea id="sw-paste" rows="6" placeholder="business_name,category,location,…"></textarea></div>' +
      '<div class="admin-field"><label for="sw-batch-name">Nombre del lote</label><input type="text" id="sw-batch-name" maxlength="120" placeholder="Astra · Punta Cana · 50 negocios" /></div>' +
      '<div class="admin-btn-row"><button type="button" class="admin-btn admin-btn--ghost" id="sw-validate">Validar</button><button type="button" class="admin-btn" id="sw-do-import" disabled>Importar</button></div>' +
      '<div id="sw-import-report"></div>';
    var fileName = "";
    body.querySelector("#sw-file").addEventListener("change", function (e) {
      var f = e.target.files && e.target.files[0];
      if (!f) return;
      if (f.size > 2 * 1024 * 1024) { toast("El archivo supera 2 MB.", "error"); return; }
      fileName = f.name;
      f.text().then(function (t) { body.querySelector("#sw-paste").value = t; state.importValidated = null; body.querySelector("#sw-do-import").disabled = true; });
    });
    body.querySelector("#sw-paste").addEventListener("input", function () { state.importValidated = null; body.querySelector("#sw-do-import").disabled = true; });
    function payload(dry) {
      var text = body.querySelector("#sw-paste").value;
      return { text: text, filename: fileName, batchName: body.querySelector("#sw-batch-name").value, dryRun: dry, format: /\.json$/i.test(fileName) ? "json" : /\.csv$/i.test(fileName) ? "csv" : undefined };
    }
    body.querySelector("#sw-validate").addEventListener("click", function () {
      var btn = this;
      btn.disabled = true;
      call("import", "POST", payload(true)).then(function (res) {
        btn.disabled = false;
        if (!res.ok) { toast(errText(res), "error"); return; }
        state.importValidated = res.data;
        renderReport(body.querySelector("#sw-import-report"), res.data);
        var n = res.data.counts.imported;
        var imp = body.querySelector("#sw-do-import");
        imp.disabled = n === 0;
        imp.textContent = n ? "Importar " + n + " negocio" + (n === 1 ? "" : "s") : "Nada que importar";
      });
    });
    body.querySelector("#sw-do-import").addEventListener("click", function () {
      var btn = this;
      btn.disabled = true;
      call("import", "POST", payload(false)).then(function (res) {
        if (!res.ok) { btn.disabled = false; toast(errText(res), "error"); return; }
        renderReport(body.querySelector("#sw-import-report"), res.data);
        toast(res.data.counts.imported + " prospectos importados como pendientes de aprobación.", "success");
        btn.textContent = "Importado";
        if (res.data.batch) state.openBatches[res.data.batch.id] = true;
        setAstraView("batches");
        loadAstra().then(function () { if (res.data.batch) fetchBatch(res.data.batch.id); });
      });
    });
  }

  function renderReport(box, d) {
    var STATUS = { ready: "Listo", imported: "Importado", duplicate: "Duplicado", invalid: "Con errores" };
    box.innerHTML =
      '<div class="sw-report-sum">' +
        "<span><b>" + d.counts.total + "</b> filas</span><span><b>" + d.counts.imported + "</b> " + (d.dryRun ? "listas" : "importadas") + "</span>" +
        "<span><b>" + d.counts.duplicates + "</b> duplicadas</span><span><b>" + d.counts.invalid + "</b> con errores</span></div>" +
      (d.ignoredColumns && d.ignoredColumns.length ? '<p class="sw-warn">Columnas no reconocidas, no se importan: ' + esc(d.ignoredColumns.join(", ")) + "</p>" : "") +
      '<div class="admin-table-wrap sw-report"><table class="admin-table"><thead><tr><th>#</th><th>Negocio</th><th>WhatsApp</th><th>Punt.</th><th>Resultado</th></tr></thead><tbody>' +
      d.report.map(function (l) {
        var notes = (l.errors || []).map(function (e) { return '<div class="sw-err">' + esc(e) + "</div>"; }).join("") +
          (l.warnings || []).map(function (w) { return '<div class="sw-warn">' + esc(w) + "</div>"; }).join("");
        return "<tr><td>" + l.row + "</td><td>" + esc(l.name) + notes + "</td><td>" + esc(phoneFmt(l.waNumber)) + "</td><td>" + scoreChip(l.score) + '</td><td><span class="sw-res sw-res--' + esc(l.status) + '">' + esc(STATUS[l.status] || l.status) + "</span></td></tr>";
      }).join("") + "</tbody></table></div>";
  }

  /* ------------------------------ Audit -------------------------------- */
  var ACTIONS = {
    imported: "Importado", approved: "Aprobado", rejected: "Rechazado", assigned: "Asignado", reassigned: "Reasignado",
    draft_edited: "Borrador editado", chat_opened: "WhatsApp abierto (no confirma envío)", marked_contacted: "Marcado como contactado (manual)",
    contacted_verified: "Contacto verificado por WhatsApp", stage_changed: "Etapa cambiada", authorization_set: "Autorización registrada",
    authorization_revoked: "Autorización retirada", do_not_contact_set: "Marcado «No contactar»", do_not_contact_cleared: "Quitado «No contactar»",
    classified: "Respuesta clasificada", classification_corrected: "Clasificación corregida",
    import_undone: "Eliminado al deshacer la importación",
  };
  ACTIONS.pipeline_linked = "Vinculado al Pipeline";
  function auditLine(a) {
    var d = a.data || {};
    var extra = "";
    if (a.action === "stage_changed") extra = stageLabel(d.from) + " → " + stageLabel(d.to) + (d.auto ? " (automático)" : "") + (d.note ? ". " + d.note : "");
    else if (a.action === "assigned" || a.action === "reassigned") extra = (d.from ? d.from + " → " : "") + d.to;
    else if (a.action === "approved") extra = (state.bases.filter(function (b) { return b.id === d.basis; })[0] || {}).label || "";
    else if (a.action === "rejected") extra = d.reason || "";
    else if (a.action === "classified" || a.action === "classification_corrected") extra = d.label + (d.source ? " · " + d.source : "");
    else if (a.action === "marked_contacted") extra = d.note || "";
    else if (a.action === "import_undone") extra = d.batchName || "";
    if (d.simulated) extra += " (simulación)";
    return '<li><div><b>' + esc(ACTIONS[a.action] || a.action) + "</b>" + (extra ? " · " + esc(extra) : "") + "</div><small>" + esc(fmtDateTime(a.at) + " · " + a.by) + "</small></li>";
  }
  function openAudit() {
    var body = modal("sw-audit-modal", "Auditoría de prospección", true);
    body.innerHTML = '<p class="admin-hint">Últimas acciones manuales y automáticas sobre prospectos de Astra.</p><ol class="admin-crm-timeline sw-audit" id="sw-audit-list"><li>Cargando…</li></ol>';
    call("audit").then(function (res) {
      var ol = body.querySelector("#sw-audit-list");
      if (!res.ok) { ol.innerHTML = "<li>" + esc(errText(res)) + "</li>"; return; }
      ol.innerHTML = res.data.audit.map(function (a) { return auditLine(a).replace("<li>", "<li><div class=\"sw-audit-biz\">" + esc(a.business) + "</div>"); }).join("") || "<li>Sin acciones.</li>";
    });
  }

  /* ----------------------------- Prospect ------------------------------ */
  // keepText: a refresh after an action keeps message text typed but not saved.
  function openProspect(id, keepText) {
    var box = document.querySelector("#sw-prospect-modal #sw-draft");
    var typed = keepText && state.openProspectId === id && box && box.value !== box.defaultValue ? box.value : null;
    state.openProspectId = id;
    var body = modal("sw-prospect-modal", "Prospecto", true);
    body.innerHTML = '<p class="admin-hint">Cargando…</p>';
    call("prospect", null, null, "id=" + encodeURIComponent(id)).then(function (res) {
      if (!res.ok) { body.innerHTML = '<p class="admin-error-text">' + esc(errText(res)) + "</p>"; return; }
      if (state.openProspectId !== id) return;
      renderProspect(body, res.data);
      var draft = body.querySelector("#sw-draft");
      if (typed !== null && draft) draft.value = typed;
    });
  }

  function replaceProspect(p) {
    for (var i = 0; i < state.prospects.length; i++) if (state.prospects[i].id === p.id) state.prospects[i] = p;
    if (!astraRoot().getAttribute("data-ready")) return;
    renderProspects();
    // Counts on the batch header follow the prospect's new stage.
    var gid = groupIdFor(p);
    if (gid) fetchBatch(gid);
  }

  // A save that finishes after the dialog was closed must not reopen it.
  function prospectIsOpen() {
    var el = document.getElementById("sw-prospect-modal");
    return Boolean(state.openProspectId && el && !el.hidden);
  }

  function act(r, method, payload, okMsg) {
    return call(r, method, payload).then(function (res) {
      if (!res.ok) {
        var conflict = res.data && res.data.error === "version_conflict";
        toast(conflict && r === "draft" ? "Alguien cambió este prospecto. Tu texto sigue en el cuadro, sin guardar." : errText(res), "error");
        if (conflict && prospectIsOpen()) openProspect(state.openProspectId, true);
        return null;
      }
      if (res.data.prospect) { replaceProspect(res.data.prospect); }
      if (okMsg) toast(okMsg, "success");
      if (prospectIsOpen() && res.data.prospect) openProspect(state.openProspectId, r !== "draft");
      return res.data;
    });
  }

  function renderProspect(body, d) {
    var p = d.prospect;
    var b = p.business || {};
    var mgr = isManager();
    document.querySelector("#sw-prospect-modal .admin-modal__title").textContent = b.name;
    var linkItems = [];
    if (b.website) linkItems.push('<a href="' + esc(safeUrl(b.website)) + '" target="_blank" rel="noopener noreferrer">' + esc(b.domain || b.website) + "</a>");
    if (b.instagram) linkItems.push('<a href="' + esc(safeUrl(b.instagram)) + '" target="_blank" rel="noopener noreferrer">Instagram</a>');
    if (b.whatsappUrl) linkItems.push('<a href="' + esc(safeUrl(b.whatsappUrl)) + '" target="_blank" rel="noopener noreferrer">Enlace de WhatsApp publicado</a>');
    var basis = p.authorization ? (state.bases.filter(function (x) { return x.id === p.authorization.basis; })[0] || {}).label : null;

    var html =
      '<div class="sw-p-head">' + stagePill(p.stage, p.stageLabel) + scoreChip(p.score) +
        (p.interestFlag ? '<span class="sw-flag-pill">Interés detectado</span>' : "") +
        (p.doNotContact ? '<span class="sw-dnc">No contactar</span>' : "") +
        '<span class="sw-sub">Responsable: <b>' + esc(p.owner || "sin asignar") + "</b></span></div>" +

      '<div class="sw-p-grid">' +
      '<section class="sw-p-col">' +
        '<h3 class="sw-h">Investigación de Astra</h3>' +
        '<dl class="sw-dl">' +
          "<dt>Categoría</dt><dd>" + esc(b.category || "—") + "</dd>" +
          "<dt>Ubicación</dt><dd>" + esc(b.location || "—") + "</dd>" +
          "<dt>WhatsApp</dt><dd>" + (p.waNumber ? esc(phoneFmt(p.waNumber)) + ' <span class="sw-sub">(' + (p.waNumberSource === "whatsapp_link" ? "de su enlace de WhatsApp" : "de su teléfono público") + ")</span>" : "Sin número") + "</dd>" +
          "<dt>Teléfono</dt><dd>" + esc(b.phone ? phoneFmt(b.phone) : "—") + "</dd>" +
          "<dt>Email</dt><dd>" + esc(b.email || "—") + "</dd>" +
          "<dt>Enlaces</dt><dd>" + (linkItems.join(" · ") || "—") + "</dd>" +
        "</dl>" +
        (p.opportunities && p.opportunities.length ? '<h4 class="sw-h4">Oportunidades de mejora digital</h4><ul class="sw-list">' + p.opportunities.map(function (o) { return "<li>" + esc(o) + "</li>"; }).join("") + "</ul>" : "") +
        (p.findings ? '<h4 class="sw-h4">Hallazgos</h4><p class="sw-pre">' + esc(p.findings) + "</p>" : "") +
        (p.importedMessage ? '<h4 class="sw-h4">Mensaje del archivo (uso interno, no enviar)</h4><p class="sw-pre">' + esc(p.importedMessage) + "</p>" : "") +
        '<h4 class="sw-h4">Fuentes</h4><ul class="sw-list sw-sources">' + (p.sources || []).map(function (s) { return '<li><a href="' + esc(safeUrl(s)) + '" target="_blank" rel="noopener noreferrer">' + esc(s) + "</a></li>"; }).join("") + "</ul>" +
      "</section>" +

      '<section class="sw-p-col">';

    if (mgr && (p.stage === "pending_approval" || p.stage === "rejected")) {
      html +=
        '<div class="sw-box"><h3 class="sw-h">Revisión</h3>' +
        '<div class="admin-field"><label for="sw-basis">Base de autorización para contactar</label><select id="sw-basis"><option value="">Elige…</option>' +
          state.bases.map(function (x) { return '<option value="' + esc(x.id) + '">' + esc(x.label) + "</option>"; }).join("") + "</select></div>" +
        '<div class="admin-field"><label for="sw-basis-note">Nota (dónde se verificó)</label><input id="sw-basis-note" maxlength="300" placeholder="Número publicado en su web y en Instagram" /></div>' +
        '<div class="admin-btn-row"><button type="button" class="admin-btn" id="sw-approve">Aprobar</button></div>' +
        '<div class="admin-field"><label for="sw-reject-reason">Motivo de rechazo</label><input id="sw-reject-reason" maxlength="300" /></div>' +
        '<div class="admin-btn-row"><button type="button" class="admin-btn admin-btn--ghost mg-btn-danger" id="sw-reject">Rechazar</button></div>' +
        (p.review && p.review.decision === "rejected" ? '<p class="admin-hint">Rechazado por ' + esc(p.review.by) + ": " + esc(p.review.reason || "sin motivo") + "</p>" : "") +
        "</div>";
    }

    if (mgr && p.stage !== "pending_approval" && p.stage !== "rejected") {
      html +=
        '<div class="sw-box"><h3 class="sw-h">Asignación</h3>' +
        '<div class="sw-inline"><select id="sw-assign-owner"><option value="">Elige vendedor…</option>' +
          state.owners.map(function (u) { return '<option value="' + esc(u) + '"' + (u === p.owner ? " selected" : "") + ">" + esc(u) + "</option>"; }).join("") + "</select>" +
        '<button type="button" class="admin-btn admin-btn--ghost" id="sw-assign">' + (p.owner ? "Reasignar" : "Asignar") + "</button></div>" +
        '<p class="admin-hint">La primera asignación crea el contacto en el CRM y una tarea de primer contacto en Seguimientos.</p>' +
        "</div>";
    }

    if (p.stage !== "pending_approval" && p.stage !== "rejected") {
      var canMark = p.stage === "assigned" || p.stage === "contact_pending";
      html +=
        '<div class="sw-box sw-box--wa"><h3 class="sw-h">Primer contacto por WhatsApp</h3>' +
        '<div class="admin-field"><label for="sw-draft">Mensaje (revísalo y edítalo antes de abrir WhatsApp)</label><textarea id="sw-draft" rows="10" maxlength="1000">' + esc(p.draft || "") + "</textarea></div>" +
        '<div class="admin-btn-row">' +
          '<button type="button" class="admin-btn sw-wa-btn" id="sw-chat"' + (p.canContact ? "" : " disabled") + ">Contactar por WhatsApp</button>" +
          '<button type="button" class="admin-btn admin-btn--ghost" id="sw-save-draft">Guardar borrador</button>' +
        "</div>" +
        (p.canContact ? "" : '<p class="sw-blocked">' + esc(BLOCK_REASONS[p.contactBlockedReason] || "No disponible.") + "</p>") +
        '<p class="admin-hint">Se abre WhatsApp (la app en el móvil; Web o Desktop en la computadora) con el chat y el texto escritos. No hace falta guardar el contacto. El envío lo haces tú en WhatsApp; abrirlo no cuenta como enviado.</p>' +
        (canMark ? '<div class="sw-inline"><input id="sw-contacted-note" maxlength="300" placeholder="Nota opcional" /><button type="button" class="admin-btn admin-btn--ghost" id="sw-contacted">Marcar como contactado</button></div>' : "") +
        (p.contactedAt ? '<p class="admin-hint">Contactado ' + esc(fmtDateTime(p.contactedAt)) + " · " + (p.contactedVia === "manual" ? "registro manual" : p.contactedVia === "api_echo" ? "verificado por WhatsApp" : "simulación de Preview") + "</p>" : "") +
        (p.pipeline && p.pipeline.oppId ? '<p class="admin-hint">Pipeline: ' + esc(OPP_STAGE_LABELS[p.pipeline.stage] || "oportunidad") + ' · <a href="#/pipeline/' + esc(p.pipeline.oppId) + '" class="sw-opp-link">Ver oportunidad</a></p>' : "") +
        (p.chatOpenedAt && !p.contactedAt ? '<p class="admin-hint">WhatsApp abierto ' + esc(fmtDateTime(p.chatOpenedAt)) + ". Falta confirmar el envío.</p>" : "") +
        "</div>";

      html +=
        '<div class="sw-box"><h3 class="sw-h">Estado</h3>' +
        '<div class="sw-inline"><select id="sw-stage-set">' + (state.manualStages.indexOf(p.stage) === -1 ? '<option value="" selected disabled>Elige…</option>' : "") + state.manualStages.map(function (s) { return '<option value="' + esc(s) + '"' + (s === p.stage ? " selected" : "") + ">" + esc(stageLabel(s)) + "</option>"; }).join("") + "</select>" +
        '<input id="sw-stage-note" maxlength="300" placeholder="Nota" /><button type="button" class="admin-btn admin-btn--ghost" id="sw-stage-save">Guardar</button></div>' +
        (p.classification ? '<p class="admin-hint">Última clasificación: <b>' + esc(p.classification.label) + "</b> (" + esc(p.classification.source === "ai" ? "IA" : p.classification.source === "manual" ? "corregida a mano" : "reglas") + ")" + (p.classification.reason ? ". " + esc(p.classification.reason) : "") + "</p>" : "") +
        '<p class="admin-hint">Autorización: ' + (basis ? "<b>" + esc(basis) + "</b>" + (p.authorization.note ? " · " + esc(p.authorization.note) : "") + " · " + esc(p.authorization.by) : "<b>sin registrar</b>") + "</p>" +
        (mgr ? '<div class="sw-inline"><select id="sw-auth-basis"><option value="">Sin autorización</option>' + state.bases.map(function (x) { return '<option value="' + esc(x.id) + '"' + (p.authorization && p.authorization.basis === x.id ? " selected" : "") + ">" + esc(x.label) + "</option>"; }).join("") + '</select><button type="button" class="admin-btn admin-btn--ghost" id="sw-auth-save">Actualizar</button></div>' : "") +
        '<div class="admin-btn-row">' + (p.doNotContact ? (mgr ? '<button type="button" class="admin-btn admin-btn--ghost" id="sw-dnc-off">Quitar «No contactar»</button>' : "") : '<button type="button" class="admin-btn admin-btn--ghost mg-btn-danger" id="sw-dnc-on">Marcar «No contactar»</button>') + "</div>" +
        "</div>";

      if (d.conversationId) {
        html += '<div class="sw-box"><h3 class="sw-h">Conversación</h3><p class="admin-hint">Mensajes sincronizados desde WhatsApp para este número.</p><a class="admin-btn admin-btn--ghost" href="#/inbox/' + esc(d.conversationId) + '" id="sw-go-conv">Abrir en la bandeja de WhatsApp</a></div>';
      }

      if (mgr && state.wa && state.wa.simulationAllowed && p.waNumber) {
        html += '<div class="sw-box sw-box--sim"><h3 class="sw-h">Simulación (solo Preview)</h3>' +
          '<p class="admin-hint">Pasa por el mismo código que un webhook real de Meta y queda marcada como simulación. No envía nada.</p>' +
          '<div class="admin-field"><input id="sw-sim-text" maxlength="1000" placeholder="Texto del mensaje" value="Hola, me interesa. ¿Cuánto cuesta?" /></div>' +
          '<div class="admin-btn-row"><button type="button" class="admin-btn admin-btn--ghost" id="sw-sim-in">Simular respuesta del prospecto</button><button type="button" class="admin-btn admin-btn--ghost" id="sw-sim-echo">Simular envío desde la app</button></div></div>';
      }
    }

    html += '</section></div><div id="sw-agents" hidden></div>' +
      '<h3 class="sw-h">Historial</h3><ol class="admin-crm-timeline sw-audit">' + (d.history || []).map(auditLine).join("") + "</ol>";
    body.innerHTML = html;
    if (window.MGAgents) window.MGAgents.lead(body.querySelector("#sw-agents"), "prospect=" + encodeURIComponent(p.id));

    function on(id, fn) { var el = body.querySelector("#" + id); if (el) el.addEventListener("click", fn); }
    on("sw-approve", function () {
      act("review", "POST", { id: p.id, version: p.version, decision: "approve", basis: body.querySelector("#sw-basis").value, note: body.querySelector("#sw-basis-note").value }, "Prospecto aprobado.");
    });
    on("sw-reject", function () {
      act("review", "POST", { id: p.id, version: p.version, decision: "reject", reason: body.querySelector("#sw-reject-reason").value }, "Prospecto rechazado.");
    });
    on("sw-assign", function () {
      act("assign", "POST", { id: p.id, version: p.version, owner: body.querySelector("#sw-assign-owner").value }, "Asignado. Se creó la tarea de primer contacto.");
    });
    on("sw-save-draft", function () {
      act("draft", "PATCH", { id: p.id, version: p.version, draft: body.querySelector("#sw-draft").value }, "Borrador guardado.");
    });
    on("sw-chat", function () {
      var btn = this;
      btn.disabled = true;
      // Open the tab inside the click so the browser doesn't block it.
      var w = window.open("about:blank", "_blank");
      if (w) w.opener = null;
      call("chat", "POST", { id: p.id, version: p.version, text: body.querySelector("#sw-draft").value }).then(function (res) {
        if (!res.ok) { btn.disabled = false; if (w) w.close(); toast(errText(res), "error"); return; }
        if (w) w.location.href = res.data.url; else window.location.href = res.data.url;
        replaceProspect(res.data.prospect);
        toast("WhatsApp abierto. Cuando lo envíes, márcalo como contactado.", "success");
        if (prospectIsOpen() && state.openProspectId === p.id) openProspect(p.id, true);
      });
    });
    on("sw-contacted", function () {
      act("contacted", "POST", { id: p.id, version: p.version, note: body.querySelector("#sw-contacted-note").value }, PIPELINE_OK);
    });
    on("sw-stage-save", function () {
      if (!body.querySelector("#sw-stage-set").value) { toast("Elige un estado.", "error"); return; }
      act("stage", "PATCH", { id: p.id, version: p.version, stage: body.querySelector("#sw-stage-set").value, note: body.querySelector("#sw-stage-note").value }, "Etapa actualizada.").then(function (d) {
        if (d && d.pipeline && !d.pipeline.repeated) toast(PIPELINE_OK, "success");
      });
    });
    on("sw-auth-save", function () {
      act("authorization", "PATCH", { id: p.id, version: p.version, basis: body.querySelector("#sw-auth-basis").value || null }, "Autorización actualizada.");
    });
    on("sw-dnc-on", function () {
      var reason = window.prompt("Motivo (por ejemplo, pidió no ser contactado):", "");
      if (reason === null) return;
      act("authorization", "PATCH", { id: p.id, version: p.version, doNotContact: true, reason: reason }, "Marcado «No contactar».");
    });
    on("sw-dnc-off", function () {
      act("authorization", "PATCH", { id: p.id, version: p.version, doNotContact: false }, "Se quitó «No contactar».");
    });
    on("sw-go-conv", function () { document.getElementById("sw-prospect-modal").hidden = true; });
    var oppLink = body.querySelector(".sw-opp-link");
    if (oppLink) oppLink.addEventListener("click", function () { document.getElementById("sw-prospect-modal").hidden = true; });
    function simulate(kind) {
      call("simulate", "POST", { prospectId: p.id, kind: kind, text: body.querySelector("#sw-sim-text").value }).then(function (res) {
        if (!res.ok) { toast(errText(res), "error"); return; }
        toast(kind === "echo" ? "Envío simulado registrado." : "Respuesta simulada recibida.", "success");
        refreshBadges();
        loadAstra(p.id);
      });
    }
    on("sw-sim-in", function () { simulate("message"); });
    on("sw-sim-echo", function () { simulate("echo"); });
  }

  /* =============================== INBOX =============================== */
  function inboxRoot() { return document.getElementById("view-inbox"); }

  function renderInboxShell() {
    var root = inboxRoot();
    if (root.getAttribute("data-ready")) return;
    root.setAttribute("data-ready", "1");
    root.innerHTML =
      '<div class="sw-banner admin-card" id="sw-wa-banner" hidden></div>' +
      '<section class="sw-inbox admin-card" id="sw-inbox">' +
        '<aside class="sw-inbox__list">' +
          '<div class="sw-inbox__tools"><input type="search" id="sw-conv-q" placeholder="Buscar conversación…" />' +
          '<label class="sw-check"><input type="checkbox" id="sw-unread-only" /> No leídos</label></div>' +
          '<div id="sw-conv-list" class="sw-conv-list" role="list"></div>' +
          '<p class="admin-empty" id="sw-conv-empty" hidden>Aún no hay conversaciones.</p>' +
        "</aside>" +
        '<div class="sw-inbox__thread" id="sw-thread"><div class="sw-thread-empty">Elige una conversación.</div></div>' +
      "</section>";
    var t = null;
    root.querySelector("#sw-conv-q").addEventListener("input", function (e) {
      state.convQ = e.target.value;
      clearTimeout(t);
      t = setTimeout(loadConversations, 250);
    });
    root.querySelector("#sw-unread-only").addEventListener("change", function (e) { state.unreadOnly = e.target.checked; loadConversations(); });
  }

  function loadInbox(convId) {
    renderInboxShell();
    loadConversations().then(function () {
      if (convId) openConversation(convId);
      else if (state.openConv) openConversation(state.openConv.conversation.id, true);
    });
    clearInterval(pollTimer);
    pollTimer = setInterval(function () {
      if (document.hidden || inboxRoot().hidden) return;
      loadConversations();
      if (state.openConv) openConversation(state.openConv.conversation.id, true);
    }, 20000);
  }

  function loadConversations() {
    var qs = "q=" + encodeURIComponent(state.convQ) + (state.unreadOnly ? "&unread=1" : "");
    return call("conversations", null, null, qs).then(function (res) {
      if (!res.ok) { toast(errText(res), "error"); return; }
      state.convs = res.data.conversations || [];
      state.labels = res.data.labels || [];
      state.wa = res.data.whatsapp || state.wa;
      state.waState = res.data.wa || null;
      renderBanner();
      renderConvList();
    });
  }

  function renderBanner() {
    var el = inboxRoot().querySelector("#sw-wa-banner");
    var wa = state.wa;
    if (!wa) { el.hidden = true; return; }
    var parts = [];
    if (!wa.webhookReady) parts.push("<b>WhatsApp aún no está conectado.</b> Esta bandeja se llenará cuando el número corporativo" + (wa.salesNumber ? " " + esc(wa.salesNumber) : "") + " se conecte con Coexistence y Meta envíe los mensajes al webhook. Hasta entonces no hay mensajes reales.");
    if (wa.sendBlockedReason === "preview") parts.push("Este es el entorno <b>Preview</b>: responder desde el CRM está bloqueado y los mensajes de prueba se marcan como simulación.");
    else if (wa.sendBlockedReason) parts.push("Responder desde el CRM está desactivado. Responde desde la app WhatsApp Business.");
    var ws = state.waState;
    if (ws && ws.connection) parts.push("<b>Último aviso de Meta sobre el número:</b> " + esc(ws.connection.event || "actualización") + (ws.connection.reason ? " (" + esc(ws.connection.reason) + ")" : "") + " · " + esc(new Date(ws.connection.at).toLocaleString("es-DO")) + ". Si se desconectó, abre la app WhatsApp Business en el teléfono principal.");
    if (ws && ws.sync && ws.sync.historyDeclined) parts.push("En la conexión se eligió no compartir el historial de chats. Solo aparecen mensajes nuevos.");
    var syncBtns = "";
    if (wa.syncAvailable && user && user.role === "owner" && ws) {
      ["contacts", "history"].forEach(function (k) {
        var done = ws.sync && ws.sync[k];
        syncBtns += done
          ? '<span class="sw-muted">' + (k === "contacts" ? "Contactos" : "Historial") + " pedido el " + esc(new Date(done.requestedAt).toLocaleString("es-DO")) + ".</span> "
          : '<button type="button" class="admin-btn admin-btn--ghost admin-btn--xs" data-wa-sync="' + k + '">' + (k === "contacts" ? "Sincronizar contactos" : "Sincronizar historial (180 días)") + "</button> ";
      });
      if (!(ws.sync && ws.sync.contacts && ws.sync.history)) parts.push("Sincronización inicial de Coexistence. Meta la permite una sola vez y en las 24 horas siguientes a la conexión: " + syncBtns);
    }
    el.innerHTML = parts.map(function (x) { return "<p>" + x + "</p>"; }).join("");
    el.hidden = parts.length === 0;
    Array.prototype.forEach.call(el.querySelectorAll("[data-wa-sync]"), function (b) {
      b.addEventListener("click", function () {
        var kind = b.getAttribute("data-wa-sync");
        if (!window.confirm("Meta permite esta sincronización una sola vez por conexión. ¿Pedirla ahora?")) return;
        b.disabled = true;
        call("wa-sync", "POST", { kind: kind }).then(function (r) {
          if (r.ok) { toast("Sincronización pedida. Los datos llegarán por el webhook.", "success"); loadConversations(); }
          else { b.disabled = false; toast(errText(r), "error"); }
        });
      });
    });
  }

  function convName(c) { return c.business || c.profileName || phoneFmt(c.phone); }

  function renderConvList() {
    var box = inboxRoot().querySelector("#sw-conv-list");
    box.innerHTML = "";
    state.convs.forEach(function (c) {
      var b = document.createElement("button");
      b.type = "button";
      b.setAttribute("role", "listitem");
      b.className = "sw-conv" + (c.unread ? " is-unread" : "") + (state.openConv && state.openConv.conversation.id === c.id ? " is-active" : "");
      b.innerHTML =
        '<div class="sw-conv__top"><span class="sw-conv__name">' + esc(convName(c)) + "</span><span class=\"sw-conv__time\">" + esc(fmtShort(c.lastAt)) + "</span></div>" +
        '<div class="sw-conv__mid"><span class="sw-conv__preview">' + (c.lastDirection === "out" ? "Tú: " : "") + esc(c.lastPreview) + "</span>" + (c.unread ? '<em class="sw-badge">' + c.unread + "</em>" : "") + "</div>" +
        '<div class="sw-conv__meta">' + (c.prospect ? stagePill(c.prospect.stage, c.prospect.stageLabel) : '<span class="sw-sub">Sin prospecto</span>') +
          (c.prospect && c.prospect.interestFlag ? '<span class="sw-flag-pill">Interés</span>' : "") +
          (c.owner ? '<span class="sw-sub">' + esc(c.owner) + "</span>" : "") +
          (c.hasSimulated ? '<span class="sw-origin sw-origin--warn">Simulación</span>' : "") + "</div>";
      b.addEventListener("click", function () { openConversation(c.id); });
      box.appendChild(b);
    });
    inboxRoot().querySelector("#sw-conv-empty").hidden = state.convs.length > 0;
  }

  function openConversation(id, silent) {
    return call("conversation", null, null, "id=" + encodeURIComponent(id)).then(function (res) {
      if (!res.ok) { if (!silent) toast(errText(res), "error"); return; }
      var prevCount = state.openConv && state.openConv.conversation.id === id ? state.openConv.messages.length : -1;
      state.openConv = res.data;
      inboxRoot().querySelector("#sw-inbox").classList.add("has-thread");
      var hash = "#/inbox/" + id;
      if (window.location.hash !== hash) history.replaceState(null, "", hash);
      renderThread(prevCount !== res.data.messages.length);
      if (res.data.conversation.unread) {
        call("read", "POST", { id: id }).then(function () { loadConversations(); refreshBadges(); });
      } else renderConvList();
    });
  }

  function renderThread(scroll) {
    var d = state.openConv;
    var c = d.conversation;
    var p = d.prospect;
    var wa = state.wa || {};
    var el = inboxRoot().querySelector("#sw-thread");
    var keepDraft = el.querySelector("#sw-reply") ? el.querySelector("#sw-reply").value : "";
    var canReply = wa.canSend && c.windowOpen && !(p && p.doNotContact);
    var replyHint = !wa.canSend
      ? (wa.sendBlockedReason === "preview" ? "Responder desde el CRM está bloqueado en Preview." : "Responder desde el CRM está desactivado. Usa la app WhatsApp Business.")
      : !c.windowOpen ? "Pasaron más de 24 horas desde su último mensaje. WhatsApp solo permite reabrir con una plantilla aprobada: responde desde la app." : "";
    el.innerHTML =
      '<header class="sw-thread__head">' +
        '<button type="button" class="admin-btn admin-btn--ghost admin-btn--xs sw-back" id="sw-back">← Conversaciones</button>' +
        '<div class="sw-thread__who"><strong>' + esc(convName(c)) + "</strong>" +
          '<span class="sw-sub">' + esc(phoneFmt(c.phone)) + (c.profileName && c.profileName !== convName(c) ? " · " + esc(c.profileName) : "") + (c.owner ? " · Responsable: " + esc(c.owner) : " · Sin responsable") + "</span></div>" +
        '<div class="sw-thread__actions">' +
          (p ? stagePill(p.stage, p.stageLabel) + scoreChip(p.score) + '<a class="admin-btn admin-btn--ghost admin-btn--xs" href="#/astra/' + esc(p.id) + '">Ver prospecto</a>' : "") +
          '<a class="admin-btn admin-btn--ghost admin-btn--xs" href="https://wa.me/' + esc(c.phone) + '" target="_blank" rel="noopener noreferrer">Abrir en WhatsApp</a>' +
        "</div>" +
      "</header>" +
      '<div class="sw-msgs" id="sw-msgs">' + d.messages.map(renderMsg).join("") + "</div>" +
      '<form class="sw-composer" id="sw-composer">' +
        '<textarea id="sw-reply" rows="2" maxlength="4096" placeholder="' + (canReply ? "Escribe una respuesta…" : "Responder desde el CRM no está disponible") + '"' + (canReply ? "" : " disabled") + ">" + esc(keepDraft) + "</textarea>" +
        '<button type="submit" class="admin-btn"' + (canReply ? "" : " disabled") + ">Enviar</button>" +
        (replyHint ? '<p class="sw-composer__hint">' + esc(replyHint) + "</p>" : "") +
      "</form>";
    el.querySelector("#sw-back").addEventListener("click", function () {
      inboxRoot().querySelector("#sw-inbox").classList.remove("has-thread");
      state.openConv = null;
      history.replaceState(null, "", "#/inbox");
      renderConvList();
    });
    Array.prototype.forEach.call(el.querySelectorAll("[data-cls]"), function (sel) {
      sel.addEventListener("change", function () {
        call("classification", "PATCH", { messageId: sel.getAttribute("data-cls"), label: sel.value }).then(function (res) {
          if (!res.ok) { toast(errText(res), "error"); return; }
          toast("Clasificación corregida.", "success");
          openConversation(c.id, true);
        });
      });
    });
    el.querySelector("#sw-composer").addEventListener("submit", function (e) {
      e.preventDefault();
      var ta = el.querySelector("#sw-reply");
      var text = ta.value.trim();
      if (!text) return;
      var btn = el.querySelector("#sw-composer button");
      btn.disabled = true;
      call("reply", "POST", { id: c.id, text: text }).then(function (res) {
        btn.disabled = false;
        if (!res.ok) { toast(errText(res), "error"); return; }
        ta.value = "";
        openConversation(c.id, true);
        loadConversations();
      });
    });
    if (scroll) { var box = el.querySelector("#sw-msgs"); box.scrollTop = box.scrollHeight; }
  }

  function renderMsg(m) {
    var o = ORIGIN[m.origin] || { label: m.origin, cls: "muted" };
    var body = m.text ? esc(m.text) : "";
    if (m.typeLabel) body = '<span class="sw-msg__type">[' + esc(m.typeLabel) + (m.supported ? "" : ": ábrelo en WhatsApp") + "]</span>" + (body ? " " + body : "");
    var cls = "";
    if (m.direction === "in" && m.classification) {
      cls = '<div class="sw-msg__cls"><label>Clasificación <span class="sw-sub">(' + (m.classification.source === "ai" ? "IA" : m.classification.source === "manual" ? "manual" : "reglas") + ')</span> ' +
        '<select data-cls="' + esc(m.id) + '">' + state.labels.map(function (l) { return '<option value="' + esc(l.id) + '"' + (l.id === m.classification.label ? " selected" : "") + ">" + esc(l.label) + "</option>"; }).join("") + "</select></label></div>";
    }
    return '<div class="sw-msg sw-msg--' + (m.direction === "in" ? "in" : "out") + '">' +
      '<div class="sw-msg__bubble">' + body + "</div>" +
      '<div class="sw-msg__meta"><span class="sw-origin sw-origin--' + o.cls + '">' + esc(o.label) + "</span>" +
        (m.by ? " · " + esc(m.by) : "") + " · " + esc(fmtDateTime(m.at)) +
        (m.direction === "out" && m.status ? ' · <span class="sw-tick' + (m.status === "failed" ? " sw-tick--fail" : "") + '">' + esc(STATUS_TICKS[m.status] || m.status) + "</span>" : "") + "</div>" +
      cls + "</div>";
  }

  /* =========================== NOTIFICATIONS =========================== */
  function setBadge(id, n) {
    var el = document.getElementById(id);
    if (!el) return;
    el.textContent = n > 99 ? "99+" : String(n);
    el.hidden = !n;
  }

  function refreshBadges() {
    if (!user) return;
    call("notifications").then(function (res) {
      if (!res.ok) return;
      setBadge("sw-notif-badge", res.data.unread);
      setBadge("sw-notif-badge-mobile", res.data.unread);
      setBadge("sw-inbox-badge", res.data.unreadConversations);
      if (navigator.setAppBadge) {
        try { if (res.data.unread) navigator.setAppBadge(res.data.unread); else navigator.clearAppBadge(); } catch (e) {}
      }
    });
  }

  function isIos() { return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1); }
  function isStandalone() { return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true; }
  function pushSupported() { return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window; }

  function urlB64ToUint8Array(b64) {
    var padding = "=".repeat((4 - (b64.length % 4)) % 4);
    var raw = atob((b64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  function openNotifications() {
    var body = modal("sw-notif-modal", "Notificaciones", false);
    body.innerHTML = '<div id="sw-push-box" class="sw-box"></div><div class="admin-btn-row"><button type="button" class="admin-btn admin-btn--ghost admin-btn--xs" id="sw-read-all">Marcar todo como leído</button></div><ol class="sw-notifs" id="sw-notif-list"><li>Cargando…</li></ol>';
    body.querySelector("#sw-read-all").addEventListener("click", function () {
      call("notifications-read", "POST", { ids: "all" }).then(function () { refreshBadges(); openNotifications(); });
    });
    call("notifications").then(function (res) {
      var ol = body.querySelector("#sw-notif-list");
      if (!res.ok) { ol.innerHTML = "<li>" + esc(errText(res)) + "</li>"; return; }
      ol.innerHTML = "";
      if (!res.data.items.length) ol.innerHTML = '<li class="sw-sub">Sin notificaciones.</li>';
      res.data.items.forEach(function (n) {
        var li = document.createElement("li");
        li.className = "sw-notif" + (n.read ? "" : " is-unread");
        li.innerHTML = "<button type=\"button\"><b>" + esc(n.title) + "</b><span>" + esc(n.body) + "</span><small>" + esc(fmtDateTime(n.at)) + "</small></button>";
        li.querySelector("button").addEventListener("click", function () {
          call("notifications-read", "POST", { ids: [n.id] }).then(refreshBadges);
          document.getElementById("sw-notif-modal").hidden = true;
          var hash = n.url.replace(/^\/admin\/?/, "") || "#/inbox";
          window.location.hash = hash.replace(/^#?/, "#");
        });
        ol.appendChild(li);
      });
    });
    renderPushBox(body.querySelector("#sw-push-box"));
  }

  var VAPID_PROBLEMS = {
    public_key_missing: "falta VAPID_PUBLIC_KEY",
    public_key_format: "VAPID_PUBLIC_KEY no tiene el formato correcto",
    private_key_missing: "falta VAPID_PRIVATE_KEY",
    private_key_format: "VAPID_PRIVATE_KEY no tiene el formato correcto",
    subject_missing: "falta VAPID_SUBJECT",
    subject_format: "VAPID_SUBJECT debe ser mailto:correo@dominio o una URL https",
    keys_do_not_match: "la clave pública y la privada no son del mismo par",
  };
  var PUSH_CATEGORIES = {
    sent: "Entregada al servicio push.",
    subscription_expired: "La suscripción venció y se quitó. Vuelve a activar este dispositivo.",
    subscribed_with_old_key: "Este dispositivo se activó con una clave anterior y se quitó. Pulsa «Activar notificaciones aquí».",
    vapid_rejected: "El servicio push rechazó la firma VAPID. La suscripción no corresponde a la clave actual del servidor: desactiva y vuelve a activar este dispositivo; si sigue, revisa que Preview tenga un solo par de claves.",
    vapid_rejected_locally: "El servidor no pudo firmar el envío con las claves VAPID.",
    bad_request: "El servicio push no aceptó la solicitud.",
    payload_too_large: "El aviso era demasiado grande.",
    rate_limited: "Demasiados envíos seguidos. Espera un minuto.",
    push_service_unavailable: "El servicio push no está disponible ahora. Prueba otra vez.",
    push_service_error: "El servicio push devolvió un error.",
    library_not_loaded: "El servidor no pudo cargar el módulo de envío push.",
    network_error: "El servidor no pudo conectar con el servicio push.",
    send_error: "Error al enviar.",
  };

  // Per-device result of the last test: push service host, HTTP status and
  // a plain-language category. No endpoint, key or token is ever shown.
  function showPushDiagnostic(box, p) {
    var el = box.querySelector("#sw-push-diag");
    if (!el) { el = document.createElement("div"); el.id = "sw-push-diag"; el.className = "admin-hint"; box.appendChild(el); }
    var rows = (p.results || []).map(function (x) {
      return "<li><b>" + esc(x.device || "Dispositivo") + "</b> · " + esc(x.host || "") + (x.status ? " · HTTP " + esc(String(x.status)) : "") + " — " + esc(PUSH_CATEGORIES[x.category] || x.category) + (x.reason && x.category !== "sent" ? ' <span class="sw-muted">(' + esc(x.reason) + ")</span>" : "") + "</li>";
    });
    if (!p.configured && (p.problems || []).length) rows.push("<li>" + esc(p.problems.map(function (c) { return VAPID_PROBLEMS[c] || c; }).join(" · ")) + "</li>");
    el.innerHTML = rows.length ? "<b>Resultado de la prueba" + (p.keyId ? " (clave " + esc(p.keyId) + ")" : "") + ":</b><ul>" + rows.join("") + "</ul>" : "";
  }

  function renderPushBox(box) {
    call("push").then(function (res) {
      if (!res.ok) { box.innerHTML = '<p class="admin-hint">' + esc(errText(res)) + "</p>"; return; }
      var cfg = res.data;
      var lines = ['<h3 class="sw-h">Avisos en este dispositivo</h3>'];
      if (!cfg.configured) lines.push('<p class="admin-hint">Web Push aún no está configurado en el servidor' + ((cfg.problems || []).length ? ": " + esc(cfg.problems.map(function (c) { return VAPID_PROBLEMS[c] || c; }).join(" · ")) : " (faltan las claves VAPID)") + ". Mientras tanto, los avisos quedan aquí, en el centro de notificaciones.</p>");
      else if (!pushSupported()) {
        lines.push('<p class="admin-hint">' + (isIos() && !isStandalone()
          ? "En iPhone o iPad, los avisos solo funcionan desde el panel añadido a la pantalla de inicio (iOS 16.4 o superior): toca Compartir → «Añadir a pantalla de inicio», abre el panel desde ese icono y vuelve aquí."
          : "Este navegador no admite notificaciones push.") + "</p>");
      } else {
        var perm = Notification.permission;
        lines.push('<p class="admin-hint">Permiso: <b>' + (perm === "granted" ? "concedido" : perm === "denied" ? "bloqueado (cámbialo en los ajustes del navegador)" : "sin pedir") + '</b> · Este dispositivo: <b id="sw-push-here">comprobando…</b> · Dispositivos activos en tu cuenta: ' + cfg.devices.length + "</p>");
        lines.push('<div class="admin-btn-row"><button type="button" class="admin-btn" id="sw-push-on">Activar notificaciones aquí</button><button type="button" class="admin-btn admin-btn--ghost" id="sw-push-test">Enviar prueba</button><button type="button" class="admin-btn admin-btn--ghost" id="sw-push-off">Desactivar aquí</button></div>');
      }
      lines.push('<label class="sw-check"><input type="checkbox" id="sw-preview"' + (cfg.prefs && cfg.prefs.preview ? " checked" : "") + " /> Mostrar el texto del mensaje en los avisos push</label>");
      lines.push('<p class="admin-hint">Desactivado, el aviso solo dice el nombre del negocio y «Nuevo mensaje».</p>');
      box.innerHTML = lines.join("");
      var here = box.querySelector("#sw-push-here");
      if (here) {
        navigator.serviceWorker.getRegistration("/admin/").then(function (reg) {
          return reg ? reg.pushManager.getSubscription() : null;
        }).then(function (sub) {
          if (!sub) { here.textContent = "no activado"; return; }
          var key = cfg.publicKey ? urlB64ToUint8Array(cfg.publicKey) : null;
          var old = sub.options && sub.options.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
          var same = key && old && old.length === key.length && Array.prototype.every.call(old, function (b, i) { return b === key[i]; });
          here.textContent = !key || !old || same ? "activado" : "activado con una clave anterior (pulsa «Activar notificaciones aquí»)";
        }).catch(function () { here.textContent = "no activado"; });
      }
      var on = box.querySelector("#sw-push-on");
      if (on) on.addEventListener("click", function () { enablePush(cfg.publicKey).then(function () { renderPushBox(box); }); });
      var off = box.querySelector("#sw-push-off");
      if (off) off.addEventListener("click", function () { disablePush().then(function () { renderPushBox(box); }); });
      var test = box.querySelector("#sw-push-test");
      if (test) test.addEventListener("click", function () {
        call("push-test", "POST", {}).then(function (r) {
          var p = (r.data && r.data.push) || {};
          var msg = !p.configured ? "Web Push no está configurado en el servidor."
            : p.sent && !p.failed ? "Prueba enviada a " + p.sent + " dispositivo(s)."
            : p.sent || p.failed ? "Prueba enviada a " + (p.sent || 0) + " dispositivo(s); " + p.failed + " con error. Mira el detalle abajo."
            : "No hay dispositivos activos para la prueba.";
          toast(msg, p.sent && !p.failed ? "success" : "error");
          showPushDiagnostic(box, p);
          refreshBadges();
        });
      });
      box.querySelector("#sw-preview").addEventListener("change", function (e) {
        call("notification-prefs", "PATCH", { preview: e.target.checked }).then(function (r) { if (r.ok) toast("Preferencia guardada.", "success"); });
      });
    });
  }

  function registration() {
    return navigator.serviceWorker.register("/admin/sw.js", { scope: "/admin/" }).then(function () { return navigator.serviceWorker.ready; });
  }

  // Called from the button's click so iOS and Safari accept the prompt.
  function enablePush(publicKey) {
    if (!pushSupported()) return Promise.resolve();
    return Notification.requestPermission().then(function (perm) {
      if (perm !== "granted") { toast("Permiso no concedido.", "error"); return; }
      return registration().then(function (reg) {
        var key = urlB64ToUint8Array(publicKey);
        var fresh = function () { return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }); };
        return reg.pushManager.getSubscription().then(function (sub) {
          if (!sub) return fresh();
          // A subscription made with an older VAPID key can't receive
          // pushes signed with the new one: replace it.
          var old = sub.options && sub.options.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
          var same = old && old.length === key.length && Array.prototype.every.call(old, function (b, i) { return b === key[i]; });
          return same ? sub : sub.unsubscribe().then(fresh);
        });
      }).then(function (sub) {
        return call("push", "POST", { subscription: sub.toJSON() });
      }).then(function (res) {
        if (res && res.ok) toast("Notificaciones activadas en este dispositivo.", "success");
        else if (res) toast(errText(res), "error");
      });
    }).catch(function () { toast("No se pudieron activar las notificaciones.", "error"); });
  }

  function disablePush() {
    if (!pushSupported()) return Promise.resolve();
    return navigator.serviceWorker.getRegistration("/admin/").then(function (reg) {
      if (!reg) return null;
      return reg.pushManager.getSubscription();
    }).then(function (sub) {
      if (!sub) return null;
      var endpoint = sub.endpoint;
      return sub.unsubscribe().then(function () { return call("push", "DELETE", { endpoint: endpoint }); });
    }).then(function () { toast("Notificaciones desactivadas en este dispositivo.", "success"); });
  }

  function bindGlobal() {
    ["sw-notif-btn", "sw-notif-btn-mobile"].forEach(function (id) {
      var b = document.getElementById(id);
      if (b && !b.getAttribute("data-bound")) {
        b.setAttribute("data-bound", "1");
        b.addEventListener("click", openNotifications);
      }
    });
    if ("serviceWorker" in navigator) {
      registration().catch(function () {});
      if (!navigator.serviceWorker.__mgBound) {
        navigator.serviceWorker.__mgBound = true;
        // A tapped notification: open its link here and mark it read.
        navigator.serviceWorker.addEventListener("message", function (e) {
          var d = e.data || {};
          if (d.type !== "mg-open" || typeof d.url !== "string" || d.url.indexOf("/admin/") !== 0) return;
          if (d.id) call("notifications-read", "POST", { ids: [d.id] }).then(refreshBadges);
          var hash = d.url.replace(/^\/admin\/?/, "") || "#/inbox";
          window.location.hash = hash.replace(/^#?/, "#");
        });
      }
    }
    clearInterval(badgeTimer);
    badgeTimer = setInterval(function () { if (!document.hidden) refreshBadges(); }, 60000);
    document.addEventListener("visibilitychange", function () { if (!document.hidden) refreshBadges(); });
    refreshBadges();
  }

  /* ------------------------------- Entry ------------------------------- */
  var bound = false;
  window.MGSalesWhatsApp = {
    load: function (page, sub, currentUser) {
      user = currentUser;
      if (!bound) { bound = true; bindGlobal(); }
      if (page === "astra") loadAstra(sub && /^px-/.test(sub) ? sub : null);
      if (page === "inbox") loadInbox(sub && /^wc-[a-f0-9]{20}$/.test(sub) ? sub : null);
    },
    init: function (currentUser) {
      user = currentUser;
      if (!bound) { bound = true; bindGlobal(); }
    },
  };
})();
