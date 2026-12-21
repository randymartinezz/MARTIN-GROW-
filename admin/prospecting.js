/* Prospección — panel screen for /api/admin/prospecting (Apollo.io).
   Loaded before admin.js; admin.js calls MGProspecting.load(user) when
   the page opens. Every figure and status shown comes from the server. */
(function () {
  "use strict";

  var STATUS_LABELS = {
    pendiente_aprobacion: "Pendiente de aprobación",
    aprobado: "Aprobado",
    rechazado: "Rechazado",
    inscrito: "Inscrito",
    enviado: "Enviado",
    rebotado: "Rebotado",
    respondio: "Respondió",
    interesado: "Interesado",
    no_interesado: "No interesado",
    baja: "Baja",
    detenido: "Detenido",
  };
  var EVENT_LABELS = {
    created: "Prospecto añadido",
    updated: "Datos actualizados",
    approved: "Aprobado para campaña",
    rejected: "Rechazado",
    enrolled: "Inscrito en la secuencia",
    enroll_skipped: "Apollo no lo inscribió",
    sent: "Correo enviado",
    delivered: "Correo entregado",
    send_failed: "Apollo no pudo enviar",
    bounced: "Correo rebotado — suprimido",
    unsubscribed: "Se dio de baja — suprimido",
    replied: "Respondió",
    stopped: "Seguimiento automático detenido",
    handoff: "Pasado al equipo de ventas",
    error: "Error de automatización",
  };
  var ERRORS = {
    business_name_required: "Falta el nombre del negocio.",
    source_required: "Indica la fuente del contacto.",
    invalid_email: "El email no es válido.",
    invalid_website: "El sitio web no es válido.",
    invalid_score: "La puntuación va de 0 a 100.",
    invalid_owner: "Responsable no válido.",
    invalid_date: "Fecha no válida.",
    channel_not_allowed: "Solo se permite el canal email.",
    duplicate_contact: "Ya existe un prospecto con ese email.",
    contact_in_crm: "Ese email ya es un contacto del CRM: no se prospecta.",
    company_in_crm: "Ese negocio ya está en el CRM: no se prospecta.",
    suppressed: "Ese email se dio de baja o rebotó: no se vuelve a contactar.",
    email_required: "Hace falta un email para aprobar.",
    email_not_verified: "Solo se aprueban emails verificados.",
    already_enrolled: "Ya está en una campaña; esos datos no se pueden cambiar.",
    version_conflict: "Otra persona lo cambió. Vuelve a abrirlo.",
    copy_not_approved: "Primero aprueba el texto de la campaña.",
    campaign_incomplete: "Falta la secuencia o el buzón de Apollo en la campaña.",
    not_approved: "no aprobado",
    pilot_limit: "límite del piloto (10)",
    daily_limit: "límite diario alcanzado",
    skipped_by_apollo: "Apollo lo omitió",
    apollo_contact_failed: "error al crear el contacto en Apollo",
    apollo_enroll_failed: "error de Apollo al inscribir",
    name_required: "Falta el nombre.",
    copy_required: "Falta el texto de la campaña.",
    invalid_daily_limit: "El límite diario va de 1 a 25.",
    forbidden: "Tu rol no permite esta acción.",
    too_many: "Máximo 50 por importación.",
    empty_list: "La lista está vacía.",
  };
  var MISSING = {
    not_production: "esto es Preview",
    live_env_not_enabled: "falta PROSPECTING_LIVE=enabled en Vercel",
    apollo_not_configured: "falta la clave de Apollo",
    not_activated: "el owner no lo ha activado",
  };

  var user = null;
  var state = { overview: null, prospects: [], selected: {}, current: null, campaign: null };
  var wired = false;
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function fmt(iso) {
    if (!iso) return "—";
    try { return new Date(iso).toLocaleString("es-DO", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Santo_Domingo" }); } catch (e) { return iso; }
  }
  function isManager() { return user && (user.role === "owner" || user.role === "manager"); }
  function api(path, method, body) {
    return fetch("/api/admin/prospecting" + path, {
      method: method || "GET",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, status: r.status, data: d }; });
    });
  }
  function errText(d) { return ERRORS[d && d.error] || "No se pudo completar (" + esc((d && d.error) || "error") + ")."; }
  function pill(status, simulated) {
    return '<span class="admin-pill admin-pill--' + esc(status) + '">' + esc(STATUS_LABELS[status] || status) + "</span>" +
      (simulated ? ' <span class="admin-pill admin-pill--sim">Simulación</span>' : "");
  }
  function openModal(id) { $(id).hidden = false; }
  function closeModals() { ["pros-modal-backdrop", "pros-import-backdrop", "pros-campaign-backdrop"].forEach(function (id) { $(id).hidden = true; }); }

  /* ------------------------------ Overview ------------------------------ */
  function renderMode(o) {
    var m = o.mode;
    var box = $("pros-mode");
    box.classList.toggle("is-live", m.live);
    $("pros-mode-title").textContent = m.live ? "Envío real activo (Apollo)" : "Modo simulación — no se envía nada";
    $("pros-mode-text").textContent = m.live
      ? "Activado por " + (m.activation.activatedBy || "—") + " el " + fmt(m.activation.activatedAt) + ". Solo se inscriben prospectos y textos aprobados."
      : "Motivo: " + m.missing.map(function (k) { return MISSING[k] || k; }).join(", ") + ".";
    var actions = $("pros-mode-actions");
    actions.innerHTML = "";
    if (!isManager()) return;
    if (m.live) {
      addBtn(actions, "Desactivar envío", "admin-btn admin-btn--ghost", function () {
        api("?r=activation", "POST", { action: "deactivate" }).then(load);
      });
    } else if (user.role === "owner" && m.canActivate) {
      addBtn(actions, "Activar envío real…", "admin-btn", function () {
        var t = window.prompt("Esto permite que Apollo envíe correos reales a los prospectos aprobados. Escribe ACTIVAR para confirmar.");
        if (t !== "ACTIVAR") return;
        api("?r=activation", "POST", { action: "activate", confirm: "ACTIVAR" }).then(function (r) { if (!r.ok) window.alert(errText(r.data)); load(); });
      });
    }
    addBtn(actions, "Detener todo", "admin-btn admin-btn--ghost", function () {
      var t = window.prompt("Detiene en Apollo a todos los prospectos que aún pueden recibir correos y desactiva el envío. Escribe DETENER para confirmar.");
      if (t !== "DETENER") return;
      api("?r=stop_all", "POST", { confirm: "DETENER" }).then(function (r) {
        window.alert(r.ok ? "Detenidos: " + r.data.stopped + (r.data.failed ? " · con error: " + r.data.failed : "") : errText(r.data));
        load();
      });
    });
  }
  function addBtn(parent, text, cls, fn) {
    var b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.textContent = text;
    b.addEventListener("click", fn);
    parent.appendChild(b);
    return b;
  }

  function renderMetrics(o) {
    var box = $("pros-metrics");
    var note = $("pros-metrics-note");
    if (!o.metrics) { box.hidden = true; note.textContent = ""; return; }
    box.hidden = false;
    var v = o.metrics.verified;
    var s = o.metrics.simulated;
    var rows = [
      ["Empresas investigadas", o.metrics.companiesResearched, null],
      ["Prospectos calificados", v.qualified, s && s.qualified],
      ["Contactados (enviados)", v.contacted, s && s.contacted],
      ["Entregados", v.delivered, s && s.delivered],
      ["Rebotados", v.bounced, s && s.bounced],
      ["Respuestas", v.replies, s && s.replies],
      ["Interesados", v.interested, s && s.interested],
      ["Seguimientos pendientes", v.followUpsPending, s && s.followUpsPending],
      ["Reuniones", v.meetings, s && s.meetings],
      ["Pendientes de aprobación", v.pendingApproval, null],
      ["Bajas", v.unsubscribed, s && s.unsubscribed],
      ["Emails suprimidos", o.metrics.suppressed, null],
    ];
    box.innerHTML = rows.map(function (r) {
      return '<div class="admin-metric admin-card"><div class="admin-metric__value">' + esc(r[1]) + '</div><div class="admin-metric__label">' + esc(r[0]) +
        (r[2] ? "<small>+" + esc(r[2]) + " en simulación</small>" : "") + "</div></div>";
    }).join("");
    note.textContent = "Cifras verificadas: aprobaciones del equipo y eventos confirmados por Apollo. Las simulaciones se muestran aparte y no cuentan.";
  }

  function renderCampaigns(o) {
    var list = $("pros-campaigns");
    list.innerHTML = "";
    var sync = o.sync || {};
    $("pros-sync-state").textContent = o.mode.apolloConfigured
      ? "Última sincronización con Apollo: " + fmt(sync.lastRunAt) + (sync.lastError ? " · error: " + sync.lastError.detail : sync.lastOkAt ? " · correcta" : "")
      : "Apollo no está conectado (falta APOLLO_API_KEY). La sincronización empieza cuando se configure.";
    $("pros-sync").hidden = !isManager() || !o.mode.apolloConfigured;
    $("pros-campaign-new").hidden = !isManager();
    o.campaigns.forEach(function (c) {
      var div = document.createElement("div");
      div.className = "admin-meeting pros-camp";
      div.innerHTML = "<div><strong>" + esc(c.name) + "</strong><br><small>" +
        esc(c.sequenceName ? "Secuencia: " + c.sequenceName : "Sin secuencia de Apollo") + " · " + esc(c.dailyLimit) + "/día · piloto máx. " + esc(c.maxContacts) +
        "</small></div><div>" + (c.copyApproval
          ? '<span class="admin-pill admin-pill--aprobado">Texto aprobado</span> <small>' + esc(c.copyApproval.by) + " · " + esc(fmt(c.copyApproval.at)) + "</small>"
          : '<span class="admin-pill admin-pill--pendiente_aprobacion">Texto sin aprobar</span>') + "</div>";
      if (isManager()) {
        div.style.cursor = "pointer";
        div.addEventListener("click", function () { openCampaign(c); });
      }
      list.appendChild(div);
    });
    if (!o.campaigns.length) list.innerHTML = '<p class="admin-hint">Aún no hay campañas.</p>';
    var sel = $("pros-enroll-campaign");
    sel.innerHTML = o.campaigns.map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(c.name) + (c.copyApproval ? "" : " (texto sin aprobar)") + "</option>"; }).join("");
  }

  /* ------------------------------ Prospects ----------------------------- */
  function renderProspects() {
    var q = $("pros-search").value.trim().toLowerCase();
    var f = $("pros-filter").value;
    var list = state.prospects.filter(function (p) {
      if (f && p.status !== f) return false;
      if (!q) return true;
      return [p.businessName, p.contactName, p.industry, p.location, p.email].join(" ").toLowerCase().indexOf(q) !== -1;
    });
    $("pros-count").textContent = state.prospects.length ? "(" + state.prospects.length + ")" : "";
    var tbody = $("pros-tbody");
    tbody.innerHTML = "";
    list.forEach(function (p) {
      var tr = document.createElement("tr");
      tr.style.cursor = "pointer";
      var selectable = isManager() && p.status === "aprobado";
      tr.innerHTML =
        (isManager() ? '<td>' + (selectable ? '<input type="checkbox" aria-label="Seleccionar" ' + (state.selected[p.id] ? "checked" : "") + " />" : "") + "</td>" : "") +
        "<td><strong>" + esc(p.businessName) + "</strong><br><small>" + esc([p.industry, p.location].filter(Boolean).join(" · ")) + "</small></td>" +
        "<td>" + esc(p.contactName || "—") + "<br><small>" + esc(p.role || "") + "</small></td>" +
        "<td>" + esc(p.score === null || p.score === undefined ? "—" : p.score) + "</td>" +
        "<td>" + pill(p.status, p.simulated) + "</td>" +
        "<td>" + esc(p.response ? p.response.label : "—") + "</td>" +
        "<td>" + esc(p.owner || "—") + "</td>" +
        "<td>" + esc(p.nextAction || "—") + (p.nextActionDate ? "<br><small>" + esc(p.nextActionDate) + "</small>" : "") + "</td>";
      var cb = tr.querySelector("input[type=checkbox]");
      if (cb) {
        cb.addEventListener("click", function (e) { e.stopPropagation(); });
        cb.addEventListener("change", function () {
          if (cb.checked) state.selected[p.id] = true; else delete state.selected[p.id];
          renderSelection();
        });
      }
      tr.addEventListener("click", function () { openProspect(p.id); });
      tbody.appendChild(tr);
    });
    $("pros-empty").hidden = list.length > 0;
    renderSelection();
  }
  function renderSelection() {
    var n = Object.keys(state.selected).length;
    $("pros-selected").textContent = n + (n === 1 ? " seleccionado" : " seleccionados");
    $("pros-enroll").disabled = n === 0 || !$("pros-enroll-campaign").value;
  }

  function load(u) {
    if (u) user = u;
    if (!user) return;
    wire();
    Array.prototype.slice.call(document.querySelectorAll("[data-pros-manager]")).forEach(function (el) { el.hidden = !isManager(); });
    api("?r=overview").then(function (r) {
      if (!r.ok) return;
      state.overview = r.data;
      var f = $("pros-filter");
      if (f.options.length <= 1) {
        r.data.statuses.forEach(function (s) { var o = document.createElement("option"); o.value = s; o.textContent = STATUS_LABELS[s] || s; f.appendChild(o); });
      }
      renderMode(r.data);
      renderMetrics(r.data);
      renderCampaigns(r.data);
      renderSelection();
    });
    api("?r=prospects").then(function (r) {
      if (!r.ok) return;
      state.prospects = r.data.prospects || [];
      var valid = {};
      state.prospects.forEach(function (p) { if (p.status === "aprobado") valid[p.id] = true; });
      Object.keys(state.selected).forEach(function (id) { if (!valid[id]) delete state.selected[id]; });
      renderProspects();
    });
  }

  /* ------------------------------ Prospect modal ------------------------ */
  var FIELDS = ["businessName", "website", "industry", "location", "contactName", "role", "email", "emailSource", "source", "score", "findings", "opportunities", "owner", "nextAction", "nextActionDate"];
  var CHECKS = ["roleVerified", "emailVerified"];

  function fillOwners(sel, selected) {
    var owners = (state.overview && state.overview.owners) || [];
    sel.innerHTML = '<option value="">Sin asignar</option>' + owners.map(function (n) { return '<option value="' + esc(n) + '">' + esc(n) + "</option>"; }).join("");
    sel.value = selected || "";
  }

  function openProspect(id) {
    $("pros-form-error").hidden = true;
    if (!id) {
      state.current = null;
      $("pros-modal-title").textContent = "Nuevo prospecto";
      $("pros-modal-sub").textContent = "Entra como «Pendiente de aprobación». Solo email profesional; nunca WhatsApp masivo.";
      $("pros-modal-status").innerHTML = "";
      FIELDS.forEach(function (k) { if (k !== "owner") $("pf-" + k).value = ""; });
      CHECKS.forEach(function (k) { $("pf-" + k).checked = false; });
      fillOwners($("pf-owner"), user.username);
      setEditable(true, false);
      $("pros-approve").hidden = true;
      $("pros-reject").hidden = true;
      $("pros-sim").hidden = true;
      $("pros-history").innerHTML = "";
      openModal("pros-modal-backdrop");
      return;
    }
    api("?r=prospect&id=" + encodeURIComponent(id)).then(function (r) {
      if (!r.ok) return;
      var p = r.data.prospect;
      state.current = p;
      $("pros-modal-title").textContent = p.businessName;
      $("pros-modal-sub").textContent = [p.contactName, p.role].filter(Boolean).join(" · ");
      var o = p.outreach || {};
      $("pros-modal-status").innerHTML = '<dl class="admin-detail-grid">' + [
        ["Estado de campaña", pill(p.status, p.simulated)],
        ["Canal", "Email"],
        ["Secuencia", esc(o.sequenceName || "—")],
        ["Inscrito", esc(fmt(o.enrolledAt))],
        ["Primer envío", esc(fmt(o.firstSentAt))],
        ["Último envío", esc(fmt(o.lastSentAt))],
        ["Respuesta", esc(p.response ? p.response.label + " · " + fmt(p.response.at) : "—")],
        ["Aprobación", esc(p.approval ? (STATUS_LABELS[p.approval.status] || p.approval.status) + " por " + p.approval.by + " · " + fmt(p.approval.at) : "—")],
        ["Traspaso a ventas", esc(p.handoff ? fmt(p.handoff.at) + " · aviso: " + ({ email: "email enviado", simulado: "simulación", not_configured: "correo no configurado", error: "error" }[p.handoff.notified] || p.handoff.notified) : "—")],
        ["Último error", esc(o.lastError ? o.lastError.code + " · " + fmt(o.lastError.at) : "—")],
      ].map(function (x) { return '<div class="admin-detail-item"><dt>' + esc(x[0]) + "</dt><dd>" + x[1] + "</dd></div>"; }).join("") + "</dl>" +
        (p.response ? '<p class="admin-hint">' + (p.response.excerpt ? "Respuesta: «" + esc(p.response.excerpt) + "»" : "Apollo no comparte el texto de las respuestas por API: léelo en el buzón de envío o en Apollo.") + "</p>" : "") +
        (p.handoff && p.handoff.crmContactId ? '<p class="admin-hint">Contacto del CRM creado y tarea en Seguimientos para ' + esc(p.handoff.owner || "sin asignar") + ".</p>" : "");
      FIELDS.forEach(function (k) { if (k !== "owner") $("pf-" + k).value = p[k] === null || p[k] === undefined ? "" : p[k]; });
      CHECKS.forEach(function (k) { $("pf-" + k).checked = Boolean(p[k]); });
      fillOwners($("pf-owner"), p.owner);
      var enrolled = ["pendiente_aprobacion", "aprobado", "rechazado"].indexOf(p.status) === -1;
      setEditable(isManager(), enrolled);
      $("pros-approve").hidden = !isManager() || ["pendiente_aprobacion", "rechazado"].indexOf(p.status) === -1;
      $("pros-reject").hidden = !isManager() || ["pendiente_aprobacion", "aprobado"].indexOf(p.status) === -1;
      var sim = state.overview && state.overview.simEvents || [];
      var simBox = $("pros-sim");
      simBox.hidden = !isManager() || !sim.length || !String(o.apolloContactId || "").startsWith("sim-");
      var btns = $("pros-sim-buttons");
      btns.innerHTML = "";
      var simLabels = { delivered: "Entregado", bounced: "Rebote", unsubscribed: "Baja" };
      (state.overview.replyClasses || []).forEach(function (c) { simLabels["reply:" + c.id] = "Respuesta: " + c.label; });
      sim.forEach(function (ev) {
        addBtn(btns, simLabels[ev] || ev, "admin-btn admin-btn--ghost admin-btn--xs", function () {
          var text = ev.indexOf("reply:") === 0 ? window.prompt("Texto de la respuesta simulada (opcional):", "") : "";
          if (text === null) return;
          api("?r=simulate", "POST", { id: p.id, event: ev, text: text }).then(function () { openProspect(p.id); load(); });
        });
      });
      var ol = $("pros-history");
      ol.innerHTML = (r.data.events || []).map(function (e) {
        var d = e.data || {};
        var extra = d.label ? ": " + d.label : d.reason ? ": " + d.reason : d.detail ? ": " + d.detail : d.fields ? " (" + d.fields.join(", ") + ")" : d.note ? " — " + d.note : "";
        return "<li>" + esc((EVENT_LABELS[e.type] || e.type) + extra) +
          (d.text ? '<div class="admin-crm-note">' + esc(d.text) + "</div>" : "") +
          "<small>" + esc(fmt(e.at)) + " · " + esc(e.by) + " · " + esc(e.source === "apollo" ? "confirmado por Apollo" : e.source === "simulacion" ? "simulación" : e.source) + "</small></li>";
      }).join("") || "<li>Sin actividad.</li>";
      openModal("pros-modal-backdrop");
    });
  }

  function setEditable(manager, enrolled) {
    FIELDS.concat(CHECKS).forEach(function (k) {
      var el = $("pf-" + k);
      var salesField = k === "nextAction" || k === "nextActionDate";
      var locked = enrolled && ["businessName", "website", "email", "emailVerified"].indexOf(k) !== -1;
      el.disabled = (!manager && !salesField) || locked;
    });
  }

  function formFields() {
    var f = {};
    FIELDS.forEach(function (k) {
      var el = $("pf-" + k);
      if (el.disabled) return;
      f[k] = k === "score" ? (el.value === "" ? null : Number(el.value)) : el.value;
    });
    CHECKS.forEach(function (k) { if (!$("pf-" + k).disabled) f[k] = $("pf-" + k).checked; });
    return f;
  }

  function prospectAction(action, fields) {
    var p = state.current;
    var err = $("pros-form-error");
    err.hidden = true;
    var req = p
      ? api("?r=prospect", "PATCH", { id: p.id, version: p.version, action: action, fields: fields || {} })
      : api("?r=prospects", "POST", { items: [fields] });
    return req.then(function (r) {
      var e = r.ok ? null : r.data;
      if (r.ok && !p && r.data.results && r.data.results[0].error) e = r.data.results[0];
      if (e) { err.textContent = errText(e); err.hidden = false; return; }
      load();
      openProspect(p ? p.id : r.data.results[0].id);
    });
  }

  /* ------------------------------ Campaign modal ------------------------ */
  function openCampaign(c) {
    state.campaign = c || null;
    $("pros-campaign-error").hidden = true;
    $("pros-campaign-title").textContent = c ? "Campaña" : "Nueva campaña";
    $("pc-name").value = c ? c.name : "";
    $("pc-daily").value = c ? c.dailyLimit : 10;
    $("pc-copy").value = c ? c.copy : "";
    fillOwners($("pc-owner"), c ? c.defaultOwner : "");
    $("pc-approve").hidden = !c || Boolean(c.copyApproval);
    var seq = $("pc-sequence");
    var acc = $("pc-account");
    seq.innerHTML = '<option value="">' + (c && c.sequenceId ? esc(c.sequenceName || c.sequenceId) : "Cargando de Apollo…") + "</option>";
    if (c && c.sequenceId) seq.options[0].value = c.sequenceId;
    acc.innerHTML = '<option value="">' + (c && c.emailAccountId ? esc(c.emailAccountId) : "Cargando de Apollo…") + "</option>";
    if (c && c.emailAccountId) acc.options[0].value = c.emailAccountId;
    openModal("pros-campaign-backdrop");
    api("?r=apollo").then(function (r) {
      if (!r.ok || !r.data.configured) {
        if (!(c && c.sequenceId)) seq.innerHTML = '<option value="">Apollo no conectado (simulación)</option>';
        if (!(c && c.emailAccountId)) acc.innerHTML = '<option value="">Apollo no conectado (simulación)</option>';
        return;
      }
      seq.innerHTML = '<option value="">Elige una secuencia</option>' + r.data.sequences.filter(function (s) { return !s.archived; }).map(function (s) {
        return '<option value="' + esc(s.id) + '">' + esc(s.name) + (s.active ? "" : " (inactiva)") + "</option>";
      }).join("");
      acc.innerHTML = '<option value="">Elige un buzón</option>' + r.data.emailAccounts.filter(function (a) { return a.active; }).map(function (a) {
        return '<option value="' + esc(a.id) + '">' + esc(a.email) + "</option>";
      }).join("");
      if (c) { seq.value = c.sequenceId || ""; acc.value = c.emailAccountId || ""; }
    });
  }

  /* ------------------------------ Wiring -------------------------------- */
  function wire() {
    if (wired) return;
    wired = true;
    Array.prototype.slice.call(document.querySelectorAll("[data-pros-close]")).forEach(function (b) { b.addEventListener("click", closeModals); });
    ["pros-modal-backdrop", "pros-import-backdrop", "pros-campaign-backdrop"].forEach(function (id) {
      $(id).addEventListener("click", function (e) { if (e.target.id === id) closeModals(); });
    });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeModals(); });
    $("pros-search").addEventListener("input", renderProspects);
    $("pros-filter").addEventListener("change", renderProspects);
    $("pros-enroll-campaign").addEventListener("change", renderSelection);
    $("pros-new").addEventListener("click", function () { openProspect(null); });
    $("pros-form").addEventListener("submit", function (e) { e.preventDefault(); prospectAction("update", formFields()); });
    $("pros-approve").addEventListener("click", function () { prospectAction("approve"); });
    $("pros-reject").addEventListener("click", function () { prospectAction("reject"); });
    $("pros-import").addEventListener("click", function () { $("pros-import-result").innerHTML = ""; openModal("pros-import-backdrop"); });
    $("pros-import-run").addEventListener("click", function () {
      var items;
      try { items = JSON.parse($("pros-import-text").value); } catch (err) { $("pros-import-result").innerHTML = "<li>El JSON no es válido.</li>"; return; }
      if (!Array.isArray(items)) items = [items];
      api("?r=prospects", "POST", { items: items }).then(function (r) {
        if (!r.ok) { $("pros-import-result").innerHTML = "<li>" + esc(errText(r.data)) + "</li>"; return; }
        var ok = r.data.results.filter(function (x) { return x.id; }).length;
        $("pros-import-result").innerHTML = "<li><strong>" + ok + " de " + r.data.results.length + " añadidos.</strong></li>" +
          r.data.results.filter(function (x) { return x.error; }).map(function (x) {
            return "<li>Fila " + esc(x.row) + (x.name ? " (" + esc(x.name) + ")" : "") + ": " + esc(ERRORS[x.error] || x.error) + "</li>";
          }).join("");
        load();
      });
    });
    $("pros-campaign-new").addEventListener("click", function () { openCampaign(null); });
    $("pros-campaign-form").addEventListener("submit", function (e) {
      e.preventDefault();
      var c = state.campaign;
      var seq = $("pc-sequence");
      var body = {
        name: $("pc-name").value,
        sequenceId: seq.value,
        sequenceName: seq.value ? seq.options[seq.selectedIndex].textContent.replace(/ \(inactiva\)$/, "") : "",
        emailAccountId: $("pc-account").value,
        dailyLimit: Number($("pc-daily").value),
        defaultOwner: $("pc-owner").value,
        copy: $("pc-copy").value,
      };
      if (c) { body.id = c.id; body.version = c.version; body.action = "update"; }
      api("?r=campaign", c ? "PATCH" : "POST", body).then(function (r) {
        if (!r.ok) { $("pros-campaign-error").textContent = errText(r.data); $("pros-campaign-error").hidden = false; return; }
        load();
        openCampaign(r.data.campaign);
      });
    });
    $("pc-approve").addEventListener("click", function () {
      var c = state.campaign;
      if (!c || !window.confirm("¿Apruebas este texto tal como está? Debe coincidir con la secuencia en Apollo.")) return;
      api("?r=campaign", "PATCH", { id: c.id, version: c.version, action: "approve_copy" }).then(function (r) {
        if (!r.ok) { $("pros-campaign-error").textContent = errText(r.data); $("pros-campaign-error").hidden = false; return; }
        load();
        openCampaign(r.data.campaign);
      });
    });
    $("pros-sync").addEventListener("click", function () {
      $("pros-sync").disabled = true;
      api("?r=sync", "POST").then(function () { $("pros-sync").disabled = false; load(); });
    });
    $("pros-enroll").addEventListener("click", function () {
      var ids = Object.keys(state.selected);
      var live = state.overview && state.overview.mode.live;
      var msg = live
        ? "Apollo empezará a enviar correos REALES a " + ids.length + " prospecto(s) según la secuencia. ¿Continuar?"
        : "Simulación: se inscriben " + ids.length + " prospecto(s) sin llamar a Apollo. ¿Continuar?";
      if (!window.confirm(msg)) return;
      api("?r=enroll", "POST", { campaignId: $("pros-enroll-campaign").value, prospectIds: ids }).then(function (r) {
        if (!r.ok) { window.alert(errText(r.data)); return; }
        var ok = r.data.results.filter(function (x) { return x.status; }).length;
        var bad = r.data.results.filter(function (x) { return x.error; });
        window.alert(ok + " inscrito(s)" + (r.data.mode === "simulacion" ? " en simulación" : "") + "." +
          (bad.length ? "\nNo inscritos: " + bad.map(function (x) { return ERRORS[x.error] || x.error; }).join(", ") : ""));
        state.selected = {};
        load();
      });
    });
  }

  window.MGProspecting = { load: load };
})();
