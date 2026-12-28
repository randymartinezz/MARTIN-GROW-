(function () {
  "use strict";

  var viewLoading = document.getElementById("view-loading");
  var viewLogin = document.getElementById("view-login");
  var viewDashboard = document.getElementById("view-dashboard");

  var currentUser = null;
  var allLeads = [];

  function api(path, options) {
    options = options || {};
    options.headers = Object.assign({ "Content-Type": "application/json" }, options.headers || {});
    options.credentials = "same-origin";
    if (options.method && options.method !== "GET") calWindows = []; // something changed: read meetings again
    return fetch(path, options).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        return { ok: r.ok, status: r.status, data: data };
      });
    });
  }

  /* Meetings in a window. Resumen asks for the month twice (calendar and
     KPI) and every answer costs several requests to Calendly, so a month
     window asked for in the last few seconds is reused. */
  var CAL_REUSE_MS = 10000;
  var CAL_REUSE_MAX_SPAN = 45 * 86400000; // longer windows may hit the server's event limit
  var calWindows = [];
  function calendarEvents(start, end) {
    var from = start.getTime(), to = end.getTime(), now = Date.now();
    calWindows = calWindows.filter(function (w) { return now - w.at < CAL_REUSE_MS; });
    var hit = calWindows.filter(function (w) { return w.from <= from && w.to >= to; })[0];
    if (hit) {
      return hit.promise.then(function (res) {
        if (!res.ok) return res;
        var events = (res.data.events || []).filter(function (ev) {
          var t = Date.parse(ev.startTime);
          return t >= from && t < to;
        });
        return { ok: true, status: res.status, data: Object.assign({}, res.data, { events: events }) };
      });
    }
    var promise = api("/api/admin/calendar?start=" + encodeURIComponent(start.toISOString()) + "&end=" + encodeURIComponent(end.toISOString()));
    if (to - from <= CAL_REUSE_MAX_SPAN) calWindows.push({ from: from, to: to, at: now, promise: promise });
    return promise;
  }

  /* The browser never retries a CSS background that failed to download, so
     one dropped connection left the panel without its photo until the next
     reload. Load it here too and try again until it arrives. */
  (function keepBackground() {
    var landscape = window.matchMedia("(orientation: landscape)");
    var run = 0;
    function load(attempt, id) {
      var src = "/assets/images/portal/portal-bg-office" + (landscape.matches ? "-wide" : "") + ".webp" + (attempt ? "?r=" + attempt : "");
      var img = new Image();
      img.onload = function () {
        if (id === run) document.body.style.setProperty("--mg-bg-image-set", 'url("' + src + '")');
      };
      img.onerror = function () {
        if (id === run && attempt < 6) setTimeout(function () { if (id === run) load(attempt + 1, id); }, 1000 * Math.pow(2, attempt));
      };
      img.src = src;
    }
    function start() {
      document.body.style.removeProperty("--mg-bg-image-set");
      load(0, ++run);
    }
    if (landscape.addEventListener) landscape.addEventListener("change", start);
    start();
  })();

  function show(el) {
    var wasHidden = el.hidden;
    el.hidden = false;
    // On phones the dialog is its own scroller: always open it at the top.
    if (wasHidden && el.classList.contains("admin-modal-backdrop")) el.querySelector(".admin-modal").scrollTop = 0;
  }
  function hide(el) { if (el) el.hidden = true; }

  /* ------------------------------- Auth ------------------------------- */
  // Only a 401 means "signed out". A dropped connection or a server error
  // keeps the loading screen and tries again, instead of asking for the
  // password while the session is still valid.
  function retrySession(attempt) {
    if (attempt >= 2) viewLoading.textContent = "Sin conexión con el servidor. Reintentando…";
    show(viewLoading);
    setTimeout(function () { checkSession(attempt + 1); }, Math.min(1000 * Math.pow(2, attempt), 15000));
  }
  function checkSession(attempt) {
    attempt = attempt || 0;
    api("/api/admin/me").catch(function () { return { ok: false, status: 0 }; }).then(function (res) {
      if (!res.ok && res.status !== 401) { retrySession(attempt); return; }
      hide(viewLoading);
      if (res.ok) {
        hide(viewLogin);
        currentUser = res.data;
        enterDashboard();
        // Once the first page has settled, get the agents' office ready.
        if (window.MGAgents) setTimeout(window.MGAgents.warm, 2500);
      } else {
        show(viewLogin);
      }
    });
  }

  var loginForm = document.getElementById("login-form");
  var loginError = document.getElementById("login-error");
  loginForm.addEventListener("submit", function (e) {
    e.preventDefault();
    hide(loginError);
    var username = document.getElementById("login-username").value.trim();
    var password = document.getElementById("login-password").value;
    var submitBtn = loginForm.querySelector("button[type=submit]");
    submitBtn.disabled = true;
    api("/api/admin/login", { method: "POST", body: JSON.stringify({ username: username, password: password }) })
      .then(function (res) {
        submitBtn.disabled = false;
        if (!res.ok) {
          var messages = {
            invalid_credentials: "Usuario o contraseña incorrectos.",
            rate_limited: "Demasiados intentos — espera unos minutos.",
            missing_credentials: "Completa usuario y contraseña.",
          };
          loginError.textContent = messages[res.data && res.data.error] || "No se pudo iniciar sesión.";
          show(loginError);
          return;
        }
        hide(viewLogin);
        // Re-read the account (profile, integrations) the same way a reload does.
        checkSession();
      });
  });

  function logout() {
    api("/api/admin/logout", { method: "POST" }).then(function () {
      window.location.hash = "";
      window.location.reload();
    });
  }
  document.getElementById("logout-btn").addEventListener("click", logout);
  document.getElementById("security-logout").addEventListener("click", logout);

  /* ----------------------------- Dashboard shell ----------------------- */
  // Left sidebar (drawer on mobile) + one page at a time. Pages are the
  // existing sections; only their container changed. Each module shows
  // only for the roles the server already allows (data-roles), so no
  // menu item leads to a page that would be refused.
  var ROLE_LABELS = { owner: "Owner", manager: "Manager", sales: "Ventas" };
  var PAGE_LABELS = {
    overview: "Resumen", calendar: "Calendario", leads: "Prospectos", contacts: "Contactos", pipeline: "Pipeline",
    tasks: "Seguimientos", astra: "Astra", inbox: "WhatsApp", clients: "Clientes", projects: "Proyectos", finance: "Finanzas", agents: "Agentes", settings: "Configuración",
  };
  var SETTINGS_TABS = ["profile", "team", "company", "integrations", "notifications", "security"];
  var currentPage = null;
  var sidebar = document.getElementById("mg-sidebar");
  var scrim = document.getElementById("mg-scrim");
  var menuOpenBtn = document.getElementById("mg-menu-open");
  var userMenu = document.getElementById("user-menu");
  var userMenuBtn = document.getElementById("user-menu-btn");

  function allowed(el) {
    // Finanzas: granted per account by the owner, not by role.
    if (el.hasAttribute("data-finance")) return Boolean(currentUser.finance && currentUser.finance.any);
    var roles = (el.getAttribute("data-roles") || "").split(" ");
    return roles.indexOf(currentUser.role) !== -1;
  }
  function pageAllowed(page) {
    var btn = document.querySelector('.mg-sidebar [data-view-tab="' + page + '"]');
    return Boolean(btn) && allowed(btn);
  }

  function setDrawer(open) {
    sidebar.classList.toggle("is-open", open);
    scrim.hidden = !open;
    menuOpenBtn.setAttribute("aria-expanded", open ? "true" : "false");
    document.body.classList.toggle("mg-drawer-open", open);
    if (open) navMore();
  }
  // The module list scrolls on its own: fade its edge while there are more
  // modules below, so the last ones are not taken for missing.
  var navList = sidebar.querySelector(".mg-nav");
  function navMore() {
    navList.classList.toggle("has-more", navList.scrollHeight - navList.clientHeight - navList.scrollTop > 8);
  }
  navList.addEventListener("scroll", navMore, { passive: true });
  window.addEventListener("resize", navMore);
  menuOpenBtn.addEventListener("click", function () { setDrawer(true); });
  scrim.addEventListener("click", function () { setDrawer(false); });
  document.getElementById("mg-menu-close").addEventListener("click", function () { setDrawer(false); menuOpenBtn.focus(); });
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    if (!userMenu.hidden) setUserMenu(false);
    else if (sidebar.classList.contains("is-open")) setDrawer(false);
  });

  function setUserMenu(open) {
    userMenu.hidden = !open;
    userMenuBtn.setAttribute("aria-expanded", open ? "true" : "false");
  }
  userMenuBtn.addEventListener("click", function (e) {
    e.stopPropagation();
    setUserMenu(userMenu.hidden);
  });
  document.addEventListener("click", function (e) {
    if (!userMenu.hidden && !userMenu.contains(e.target)) setUserMenu(false);
  });

  // The calendar lives on the Resumen page and also has its own page:
  // the same section moves between the two slots (no second calendar).
  function placeCalendar(page) {
    var cal = document.getElementById("view-calendar");
    var slot = document.getElementById(page === "calendar" ? "calendar-page-slot" : "overview-calendar-slot");
    if (cal.parentNode !== slot) slot.appendChild(cal);
  }

  function showPage(page, sub, fromHash) {
    if (!pageAllowed(page)) page = "overview";
    currentPage = page;
    Array.prototype.slice.call(document.querySelectorAll("#view-dashboard [data-page]")).forEach(function (el) {
      el.hidden = el.getAttribute("data-page") !== page;
    });
    Array.prototype.slice.call(document.querySelectorAll(".mg-sidebar [data-view-tab]")).forEach(function (b) {
      var on = b.getAttribute("data-view-tab") === page;
      b.classList.toggle("is-active", on);
      if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    });
    document.getElementById("mg-page-label").textContent = PAGE_LABELS[page] || "";
    document.title = "Mvrtin Grow® — " + (PAGE_LABELS[page] || "Panel");
    if (page === "overview" || page === "calendar") placeCalendar(page);
    if (page === "overview") loadOverview();
    if (page === "leads") { loadMetrics(); loadLeads(); }
    if (page === "contacts") loadContacts();
    if (page === "pipeline") { loadPipeline(); if (sub && /^o-[a-z0-9-]+$/i.test(sub)) openOpp(sub); }
    if (page === "tasks") loadTasks();
    if ((page === "astra" || page === "inbox") && window.MGSalesWhatsApp) window.MGSalesWhatsApp.load(page, sub, currentUser);
    if (window.MGMascot) { if (page === "overview") window.MGMascot.enter(); else window.MGMascot.leave(); }
    if (window.MGAgents) { if (page === "agents") window.MGAgents.load(sub); else window.MGAgents.leave(); }
    if (page === "projects") loadClients();
    if (page === "clients") loadClientDirectory();
    if (page === "settings") showSettings(sub);
    if (page === "finance") showFinance(sub);
    var hash = "#/" + page + (page === "settings" ? "/" + currentSettingsTab : page === "finance" ? "/" + finTab : (page === "astra" || page === "inbox" || page === "agents") && sub ? "/" + sub : "");
    if (window.location.hash !== hash) history.replaceState(null, "", hash);
    setDrawer(false);
    setUserMenu(false);
    window.scrollTo(0, 0);
  }

  Array.prototype.slice.call(document.querySelectorAll("[data-view-tab]")).forEach(function (btn) {
    btn.addEventListener("click", function () { showPage(btn.getAttribute("data-view-tab")); });
  });
  Array.prototype.slice.call(document.querySelectorAll("[data-settings-go]")).forEach(function (btn) {
    btn.addEventListener("click", function () { showPage("settings", btn.getAttribute("data-settings-go")); });
  });

  function routeFromHash() {
    var parts = (window.location.hash || "").replace(/^#\/?/, "").split("/");
    showPage(parts[0] || "overview", parts[1], true);
  }
  window.addEventListener("hashchange", function () { if (currentUser) routeFromHash(); });

  function initials(name) {
    var parts = String(name || "").trim().split(/\s+/).filter(Boolean);
    return ((parts[0] || "?")[0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
  }
  function paintAvatar(el, profile) {
    el.innerHTML = "";
    if (profile && profile.avatar) {
      var img = document.createElement("img");
      img.src = profile.avatar;
      img.alt = "";
      el.appendChild(img);
    } else {
      el.textContent = initials((profile && profile.displayName) || currentUser.username);
    }
  }
  function renderCurrentUser() {
    var p = currentUser.profile || {};
    document.getElementById("current-user-username").textContent = p.displayName || currentUser.username;
    document.getElementById("current-user-role").textContent = ROLE_LABELS[currentUser.role] || currentUser.role;
    paintAvatar(document.getElementById("current-user-avatar"), p);
  }

  /* Modo nocturno: per-account preference (server), cached per user in
     this browser so it applies before the account loads next time. */
  var night = { on: false, intensity: 100 };
  var nightSaveTimer = null;
  function nightKey() { return "mg-night:" + (currentUser && currentUser.username); }
  function renderNight() {
    window.MGNightMode.apply(night.on, night.intensity);
    var btn = document.getElementById("night-toggle");
    btn.setAttribute("aria-pressed", night.on ? "true" : "false");
    btn.classList.toggle("is-active", night.on);
    document.getElementById("night-state").textContent = night.on ? "Sí" : "No";
    document.getElementById("night-level").hidden = !night.on;
    document.getElementById("night-intensity").value = String(night.intensity);
    document.getElementById("night-intensity-value").textContent = night.intensity + "%";
  }
  function saveNight() {
    try { localStorage.setItem(nightKey(), JSON.stringify(night)); } catch (e) {}
    clearTimeout(nightSaveTimer);
    nightSaveTimer = setTimeout(function () {
      api("/api/admin/me", { method: "PATCH", body: JSON.stringify({ nightMode: { on: night.on, intensity: night.intensity } }) });
    }, 400);
  }
  function initNight() {
    var cached = null;
    try { cached = JSON.parse(localStorage.getItem(nightKey()) || "null"); } catch (e) {}
    var server = currentUser.prefs && currentUser.prefs.nightMode;
    var src = server || cached || {};
    night = { on: src.on === true, intensity: window.MGNightMode.clampIntensity(src.intensity === undefined ? 100 : src.intensity) };
    try { localStorage.setItem(nightKey(), JSON.stringify(night)); } catch (e) {}
    renderNight();
  }
  document.getElementById("night-toggle").addEventListener("click", function () {
    night.on = !night.on;
    renderNight();
    saveNight();
  });
  document.getElementById("night-intensity").addEventListener("input", function (e) {
    night.intensity = window.MGNightMode.clampIntensity(e.target.value);
    renderNight();
  });
  document.getElementById("night-intensity").addEventListener("change", saveNight);

  function enterDashboard() {
    renderCurrentUser();
    initNight();
    Array.prototype.slice.call(document.querySelectorAll("[data-roles]")).forEach(function (el) {
      el.hidden = !allowed(el);
    });
    show(viewDashboard);
    // Notifications button, badges and push work from every page, not only
    // after opening Astra or WhatsApp.
    if (window.MGSalesWhatsApp) window.MGSalesWhatsApp.init(currentUser);
    if (window.MGReflection) window.MGReflection.init(currentUser);
    if (currentUser.role === "sales") {
      // Sales reps work only in the CRM (their own deals and contacts);
      // lead metrics and the calendar stay with owner/manager, and the
      // server enforces the same split.
      hide(document.getElementById("view-calendar"));
      hide(document.getElementById("ov-act-meetings-btn"));
      document.getElementById("ov-meetings-card").disabled = true;
    } else {
      // The calendar is always on the Resumen page: load it on entry.
      if (calInitialized) { loadCalendarGrid(); loadUpcoming(); } else initCalendarTab();
    }
    routeFromHash();
  }

  /* ------------------------------- Metrics ------------------------------ */
  function loadMetrics() {
    api("/api/admin/metrics").then(function (res) {
      if (!res.ok) return;
      document.getElementById("metric-total").textContent = res.data.total;
      document.getElementById("metric-scheduled").textContent = res.data.scheduled;
      document.getElementById("metric-unscheduled").textContent = res.data.unscheduled;
      document.getElementById("metric-new").textContent = res.data.newLast7Days;
    });
  }

  /* -------------------------------- Leads -------------------------------- */
  var tbody = document.getElementById("leads-tbody");
  var emptyEl = document.getElementById("leads-empty");
  var searchInput = document.getElementById("lead-search");
  var filterBooking = document.getElementById("filter-booking");
  var filterSales = document.getElementById("filter-sales");

  var SALES_LABELS = {
    nuevo: "Nuevo", agendado: "Agendado", contactado: "Contactado",
    en_negociacion: "En negociación", ganado: "Ganado", perdido: "Perdido",
  };

  // lead.bookingStatus -> [pill class, label]
  var BOOKING_PILL = {
    confirmed: ["confirmed", "Agendado"],
    canceled: ["canceled", "Cancelada"],
    pending: ["pending", "Sin agendar"],
  };

  function fmtDate(iso) {
    if (!iso) return "—";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "—";
    return d.toLocaleDateString("es-DO", { year: "numeric", month: "short", day: "numeric" });
  }

  function loadLeads() {
    api("/api/admin/leads").then(function (res) {
      if (!res.ok) return;
      allLeads = res.data.leads || [];
      renderLeads();
    });
  }

  function renderLeads() {
    var q = searchInput.value.trim().toLowerCase();
    var bookingFilter = filterBooking.value;
    var salesFilter = filterSales.value;

    var filtered = allLeads.filter(function (lead) {
      if (bookingFilter && (lead.bookingStatus || "pending") !== bookingFilter) return false;
      if (salesFilter && (lead.salesStatus || "nuevo") !== salesFilter) return false;
      if (q) {
        var hay = [lead.name, lead.company, lead.industry].join(" ").toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });

    tbody.innerHTML = "";
    filtered.forEach(function (lead) {
      var tr = document.createElement("tr");
      tr.innerHTML =
        "<td>" + escapeHtml(lead.name || "—") + "</td>" +
        "<td>" + escapeHtml(lead.company || "—") + "</td>" +
        "<td>" + escapeHtml(lead.industry || "—") + "</td>" +
        "<td>" + fmtDate(lead.receivedAt) + "</td>" +
        "<td><span class=\"admin-pill admin-pill--" + (BOOKING_PILL[lead.bookingStatus] || BOOKING_PILL.pending)[0] + "\">" +
          (BOOKING_PILL[lead.bookingStatus] || BOOKING_PILL.pending)[1] + "</span></td>" +
        "<td><span class=\"admin-pill admin-pill--" + (lead.salesStatus || "nuevo") + "\">" +
          (SALES_LABELS[lead.salesStatus] || "Nuevo") + "</span></td>";
      tr.addEventListener("click", function () { openLead(lead.id); });
      tbody.appendChild(tr);
    });
    emptyEl.hidden = filtered.length > 0;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  searchInput.addEventListener("input", renderLeads);
  filterBooking.addEventListener("change", renderLeads);
  filterSales.addEventListener("change", renderLeads);

  /* ---------------------------- Lead detail modal -------------------------- */
  var modalBackdrop = document.getElementById("lead-modal-backdrop");
  var detailGrid = document.getElementById("lead-detail-grid");
  var leadUpdateForm = document.getElementById("lead-update-form");
  var leadUpdateError = document.getElementById("lead-update-error");
  var currentLeadId = null;

  function detailItem(label, html) {
    var div = document.createElement("div");
    div.className = "admin-detail-item";
    div.innerHTML = "<dt>" + escapeHtml(label) + "</dt><dd>" + html + "</dd>";
    return div;
  }

  function openLead(id) {
    currentLeadId = id;
    hide(leadUpdateError);
    api("/api/admin/lead?id=" + encodeURIComponent(id)).then(function (res) {
      if (!res.ok) return;
      var lead = res.data.lead;
      document.getElementById("lead-modal-title").textContent = lead.name || "Prospecto";
      detailGrid.innerHTML = "";

      var rows = [
        ["Nombre", escapeHtml(lead.name || "—")],
        ["Email", escapeHtml(lead.email || "—")],
        ["WhatsApp", escapeHtml(lead.phone || "—")],
        ["Negocio", escapeHtml(lead.company || "—")],
        ["Industria", escapeHtml(lead.industry || "—")],
        ["Etapa del negocio", escapeHtml(lead.stage || "—")],
        ["Objetivos principales", escapeHtml((lead.objectives || []).join(", ") || "—")],
        ["Inicio deseado", escapeHtml(lead.timeline || "—")],
        ["Instagram", lead.instagram
          ? '<a href="' + escapeHtml(lead.instagram) + '" target="_blank" rel="noopener">' + escapeHtml(lead.instagram) + "</a>"
          : "—"],
        ["Sitio web", lead.website
          ? '<a href="' + escapeHtml(lead.website) + '" target="_blank" rel="noopener">' + escapeHtml(lead.website) + "</a>"
          : "—"],
        ["Consentimiento WhatsApp", lead.whatsappConsent ? "Sí" : "No"],
        ["Fecha de solicitud", fmtDate(lead.receivedAt)],
        ["Cita Calendly", lead.bookingStatus === "confirmed"
          ? "Confirmada" + (lead.calendlyConfirmedAt ? " — " + fmtDate(lead.calendlyConfirmedAt) : "") +
            (lead.serverVerified ? " (verificada por servidor)" : " (confirmación del navegador del visitante)")
          : lead.bookingStatus === "canceled"
            ? "Cancelada" + (lead.calendlyCanceledAt ? " — " + fmtDate(lead.calendlyCanceledAt) : "") +
              (lead.calendlyCancelReason ? " · " + escapeHtml(lead.calendlyCancelReason) : "")
            : "Sin confirmar"],
      ];
      rows.forEach(function (r) { detailGrid.appendChild(detailItem(r[0], r[1])); });

      document.getElementById("lead-sales-status").value = lead.salesStatus || "nuevo";
      var crmInfo = res.data.crm;
      var salesSelect = document.getElementById("lead-sales-status");
      var crmHint = document.getElementById("lead-sales-crm-hint");
      if (crmInfo && crmInfo.stage) {
        salesSelect.disabled = true;
        crmHint.textContent = "Se gestiona en el Pipeline: " + (STAGE_LABELS[crmInfo.stage] || crmInfo.stage) + ".";
        show(crmHint);
      } else {
        salesSelect.disabled = false;
        hide(crmHint);
      }
      document.getElementById("lead-notes").value = lead.notes || "";
      show(modalBackdrop);
    });
  }

  document.getElementById("lead-modal-close").addEventListener("click", function () { hide(modalBackdrop); });
  modalBackdrop.addEventListener("click", function (e) {
    if (e.target === modalBackdrop) hide(modalBackdrop);
  });

  leadUpdateForm.addEventListener("submit", function (e) {
    e.preventDefault();
    hide(leadUpdateError);
    var submitBtn = leadUpdateForm.querySelector("button[type=submit]");
    submitBtn.disabled = true;
    api("/api/admin/lead", {
      method: "PATCH",
      body: JSON.stringify({
        id: currentLeadId,
        salesStatus: document.getElementById("lead-sales-status").value,
        notes: document.getElementById("lead-notes").value,
      }),
    }).then(function (res) {
      submitBtn.disabled = false;
      if (!res.ok) {
        leadUpdateError.textContent = "No se pudo guardar. Intenta de nuevo.";
        show(leadUpdateError);
        return;
      }
      hide(modalBackdrop);
      loadLeads();
    });
  });

  /* ------------------------------ Contacts (CRM) --------------------------- */
  var allContacts = [];
  var crmOwners = [];
  var contactsTbody = document.getElementById("contacts-tbody");
  var contactsEmpty = document.getElementById("contacts-empty");
  var contactSearch = document.getElementById("contact-search");
  var filterOwner = document.getElementById("filter-owner");
  var filterReview = document.getElementById("filter-review");
  var contactModal = document.getElementById("contact-modal-backdrop");
  var contactForm = document.getElementById("contact-form");
  var contactFormError = document.getElementById("contact-form-error");
  var currentContact = null;
  var currentContactOpps = [];

  var ACTIVITY_LABELS = {
    contact_created: "Contacto creado desde una solicitud",
    application: "Nueva solicitud del mismo contacto",
    note: "Nota",
    whatsapp_followup: "Seguimiento por WhatsApp",
    owner_changed: "Responsable cambiado",
    contact_updated: "Datos del contacto actualizados",
    sales_status: "Estado de venta cambiado",
    lead_notes_edited: "Notas internas del prospecto editadas",
    booking_confirmed: "Cita confirmada en Calendly",
    booking_rescheduled: "Cita reprogramada en Calendly",
    booking_canceled: "Cita cancelada en Calendly",
    duplicate_dismissed: "Marcado como persona distinta",
    outreach_linked: "Vinculado a un prospecto de Astra",
    outreach_assigned: "Prospecto de Astra asignado",
    pipeline_contact: "Primer contacto confirmado en Pipeline",
    outreach_stage: "Etapa de prospección cambiada",
    whatsapp_chat_opened: "Se abrió WhatsApp con el borrador (no confirma envío)",
    whatsapp_manual: "Contacto por WhatsApp registrado a mano",
    whatsapp_in: "Mensaje de WhatsApp recibido",
    whatsapp_out: "Mensaje de WhatsApp enviado",
    agent_task: "Trabajo de los agentes",
  };
  var AGENT_NAMES = { business: "Business Smart Agent", content: "Content Creator Agent", video: "Video Editor Agent" };
  var AGENT_EVENTS = { created: "Tarea creada", reopened: "Tarea reabierta", cancelled: "Tarea cancelada", result: "Resultado guardado", review: "Resultado revisado" };
  var FIELD_LABELS = { name: "nombre", email: "email", phone: "WhatsApp", company: "negocio", industry: "industria", instagram: "Instagram", website: "sitio web" };

  function fmtDateTime(iso) {
    if (!iso) return "—";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "—";
    return d.toLocaleString("es-DO", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }

  function safeUrl(u) {
    if (!u) return "";
    var s = String(u).trim();
    if (!/^https?:\/\//i.test(s)) s = "https://" + s.replace(/^@/, "instagram.com/");
    return /^https?:\/\/[^\s"'<>]+$/i.test(s) ? s : "";
  }

  function linkOrText(u) {
    var href = safeUrl(u);
    return href ? '<a href="' + escapeHtml(href) + '" target="_blank" rel="noopener">' + escapeHtml(u) + "</a>" : escapeHtml(u || "—");
  }

  function loadContacts() {
    api("/api/admin/crm?r=contacts").then(function (res) {
      if (!res.ok) return;
      allContacts = res.data.contacts || [];
      document.getElementById("contacts-count").textContent = res.data.total ? "(" + res.data.total + ")" : "";
      var reviewOpt = filterReview.querySelector('option[value="review"]');
      reviewOpt.textContent = "Posibles duplicados (" + (res.data.reviewCount || 0) + ")";
      renderContacts();
    });
    if (currentUser.role === "owner") checkBackfill();
    if (!crmOwners.length) {
      api("/api/admin/crm?r=owners").then(function (res) { if (res.ok) crmOwners = res.data.owners || []; });
    }
  }

  function renderContacts() {
    var q = contactSearch.value.trim().toLowerCase();
    var owner = filterOwner.value;
    var review = filterReview.value;
    var filtered = allContacts.filter(function (c) {
      if (owner === "__me" && c.owner !== currentUser.username) return false;
      if (owner === "__none" && c.owner) return false;
      if (review === "review" && !c.possibleDuplicate) return false;
      if (q) {
        var hay = [c.name, c.company, c.email, c.phone, c.industry].join(" ").toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
    contactsTbody.innerHTML = "";
    filtered.forEach(function (c) {
      var tr = document.createElement("tr");
      if (c.possibleDuplicate) tr.className = "is-flagged";
      tr.innerHTML =
        "<td>" + escapeHtml(c.name || "—") + "</td>" +
        "<td>" + escapeHtml(c.company || "—") + "</td>" +
        "<td>" + escapeHtml(c.email || "—") + "</td>" +
        "<td>" + escapeHtml(c.phone || "—") + "</td>" +
        "<td>" + escapeHtml(c.owner || "Sin asignar") + "</td>" +
        "<td>" + c.applications + "</td>";
      tr.addEventListener("click", function () { openContact(c.id); });
      contactsTbody.appendChild(tr);
    });
    contactsEmpty.hidden = filtered.length > 0;
  }

  contactSearch.addEventListener("input", renderContacts);
  filterOwner.addEventListener("change", renderContacts);
  filterReview.addEventListener("change", renderContacts);

  /* Backfill of leads received before the CRM existed (Owner only). */
  var backfillBox = document.getElementById("crm-backfill");
  var backfillReport = document.getElementById("crm-backfill-report");
  var backfillRunBtn = document.getElementById("crm-backfill-run");

  function checkBackfill() {
    api("/api/admin/crm?r=backfill").then(function (res) {
      if (!res.ok) return;
      var p = res.data.plan;
      var pending = p.contactsToCreate + p.applicationsLinkedToExistingContact + (p.contactsWithoutOpportunity || 0);
      backfillBox.hidden = pending === 0;
      backfillBox.dataset.pending = pending;
    });
  }

  document.getElementById("crm-backfill-plan").addEventListener("click", function () {
    api("/api/admin/crm?r=backfill").then(function (res) {
      if (!res.ok) return;
      var p = res.data.plan;
      backfillReport.innerHTML = "";
      [
        ["Prospectos en el índice", p.leadsInIndex],
        ["Ya vinculados", p.alreadyLinked],
        ["Contactos nuevos a crear", p.contactsToCreate],
        ["Solicitudes repetidas (mismo email)", p.applicationsLinkedToExistingContact],
        ["Negocios detectados", p.companiesReferenced],
        ["Contactos sin oportunidad en el Pipeline", p.contactsWithoutOpportunity || 0],
        ["Vencidos (más de 400 días)", p.leadsExpiredOrMissing],
        ["Para revisar (mismo WhatsApp, otro email)", p.flaggedForReview.length +
          (p.flaggedForReview.length ? " — " + p.flaggedForReview.map(function (f) { return f.name || f.leadId; }).join(", ") : "")],
      ].forEach(function (r) { backfillReport.appendChild(detailItem(r[0], escapeHtml(String(r[1])))); });
      backfillReport.hidden = false;
      backfillRunBtn.hidden = p.contactsToCreate + p.applicationsLinkedToExistingContact + (p.contactsWithoutOpportunity || 0) === 0;
    });
  });

  backfillRunBtn.addEventListener("click", function () {
    if (!window.confirm("¿Vincular los prospectos existentes a contactos? Los registros originales no se modifican.")) return;
    backfillRunBtn.disabled = true;
    function step() {
      api("/api/admin/crm?r=backfill", { method: "POST", body: JSON.stringify({ confirm: "VINCULAR" }) }).then(function (res) {
        if (!res.ok) {
          backfillRunBtn.disabled = false;
          document.getElementById("crm-backfill-text").textContent = "No se pudo completar. Intenta de nuevo; lo ya vinculado se conserva.";
          return;
        }
        if (res.data.result.remaining > 0 && res.data.result.processed > 0) return step();
        backfillRunBtn.disabled = false;
        backfillReport.hidden = true;
        backfillRunBtn.hidden = true;
        loadContacts();
        loadOverview();
      });
    }
    step();
  });

  /* Contact profile */
  function fillContactForm(c) {
    document.getElementById("ct-name").value = c.name || "";
    document.getElementById("ct-email").value = c.email || "";
    document.getElementById("ct-phone").value = c.phone || "";
    document.getElementById("ct-company").value = c.company || "";
    document.getElementById("ct-industry").value = c.industry || "";
    document.getElementById("ct-instagram").value = c.instagram || "";
    document.getElementById("ct-website").value = c.website || "";
    var sel = document.getElementById("ct-owner");
    var names = crmOwners.slice();
    if (c.owner && names.indexOf(c.owner) === -1) names.push(c.owner);
    sel.innerHTML = '<option value="">Sin asignar</option>' + names.map(function (n) {
      return '<option value="' + escapeHtml(n) + '">' + escapeHtml(n) + "</option>";
    }).join("");
    sel.value = c.owner || "";
  }

  function renderActivity(list) {
    var ol = document.getElementById("contact-activity");
    ol.innerHTML = "";
    list.forEach(function (a) {
      var li = document.createElement("li");
      var text = ACTIVITY_LABELS[a.type] || a.type;
      var d = a.data || {};
      if (a.type === "owner_changed") text += ": " + (d.from || "sin asignar") + " → " + (d.to || "sin asignar");
      if (a.type === "stage_changed" || a.type === "opp_created" || a.type === "opp_updated" || a.type === "opp_owner_changed") text = activityText(a);
      if (/^booking_/.test(a.type) || a.type === "contact_created" || a.type === "agent_task") text = activityText(a);
      if (a.type === "sales_status") text += ": " + (SALES_LABELS[d.from] || d.from) + " → " + (SALES_LABELS[d.to] || d.to);
      if (a.type === "contact_updated" && d.fields) text += " (" + d.fields.map(function (f) { return FIELD_LABELS[f] || f; }).join(", ") + ")";
      li.innerHTML = escapeHtml(text) +
        (a.type === "note" ? '<div class="admin-crm-note">' + escapeHtml(d.text || "") + "</div>" : "") +
        (/^whatsapp_(in|out|manual)$/.test(a.type) ? '<div class="admin-crm-note">' + escapeHtml((d.text || "") + (a.type === "whatsapp_manual" ? "" : d.verified ? " · Verificado por la API" : " · Simulación de Preview")) + "</div>" : "") +
        (a.type === "outreach_stage" ? '<div class="admin-crm-note">' + escapeHtml((d.from || "") + " → " + (d.to || "") + (d.note ? ". " + d.note : "")) + "</div>" : "") +
        "<small>" + escapeHtml(fmtDateTime(a.at)) + " · " + escapeHtml(a.by || "sistema") + "</small>";
      ol.appendChild(li);
    });
    if (!list.length) ol.innerHTML = '<li>Sin actividad registrada.</li>';
  }

  function renderQualification(c) {
    var wrap = document.getElementById("contact-qualification");
    wrap.innerHTML = "";
    (c.qualification || []).slice().reverse().forEach(function (q) {
      var div = document.createElement("div");
      div.className = "admin-meeting-row admin-meeting-row--static";
      div.innerHTML =
        '<div class="admin-meeting-row__main">' +
          '<div class="admin-meeting-row__name">Solicitud del ' + escapeHtml(fmtDate(q.receivedAt)) + "</div>" +
          '<div class="admin-meeting-row__sub admin-meeting-row__wrap">' +
            "Etapa: " + escapeHtml(q.stage || "—") + " · Objetivos: " + escapeHtml((q.objectives || []).join(", ") || "—") +
            " · Inicio deseado: " + escapeHtml(q.timeline || "—") + " · WhatsApp: " + (q.whatsappConsent ? "acepta" : "no acepta") +
          "</div></div>";
      wrap.appendChild(div);
    });
  }

  function renderContactLeads(leads) {
    var wrap = document.getElementById("contact-leads");
    wrap.innerHTML = "";
    leads.forEach(function (l) {
      var row = document.createElement("div");
      row.className = "admin-meeting-row";
      var booking = l.bookingStatus === "confirmed"
        ? "Cita confirmada" + (l.serverVerified ? " (verificada por servidor)" : "")
        : l.bookingStatus === "canceled" ? "Cita cancelada" : "Sin cita";
      row.innerHTML =
        '<div class="admin-meeting-row__main">' +
          '<div class="admin-meeting-row__name">' + escapeHtml(fmtDate(l.receivedAt)) + " · " + escapeHtml(SALES_LABELS[l.salesStatus] || "Nuevo") + "</div>" +
          '<div class="admin-meeting-row__sub">' + escapeHtml(booking) + (l.notes ? " · Tiene notas internas" : "") + "</div>" +
        '</div><span class="admin-meeting-row__meet">Abrir prospecto</span>';
      row.addEventListener("click", function () { hide(contactModal); openLead(l.id); });
      wrap.appendChild(row);
    });
    if (!leads.length) wrap.innerHTML = '<p class="admin-empty">Las solicitudes vencieron (más de 400 días); las respuestas se conservan arriba.</p>';
  }

  function openContact(id) {
    hide(contactFormError);
    hide(document.getElementById("contact-note-error"));
    api("/api/admin/crm?r=contact&id=" + encodeURIComponent(id)).then(function (res) {
      if (!res.ok) return;
      var c = res.data.contact;
      currentContact = c;
      document.getElementById("contact-modal-title").textContent = c.name || c.email || "Contacto";
      document.getElementById("contact-modal-sub").textContent =
        (res.data.company ? res.data.company.name + " · " : "") + "Contacto desde " + fmtDate(c.createdAt);
      var dup = document.getElementById("contact-duplicate");
      if ((res.data.duplicates || []).length) {
        document.getElementById("contact-duplicate-text").textContent =
          "Mismo WhatsApp que: " + res.data.duplicates.map(function (d) { return (d.name || "—") + " (" + (d.email || "sin email") + ")"; }).join(", ") + ".";
        show(dup);
      } else hide(dup);
      fillContactForm(c);
      renderQualification(c);
      renderContactLeads(res.data.leads || []);
      renderActivity(res.data.activity || []);
      currentContactOpps = res.data.opportunities || [];
      renderContactOpps(currentContactOpps);
      renderContactTasks(res.data.tasks || []);
      renderContactMeetings(res.data.meetings || [], res.data.meetingsStatus);
      renderContactAppointments(res.data.appointments || []);
      if (window.MGAgents) window.MGAgents.lead(document.getElementById("contact-agents"), "contact=" + encodeURIComponent(c.id));
      renderComms(document.getElementById("contact-comms"), {
        contact: c, wa: res.data.whatsapp, waBlocked: res.data.whatsappBlocked, links: res.data.links || {},
        save: function (fields) { return api("/api/admin/crm?r=links", { method: "PATCH", body: JSON.stringify(Object.assign({ contactId: c.id }, fields)) }); },
      });
      document.getElementById("contact-note").value = "";
      show(contactModal);
    });
  }

  function patchContact(fields) {
    return api("/api/admin/crm?r=contact", {
      method: "PATCH",
      body: JSON.stringify(Object.assign({ id: currentContact.id, version: currentContact.version }, fields)),
    });
  }

  var CONTACT_ERRORS = {
    version_conflict: "Otra persona actualizó este contacto. Se recargaron los datos; revisa y guarda de nuevo.",
    email_in_use: "Ese email ya pertenece a otro contacto.",
    invalid_email: "El email no es válido.",
    invalid_owner: "Ese responsable no tiene una cuenta activa.",
  };

  contactForm.addEventListener("submit", function (e) {
    e.preventDefault();
    hide(contactFormError);
    var btn = contactForm.querySelector("button[type=submit]");
    btn.disabled = true;
    patchContact({
      name: document.getElementById("ct-name").value,
      email: document.getElementById("ct-email").value.trim(),
      phone: document.getElementById("ct-phone").value,
      company: document.getElementById("ct-company").value,
      industry: document.getElementById("ct-industry").value,
      instagram: document.getElementById("ct-instagram").value,
      website: document.getElementById("ct-website").value,
      owner: document.getElementById("ct-owner").value || null,
    }).then(function (res) {
      btn.disabled = false;
      if (!res.ok) {
        contactFormError.textContent = CONTACT_ERRORS[res.data && res.data.error] || "No se pudo guardar. Intenta de nuevo.";
        show(contactFormError);
        if (res.data && res.data.error === "version_conflict") {
          var id = currentContact.id;
          openContact(id);
          setTimeout(function () { show(contactFormError); }, 400);
        }
        return;
      }
      openContact(currentContact.id);
      loadContacts();
    });
  });

  document.getElementById("contact-duplicate-dismiss").addEventListener("click", function () {
    patchContact({ dismissDuplicate: true }).then(function (res) {
      if (res.ok) { openContact(currentContact.id); loadContacts(); }
    });
  });

  document.getElementById("contact-note-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var err = document.getElementById("contact-note-error");
    hide(err);
    var text = document.getElementById("contact-note").value.trim();
    if (!text) return;
    var btn = e.target.querySelector("button[type=submit]");
    btn.disabled = true;
    api("/api/admin/crm?r=note", { method: "POST", body: JSON.stringify({ contactId: currentContact.id, text: text }) }).then(function (res) {
      btn.disabled = false;
      if (!res.ok) { err.textContent = "No se pudo guardar la nota."; show(err); return; }
      openContact(currentContact.id);
    });
  });

  document.getElementById("contact-modal-close").addEventListener("click", function () { hide(contactModal); });
  contactModal.addEventListener("click", function (e) { if (e.target === contactModal) hide(contactModal); });

  /* ------------------------------ Pipeline (CRM) --------------------------- */
  var STAGES = ["nuevo_lead", "contacto_iniciado", "llamada_agendada", "propuesta_enviada", "negociacion", "ganado", "perdido"];
  var STAGE_LABELS = {
    nuevo_lead: "Nuevo lead", contacto_iniciado: "Contacto iniciado", llamada_agendada: "Llamada agendada",
    propuesta_enviada: "Propuesta enviada", negociacion: "Negociación", ganado: "Ganado", perdido: "Perdido",
  };
  var OPP_FIELD_LABELS = { nextAction: "próxima acción", title: "título", value: "valor", currency: "moneda", expectedCloseDate: "cierre esperado", lastContactAt: "último contacto", nextFollowUpAt: "próximo seguimiento", lostReason: "motivo de pérdida" };
  var allOpps = [];
  var currentOpp = null;
  var pipelineBoard = document.getElementById("pipeline-board");
  var pipelineSearch = document.getElementById("pipeline-search");
  var pipelineOwner = document.getElementById("pipeline-owner");
  var pipelineStageMobile = document.getElementById("pipeline-stage-mobile");

  pipelineStageMobile.innerHTML = '<option value="">Todas las etapas</option>' + STAGES.map(function (s) {
    return '<option value="' + s + '">' + STAGE_LABELS[s] + "</option>";
  }).join("");

  ACTIVITY_LABELS.opp_created = "Oportunidad creada";
  ACTIVITY_LABELS.stage_changed = "Etapa cambiada";
  ACTIVITY_LABELS.opp_owner_changed = "Responsable de la oportunidad cambiado";
  ACTIVITY_LABELS.opp_updated = "Oportunidad actualizada";

  function ensureOwners() {
    if (crmOwners.length) return Promise.resolve(crmOwners);
    return api("/api/admin/crm?r=owners").then(function (res) {
      if (res.ok) crmOwners = res.data.owners || [];
      return crmOwners;
    });
  }

  function money(value, currency) {
    if (typeof value !== "number") return "";
    try {
      return new Intl.NumberFormat("es-DO", { style: "currency", currency: currency || "USD", maximumFractionDigits: 0 }).format(value);
    } catch (e) {
      return (currency || "USD") + " " + value;
    }
  }

  function totalsText(totals) {
    var parts = Object.keys(totals || {}).map(function (c) { return money(totals[c], c); });
    return parts.join(" + ");
  }

  function todayStr() {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  function fmtDay(iso) {
    if (!iso) return "";
    var d = new Date(iso + "T12:00:00");
    return isNaN(d.getTime()) ? iso : d.toLocaleDateString("es-DO", { month: "short", day: "numeric" });
  }

  function activityText(a) {
    var d = a.data || {};
    var text = ACTIVITY_LABELS[a.type] || a.type;
    if (a.type === "contact_created" && d.source === "manual") text = "Contacto creado a mano";
    if (a.type === "contact_created" && /^cal-/.test(d.leadId || "")) text = "Contacto creado desde una reserva en Calendly";
    if (/^booking_/.test(a.type) && d.start) text += " · " + fmtDateTime(d.start);
    if (a.type === "stage_changed") text += ": " + (STAGE_LABELS[d.from] || d.from) + " → " + (STAGE_LABELS[d.to] || d.to);
    if (a.type === "opp_owner_changed" || a.type === "owner_changed") text += ": " + (d.from || "sin asignar") + " → " + (d.to || "sin asignar");
    if (a.type === "opp_updated" && d.fields) text += " (" + d.fields.map(function (f) { return OPP_FIELD_LABELS[f] || f; }).join(", ") + ")";
    if (a.type === "opp_created" && d.title) text += ": " + d.title;
    if (a.type === "agent_task") text = (AGENT_EVENTS[d.event] || text) + " · " + (AGENT_NAMES[d.agent] || d.agent);
    if (a.type === "whatsapp_followup" && d.template) text += ": " + d.template;
    if (a.type === "pipeline_contact") text += " · " + (d.channelLabel || "") + (d.action === "created" ? " · oportunidad creada" : d.action === "advanced" ? " · movida a Contacto iniciado" : " · etapa conservada");
    return text;
  }

  /* Overview on the main dashboard */
  var ovPeriod = "month";
  var PERIOD_NOTES = { month: "este mes", "30d": "últimos 30 días", quarter: "este trimestre", year: "este año", all: "desde el inicio" };

  function greetingText() {
    var h = new Date().getHours();
    var part = h < 12 ? "Buenos días" : h < 19 ? "Buenas tardes" : "Buenas noches";
    var p = currentUser.profile || {};
    var first = String(p.displayName || currentUser.username || "").trim().split(/\s+/)[0];
    return part + (first ? ", " + first : "");
  }

  // Calendar window for a period, in the browser's local time.
  function periodWindow(period) {
    var now = new Date();
    var y = now.getFullYear(), m = now.getMonth();
    if (period === "month") return { start: new Date(y, m, 1), end: new Date(y, m + 1, 1) };
    if (period === "quarter") { var q = Math.floor(m / 3) * 3; return { start: new Date(y, q, 1), end: new Date(y, q + 3, 1) }; }
    if (period === "year") return { start: new Date(y, 0, 1), end: new Date(y + 1, 0, 1) };
    if (period === "30d") return { start: addDays(startOfDay(now), -29), end: addDays(startOfDay(now), 1) };
    return { start: addDays(startOfDay(now), -365), end: addDays(startOfDay(now), 120) };
  }

  function moneyLines(totals) {
    var keys = Object.keys(totals || {});
    if (!keys.length) return "";
    keys.sort(function (x) { return x === "USD" ? -1 : 1; });
    return keys.map(function (c) { return money(totals[c], c); }).join(" · ");
  }

  function setKpi(id, value, note, noteId) {
    var el = document.getElementById(id);
    el.classList.remove("is-loading");
    el.textContent = value;
    if (noteId) document.getElementById(noteId).textContent = note;
  }

  function loadOverview() {
    document.getElementById("ov-greeting").textContent = greetingText();
    document.getElementById("ov-date").textContent = new Date().toLocaleDateString("es-DO", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    ["ov-open-value", "ov-won-value", "ov-active", "ov-meetings"].forEach(function (id) { document.getElementById(id).classList.add("is-loading"); });
    var periodLabel = PERIOD_NOTES[ovPeriod];
    api("/api/admin/crm?r=overview&period=" + encodeURIComponent(ovPeriod)).then(function (res) {
      if (!res.ok) {
        ["ov-open-value", "ov-won-value", "ov-active"].forEach(function (id) { setKpi(id, "—"); });
        toast("No se pudo cargar el resumen.", "error");
        return;
      }
      var e = res.data.executive || {};
      var s = res.data.summary;
      var openText = moneyLines(e.openValue);
      setKpi("ov-open-value", openText || (e.openCount ? "Sin valores" : "US$0"),
        e.openWithoutValue ? e.openWithoutValue + " de " + e.openCount + " sin valor registrado" : "Valor actual", "ov-open-note");
      var wonText = moneyLines(e.wonValue);
      setKpi("ov-won-value", wonText || (e.wonCount ? "Sin valores" : "US$0"),
        e.wonCount + " ganada" + (e.wonCount === 1 ? "" : "s") + " · " + periodLabel + (e.wonWithoutValue ? " · " + e.wonWithoutValue + " sin valor" : ""), "ov-won-note");
      var pos = res.data.wonPosition;
      var posEl = document.getElementById("ov-won-pos");
      posEl.hidden = !(pos && pos.contractedUsdCents > 0);
      if (pos && pos.contractedUsdCents > 0) {
        posEl.innerHTML = '<span><b>Cobrado</b> ' + escapeHtml(usd(pos.collectedUsdCents)) + '</span><span><b>Por cobrar</b> ' + escapeHtml(usd(pos.balanceUsdCents)) + "</span>";
      }
      setKpi("ov-active", String(e.openCount || 0), res.data.scope === "mine" ? "Asignadas a ti" : "En curso ahora", "ov-active-note");
      document.getElementById("crm-overview-scope").textContent = res.data.scope === "mine" ? "(mis oportunidades)" : "";
      document.getElementById("ov-act-followups").textContent = (s.overdueFollowUps || 0) + (s.dueTodayFollowUps || 0);
      document.getElementById("ov-act-proposals").textContent = e.proposalsAwaiting || 0;
      document.getElementById("ov-act-tasks").textContent = res.data.tasks ? res.data.tasks.overdue : "—";
      markZero();

      var max = 1;
      STAGES.forEach(function (st) { max = Math.max(max, s.stages[st].count); });
      var bar = document.getElementById("crm-stage-summary");
      bar.innerHTML = "";
      STAGES.forEach(function (st) {
        var b = s.stages[st];
        var row = document.createElement("button");
        row.type = "button";
        row.className = "admin-crm-stagebar__row admin-crm-stagebar__row--" + st;
        var meta = b.count + (b.valued ? " · " + totalsText(b.totals) : "");
        row.innerHTML = "<span>" + STAGE_LABELS[st] + '</span><span class="admin-crm-stagebar__track"><span class="admin-crm-stagebar__fill" style="width:' +
          Math.round((b.count / max) * 100) + '%"></span></span><span class="admin-crm-stagebar__meta">' + escapeHtml(meta) + "</span>";
        row.addEventListener("click", function () { goTo("pipeline", "stage:" + st); });
        bar.appendChild(row);
      });
      var ol = document.getElementById("crm-recent-activity");
      ol.innerHTML = "";
      (res.data.activity || []).slice(0, 8).forEach(function (a) {
        var li = document.createElement("li");
        li.innerHTML = "<strong>" + escapeHtml(a.contactName || "Contacto") + "</strong> · " + escapeHtml(activityText(a)) +
          "<small>" + escapeHtml(fmtDateTime(a.at)) + " · " + escapeHtml(a.by || "sistema") + "</small>";
        li.tabIndex = 0;
        li.className = "is-clickable";
        li.addEventListener("click", function () { openContact(a.contactId); });
        li.addEventListener("keydown", function (ev) { if (ev.key === "Enter") openContact(a.contactId); });
        ol.appendChild(li);
      });
      if (!(res.data.activity || []).length) ol.innerHTML = '<li class="mg-empty-li">Sin actividad todavía.</li>';
    });

    // Meetings: the same endpoint the calendar uses.
    if (currentUser.role === "sales") {
      setKpi("ov-meetings", "—", "Sin acceso al calendario", "ov-meetings-note");
      return;
    }
    var win = periodWindow(ovPeriod);
    calendarEvents(win.start, win.end).then(function (res) {
      if (!res.ok) { setKpi("ov-meetings", "—", "Calendario no disponible", "ov-meetings-note"); return; }
      var events = (res.data.events || []).filter(function (ev) { return ev.status !== "canceled"; });
      var now = Date.now();
      var upcoming = events.filter(function (ev) { return Date.parse(ev.startTime) >= now; }).length;
      setKpi("ov-meetings", String(events.length),
        (ovPeriod === "all" ? "últimos 12 meses y próximas" : periodLabel) + " · " + upcoming + " próxima" + (upcoming === 1 ? "" : "s") +
        (res.data.configured === false ? " · Calendly no conectado" : ""), "ov-meetings-note");
      var todayKey = dateKey(new Date());
      var today = events.filter(function (ev) { return dateKey(new Date(ev.startTime)) === todayKey; });
      document.getElementById("ov-act-meetings").textContent = today.length;
      var next = today.filter(function (ev) { return Date.parse(ev.startTime) >= now; })[0];
      document.getElementById("ov-act-meetings-next").textContent = next ? "Próxima: " + fmtTime(next.startTime) + " · " + (next.company || next.inviteeName || next.eventName || "") : "Calendario";
      markZero();
    });
  }

  function markZero() {
    Array.prototype.slice.call(document.querySelectorAll(".mg-action")).forEach(function (b) {
      var n = b.querySelector(".mg-action__count").textContent;
      b.classList.toggle("is-zero", n === "0");
      b.classList.toggle("is-alert", n !== "0" && n !== "—" && (b.getAttribute("data-focus") === "overdue" || b.getAttribute("data-focus") === "followups"));
    });
  }

  Array.prototype.slice.call(document.querySelectorAll("[data-period]")).forEach(function (btn) {
    btn.addEventListener("click", function () {
      ovPeriod = btn.getAttribute("data-period");
      document.querySelectorAll("[data-period]").forEach(function (b) { b.classList.toggle("is-active", b === btn); });
      loadOverview();
    });
  });

  // Indicators open the page they summarize, already filtered.
  function goTo(page, focus) {
    if (page === "pipeline") pipelineFocusPending = focus || "";
    if (page === "tasks" && focus) document.getElementById("tasks-view").value = focus;
    if (page === "calendar" && focus === "today") calAnchor = new Date();
    showPage(page);
    if (page === "calendar" && focus === "today") showDayMeetingsFor(new Date());
  }
  Array.prototype.slice.call(document.querySelectorAll("[data-go]")).forEach(function (btn) {
    btn.addEventListener("click", function () { goTo(btn.getAttribute("data-go"), btn.getAttribute("data-focus")); });
  });

  /* Board */
  var pipelineFocusPending = null;
  var pipelineFocus = document.getElementById("pipeline-focus");
  var pipelineStageFocus = "";

  function loadPipeline() {
    ensureOwners().then(function (owners) {
      if (pipelineOwner.dataset.filled || currentUser.role === "sales") return;
      pipelineOwner.dataset.filled = "1";
      owners.forEach(function (u) {
        var opt = document.createElement("option");
        opt.value = u;
        opt.textContent = u;
        pipelineOwner.appendChild(opt);
      });
    });
    if (pipelineFocusPending !== null) {
      var f = pipelineFocusPending;
      pipelineFocusPending = null;
      pipelineStageFocus = f.indexOf("stage:") === 0 ? f.slice(6) : "";
      pipelineFocus.value = f === "followups" || f === "proposals" ? f : "";
      pipelineStageMobile.value = pipelineStageFocus;
      pipelineSearch.value = "";
    }
    if (!allOpps.length) pipelineBoard.innerHTML = '<div class="mg-loading">Cargando oportunidades…</div>';
    api("/api/admin/crm?r=pipeline").then(function (res) {
      if (!res.ok) {
        pipelineBoard.innerHTML = '<div class="mg-error-state">No se pudo cargar el pipeline. <button type="button" class="admin-btn admin-btn--ghost admin-btn--xs">Reintentar</button></div>';
        pipelineBoard.querySelector("button").addEventListener("click", loadPipeline);
        return;
      }
      allOpps = res.data.opportunities || [];
      renderPipeline();
    });
  }

  function dueClass(next) {
    if (!next) return "";
    var t = todayStr();
    return next < t ? " admin-kanban__due--late" : next === t ? " admin-kanban__due--today" : "";
  }

  function renderPipeline() {
    var q = pipelineSearch.value.trim().toLowerCase();
    var owner = pipelineOwner.value;
    var onlyStage = pipelineStageMobile.value;
    var focus = pipelineFocus.value;
    var today = todayStr();
    var visible = allOpps.filter(function (o) {
      if (owner === "__me" && o.owner !== currentUser.username) return false;
      if (owner === "__none" && o.owner) return false;
      if (owner && owner.indexOf("__") !== 0 && o.owner !== owner) return false;
      if (focus === "followups" && !(pipelineIsOpen(o) && o.nextFollowUpAt && o.nextFollowUpAt <= today)) return false;
      if (focus === "proposals" && o.stage !== "propuesta_enviada") return false;
      if (q) {
        var c = o.contact || {};
        var hay = [o.title, c.name, c.company, c.email, o.owner, o.nextAction].join(" ").toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
    pipelineBoard.innerHTML = "";
    document.getElementById("pipeline-count").textContent = "(" + visible.length + (visible.length !== allOpps.length ? " de " + allOpps.length : "") + ")";
    STAGES.forEach(function (st) {
      if (onlyStage && st !== onlyStage) return;
      var items = visible.filter(function (o) { return o.stage === st; });
      var totals = {};
      var valued = 0;
      items.forEach(function (o) { if (typeof o.value === "number") { valued++; totals[o.currency] = (totals[o.currency] || 0) + o.value; } });
      var col = document.createElement("section");
      col.className = "admin-kanban__col admin-kanban__col--" + st;
      col.dataset.stage = st;
      col.setAttribute("aria-label", STAGE_LABELS[st]);
      col.innerHTML = '<div class="admin-kanban__head"><span class="admin-kanban__title">' + STAGE_LABELS[st] +
        '<span class="admin-kanban__count">' + items.length + '</span></span><span class="admin-kanban__meta">' +
        escapeHtml(Object.keys(totals).length ? moneyLines(totals) : items.length ? "Sin valor" : "—") + "</span></div>";
      var body = document.createElement("div");
      body.className = "admin-kanban__body";
      items.forEach(function (o) { body.appendChild(oppCard(o)); });
      if (!items.length) body.innerHTML = '<div class="admin-kanban__empty">Sin oportunidades</div>';
      col.appendChild(body);
      col.addEventListener("dragover", function (e) { e.preventDefault(); col.classList.add("is-drop"); });
      col.addEventListener("dragleave", function (e) { if (!col.contains(e.relatedTarget)) col.classList.remove("is-drop"); });
      col.addEventListener("drop", function (e) {
        e.preventDefault();
        col.classList.remove("is-drop");
        var id = e.dataTransfer.getData("text/plain");
        var opp = allOpps.find(function (x) { return x.id === id; });
        if (opp && opp.stage !== st) changeStage(opp, st);
      });
      pipelineBoard.appendChild(col);
    });
    document.getElementById("pipeline-empty").hidden = visible.length > 0 || !allOpps.length;
    if (!allOpps.length) document.getElementById("pipeline-empty").hidden = false;
  }

  function pipelineIsOpen(o) { return o.stage !== "ganado" && o.stage !== "perdido"; }

  function oppCard(o) {
    var c = o.contact || {};
    var card = document.createElement("article");
    card.className = "admin-kanban__card";
    card.draggable = true;
    card.tabIndex = 0;
    card.setAttribute("aria-label", (c.company || o.title) + ", " + STAGE_LABELS[o.stage]);
    var business = c.company || o.title || c.name || "Oportunidad";
    var person = c.name && c.name !== business ? c.name : (o.title !== business ? o.title : "");
    card.innerHTML =
      '<div class="admin-kanban__top"><div class="admin-kanban__name">' + escapeHtml(business) + "</div>" +
      '<div class="admin-kanban__value">' + escapeHtml(money(o.value, o.currency) || "Sin valor") + "</div></div>" +
      (person ? '<div class="admin-kanban__sub">' + escapeHtml(person) + "</div>" : "") +
      '<div class="admin-kanban__action' + (o.nextAction ? "" : " is-empty") + '">' + escapeHtml(o.nextAction || "Sin próxima acción") + "</div>" +
      '<div class="admin-kanban__row"><span class="admin-kanban__owner"><span class="mg-avatar mg-avatar--xs" aria-hidden="true">' + escapeHtml(initials(o.owner || "?")) + "</span>" +
      escapeHtml(o.owner || "Sin asignar") + "</span>" +
      '<span class="' + dueClass(o.nextFollowUpAt).trim() + '">' + (o.nextFollowUpAt ? escapeHtml(fmtDay(o.nextFollowUpAt)) : "Sin fecha") + "</span></div>";
    var label = document.createElement("label");
    label.className = "admin-kanban__move";
    label.innerHTML = "<span>Mover a</span>";
    var sel = document.createElement("select");
    sel.setAttribute("aria-label", "Mover a otra etapa");
    sel.innerHTML = STAGES.map(function (s) { return '<option value="' + s + '">' + STAGE_LABELS[s] + "</option>"; }).join("");
    sel.value = o.stage;
    sel.addEventListener("click", function (e) { e.stopPropagation(); });
    sel.addEventListener("keydown", function (e) { e.stopPropagation(); });
    sel.addEventListener("change", function () { changeStage(o, sel.value); });
    label.appendChild(sel);
    label.addEventListener("click", function (e) { e.stopPropagation(); });
    card.appendChild(label);
    card.addEventListener("dragstart", function (e) {
      e.dataTransfer.setData("text/plain", o.id);
      e.dataTransfer.effectAllowed = "move";
      card.classList.add("is-dragging");
      pipelineBoard.classList.add("is-dragging");
    });
    card.addEventListener("dragend", function () { card.classList.remove("is-dragging"); pipelineBoard.classList.remove("is-dragging"); });
    card.addEventListener("click", function () { openOpp(o.id); });
    card.addEventListener("keydown", function (e) { if (e.key === "Enter" && e.target === card) openOpp(o.id); });
    return card;
  }

  function oppErrorText(err) {
    return {
      version_conflict: "Otra persona cambió esta oportunidad. Se recargaron los datos.",
      open_opportunity_exists: "Este contacto ya tiene otra oportunidad abierta.",
      invalid_value: "El valor debe ser un número positivo.",
      invalid_date: "Revisa las fechas.",
      invalid_owner: "Ese responsable no tiene una cuenta activa.",
      owner_change_forbidden: "Solo un Owner o Manager puede reasignar.",
      invalid_title: "El título es obligatorio.",
      deal_has_project: "Esta oportunidad ya tiene un proyecto de cliente; se queda en Ganado.",
    }[err] || "No se pudo guardar. Intenta de nuevo.";
  }

  function changeStage(o, stage) {
    var fields = { stage: stage };
    if (stage === "perdido") {
      var reason = window.prompt("Motivo de pérdida (opcional):", o.lostReason || "");
      if (reason === null) { renderPipeline(); return; }
      fields.lostReason = reason;
    }
    var prev = o.stage;
    o.stage = stage; // optimistic: the card moves at once
    renderPipeline();
    api("/api/admin/crm?r=opp", { method: "PATCH", body: JSON.stringify(Object.assign({ id: o.id, version: o.version }, fields)) }).then(function (res) {
      if (!res.ok) {
        o.stage = prev;
        toast(oppErrorText(res.data && res.data.error), "error");
      } else {
        toast("Movida a " + STAGE_LABELS[stage] + ".", "success");
      }
      loadPipeline();
      loadOverview();
    });
  }

  pipelineSearch.addEventListener("input", renderPipeline);
  pipelineOwner.addEventListener("change", renderPipeline);
  pipelineStageMobile.addEventListener("change", renderPipeline);
  pipelineFocus.addEventListener("change", renderPipeline);

  /* Opportunity modal */
  var oppModal = document.getElementById("opp-modal-backdrop");
  var oppForm = document.getElementById("opp-form");
  var oppFormError = document.getElementById("opp-form-error");
  document.getElementById("op-stage").innerHTML = STAGES.map(function (s) { return '<option value="' + s + '">' + STAGE_LABELS[s] + "</option>"; }).join("");
  document.getElementById("op-stage").addEventListener("change", function (e) {
    document.getElementById("op-lost-wrap").hidden = e.target.value !== "perdido";
  });

  function loadOppActivity(o) {
    api("/api/admin/crm?r=contact&id=" + encodeURIComponent(o.contactId)).then(function (cr) {
      var list = cr.ok ? (cr.data.activity || []).filter(function (a) { return a.data && a.data.oppId === o.id; }) : [];
      var ol = document.getElementById("opp-activity");
      ol.innerHTML = "";
      list.forEach(function (a) {
        var li = document.createElement("li");
        li.innerHTML = escapeHtml(activityText(a)) + "<small>" + escapeHtml(fmtDateTime(a.at)) + " · " + escapeHtml(a.by || "sistema") + "</small>";
        ol.appendChild(li);
      });
      if (!list.length) ol.innerHTML = "<li>Sin cambios registrados.</li>";
    });
  }

  function openOpp(id) {
    hide(oppFormError);
    Promise.all([ensureOwners(), api("/api/admin/crm?r=pipeline")]).then(function (r) {
      var res = r[1];
      if (!res.ok) return;
      allOpps = res.data.opportunities || [];
      var o = allOpps.find(function (x) { return x.id === id; });
      if (!o) return;
      currentOpp = o;
      var c = o.contact || {};
      document.getElementById("opp-modal-title").textContent = o.title;
      var link = document.getElementById("opp-modal-contact");
      link.textContent = (c.name || "Contacto") + (c.company ? " · " + c.company : "");
      link.onclick = function (e) { e.preventDefault(); hide(oppModal); openContact(o.contactId); };
      document.getElementById("op-title").value = o.title || "";
      document.getElementById("op-stage").value = o.stage;
      var sel = document.getElementById("op-owner");
      var names = crmOwners.slice();
      if (o.owner && names.indexOf(o.owner) === -1) names.push(o.owner);
      sel.innerHTML = '<option value="">Sin asignar</option>' + names.map(function (n) { return '<option value="' + escapeHtml(n) + '">' + escapeHtml(n) + "</option>"; }).join("");
      sel.value = o.owner || "";
      sel.disabled = currentUser.role === "sales";
      document.getElementById("op-value").value = typeof o.value === "number" ? String(o.value) : "";
      document.getElementById("op-currency").value = o.currency || "USD";
      document.getElementById("op-close").value = o.expectedCloseDate || "";
      document.getElementById("op-last").value = o.lastContactAt || "";
      document.getElementById("op-next").value = o.nextFollowUpAt || "";
      document.getElementById("op-action").value = o.nextAction || "";
      document.getElementById("op-lost").value = o.lostReason || "";
      document.getElementById("op-lost-wrap").hidden = o.stage !== "perdido";
      renderWonSection(o);
      loadOppActivity(o);
      hide(contactModal);
      show(oppModal);
    });
  }

  oppForm.addEventListener("submit", function (e) {
    e.preventDefault();
    hide(oppFormError);
    var btn = oppForm.querySelector("button[type=submit]");
    btn.disabled = true;
    var fields = {
      id: currentOpp.id, version: currentOpp.version,
      title: document.getElementById("op-title").value,
      stage: document.getElementById("op-stage").value,
      value: document.getElementById("op-value").value.trim(),
      currency: document.getElementById("op-currency").value,
      expectedCloseDate: document.getElementById("op-close").value,
      lastContactAt: document.getElementById("op-last").value,
      nextFollowUpAt: document.getElementById("op-next").value,
      nextAction: document.getElementById("op-action").value,
      lostReason: document.getElementById("op-lost").value,
    };
    if (currentUser.role !== "sales") fields.owner = document.getElementById("op-owner").value || null;
    api("/api/admin/crm?r=opp", { method: "PATCH", body: JSON.stringify(fields) }).then(function (res) {
      btn.disabled = false;
      if (!res.ok) {
        oppFormError.textContent = oppErrorText(res.data && res.data.error);
        show(oppFormError);
        return;
      }
      loadPipeline();
      loadOverview();
      // A newly won deal stays open so staff see payment + onboarding.
      if (res.data.opp && res.data.opp.stage === "ganado") openOpp(res.data.opp.id);
      else hide(oppModal);
    });
  });

  /* Won deal -> payment record + client onboarding (Phase D).
     Owner/manager only (the server refuses sales). Sales stage, payment
     and the delivery project stay three separate records. */
  var PAYMENT_LABELS = { sin_registrar: "Sin registrar", pendiente: "Pendiente", parcial: "Pago parcial", pagado: "Pagado" };
  ACTIVITY_LABELS.payment_status_changed = "Estado de pago cambiado";
  ACTIVITY_LABELS.onboarding_started = "Onboarding iniciado";
  ACTIVITY_LABELS.onboarding_updated = "Onboarding actualizado";
  ACTIVITY_LABELS.project_created = "Proyecto del cliente creado";
  ACTIVITY_LABELS.project_linked = "Proyecto existente vinculado";
  var ONB_ERRORS = {
    version_conflict: "Otra persona cambió esta oportunidad. Vuelve a abrirla.",
    deal_not_won: "Solo una oportunidad Ganada puede pasar a onboarding.",
    onboarding_not_started: "Guarda primero el onboarding.",
    onboarding_requirements_missing: "Faltan el alcance, la fecha de inicio o las confirmaciones.",
    onboarding_already_linked: "Esta oportunidad ya tiene un proyecto.",
    invalid_client_id: "El ID solo admite minúsculas, números y guiones (2 a 64).",
    invalid_username: "Usuario: 3 a 32 caracteres (minúsculas, números, . _ -).",
    weak_password: "La contraseña debe tener al menos 10 caracteres.",
    user_exists: "Ese usuario del portal ya existe.",
    client_id_exists: "Ya existe un proyecto con ese ID. Usa «Vincular proyecto existente».",
    project_linked_to_other_deal: "Ese proyecto ya está vinculado a otra oportunidad.",
    project_not_found: "Elige un proyecto existente.",
    invalid_template: "Plantilla no válida.",
    start_date_required: "Esta plantilla necesita la fecha de inicio acordada.",
    invalid_date: "Revisa la fecha de inicio.",
    invalid_payment_status: "Estado de pago no válido.",
  };
  function onbError(el, err) { el.textContent = ONB_ERRORS[err] || "No se pudo guardar. Intenta de nuevo."; show(el); }
  var onbTemplatesLoaded = false;
  var onbMode = "create";

  function setOnbMode(mode) {
    onbMode = mode;
    Array.prototype.slice.call(document.querySelectorAll("[data-onb-mode]")).forEach(function (b) {
      b.classList.toggle("is-active", b.getAttribute("data-onb-mode") === mode);
    });
    document.getElementById("onb-create-form").hidden = mode !== "create";
    document.getElementById("onb-link-form").hidden = mode !== "link";
  }
  Array.prototype.slice.call(document.querySelectorAll("[data-onb-mode]")).forEach(function (b) {
    b.addEventListener("click", function () { setOnbMode(b.getAttribute("data-onb-mode")); });
  });

  function slugify(s) {
    return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
  }

  function renderWonSection(o) {
    var section = document.getElementById("opp-won");
    var allowed = currentUser.role === "owner" || currentUser.role === "manager";
    if (!allowed || o.stage !== "ganado") { hide(section); return; }
    show(section);
    var finOk = currentUser.finance && (currentUser.finance.ver || currentUser.finance.ingresos);
    document.getElementById("opp-fin").hidden = !finOk;
    document.getElementById("opp-pay-manual").hidden = Boolean(finOk);
    if (finOk) renderClientFin(document.getElementById("opp-fin-body"), o.id, function () { loadPipeline(); loadOverview(); });
    ["op-pay-error", "onb-error", "onb-create-error", "onb-link-error"].forEach(function (id) { hide(document.getElementById(id)); });
    var pay = o.payment || {};
    document.getElementById("op-pay-status").value = pay.status || "sin_registrar";
    document.getElementById("op-pay-note").value = pay.note || "";
    document.getElementById("op-pay-meta").textContent = pay.updatedAt
      ? "Registrado por " + (pay.updatedBy || "—") + " · " + fmtDateTime(pay.updatedAt)
      : "Ningún pago registrado. Ganado no significa pagado.";

    var ob = o.onboarding || {};
    var linked = Boolean(o.projectClientId);
    document.getElementById("onb-scope").value = ob.scope || "";
    document.getElementById("onb-start").value = ob.agreedStartDate || "";
    document.getElementById("onb-scope-ok").checked = !!ob.scopeConfirmed;
    document.getElementById("onb-req-ok").checked = !!ob.requirementsReceived;
    ["onb-scope", "onb-start", "onb-scope-ok", "onb-req-ok"].forEach(function (id) { document.getElementById(id).disabled = linked; });
    document.getElementById("onb-save").hidden = linked;
    var status = document.getElementById("onb-status");
    if (linked) status.textContent = "Onboarding completado por " + (ob.completedBy || "—") + " · " + fmtDateTime(ob.completedAt);
    else if (ob.status === "ready") status.textContent = "Listo: ya puedes crear o vincular el proyecto del cliente.";
    else if (ob.startedAt) status.textContent = "Borrador: completa el alcance, la fecha y ambas confirmaciones.";
    else status.textContent = "Onboarding sin iniciar.";

    document.getElementById("onb-project").hidden = linked || ob.status !== "ready";
    document.getElementById("onb-linked").hidden = !linked;
    if (linked) {
      document.getElementById("onb-linked-name").textContent = o.projectClientId;
      api("/api/admin/crm?r=onboarding").then(function (res) {
        if (!res.ok) return;
        var p = (res.data.projects || []).find(function (x) { return x.clientId === o.projectClientId; });
        if (p) document.getElementById("onb-linked-name").textContent = p.businessName + " · " + p.clientId;
      });
      return;
    }
    if (ob.status !== "ready") return;
    setOnbMode(onbMode);
    var c = o.contact || {};
    var biz = document.getElementById("onb-business");
    biz.value = c.company || "";
    document.getElementById("onb-client-id").value = slugify(c.company || c.name || "");
    document.getElementById("onb-username").value = "";
    document.getElementById("onb-password").value = "";
    if (!onbTemplatesLoaded) {
      api("/api/admin/clients?templates=1").then(function (res) {
        if (!res.ok) return;
        onbTemplatesLoaded = true;
        var sel = document.getElementById("onb-template");
        (res.data.templates || []).forEach(function (t) {
          var opt = document.createElement("option");
          opt.value = t.key;
          opt.textContent = t.label;
          sel.appendChild(opt);
        });
      });
    }
    api("/api/admin/crm?r=onboarding").then(function (res) {
      var sel = document.getElementById("onb-link-select");
      sel.innerHTML = "";
      var free = res.ok ? (res.data.projects || []).filter(function (p) { return !p.linkedOpportunityId; }) : [];
      if (!free.length) { sel.innerHTML = '<option value="">No hay proyectos sin vincular</option>'; return; }
      sel.innerHTML = '<option value="">Elige un proyecto…</option>' + free.map(function (p) {
        return '<option value="' + escapeHtml(p.clientId) + '">' + escapeHtml(p.businessName + " · " + p.clientId) + "</option>";
      }).join("");
    });
  }

  function afterOnb(res, errEl) {
    if (!res.ok) { onbError(errEl, res.data && res.data.error); return false; }
    var o = Object.assign({}, res.data.opp, { contact: currentOpp.contact });
    currentOpp = o;
    allOpps = allOpps.map(function (x) { return x.id === o.id ? o : x; });
    renderWonSection(o);
    loadOppActivity(o);
    loadPipeline();
    loadOverview();
    return true;
  }

  document.getElementById("opp-payment-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var btn = this.querySelector("button[type=submit]");
    btn.disabled = true;
    api("/api/admin/crm?r=payment", { method: "PATCH", body: JSON.stringify({
      id: currentOpp.id, version: currentOpp.version,
      status: document.getElementById("op-pay-status").value,
      note: document.getElementById("op-pay-note").value,
    }) }).then(function (res) { btn.disabled = false; afterOnb(res, document.getElementById("op-pay-error")); });
  });

  document.getElementById("onb-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var btn = document.getElementById("onb-save");
    btn.disabled = true;
    api("/api/admin/crm?r=onboarding", { method: "POST", body: JSON.stringify({
      oppId: currentOpp.id, version: currentOpp.version, action: "save",
      scope: document.getElementById("onb-scope").value,
      agreedStartDate: document.getElementById("onb-start").value,
      scopeConfirmed: document.getElementById("onb-scope-ok").checked,
      requirementsReceived: document.getElementById("onb-req-ok").checked,
    }) }).then(function (res) { btn.disabled = false; afterOnb(res, document.getElementById("onb-error")); });
  });

  document.getElementById("onb-create-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var btn = this.querySelector("button[type=submit]");
    var clientId = document.getElementById("onb-client-id").value.trim().toLowerCase();
    if (!window.confirm("¿Crear el proyecto «" + clientId + "» para esta oportunidad? No se puede crear un segundo proyecto para la misma oportunidad.")) return;
    btn.disabled = true;
    var body = {
      oppId: currentOpp.id, version: currentOpp.version, action: "create", clientId: clientId,
      businessName: document.getElementById("onb-business").value,
      template: document.getElementById("onb-template").value || undefined,
    };
    var u = document.getElementById("onb-username").value.trim();
    var pw = document.getElementById("onb-password").value;
    if (u || pw) { body.username = u; body.password = pw; }
    api("/api/admin/crm?r=onboarding", { method: "POST", body: JSON.stringify(body) }).then(function (res) {
      btn.disabled = false;
      document.getElementById("onb-password").value = "";
      afterOnb(res, document.getElementById("onb-create-error"));
    });
  });

  document.getElementById("onb-link-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var clientId = document.getElementById("onb-link-select").value;
    if (!clientId) { onbError(document.getElementById("onb-link-error"), "project_not_found"); return; }
    if (!window.confirm("¿Vincular el proyecto «" + clientId + "» a esta oportunidad?")) return;
    var btn = this.querySelector("button[type=submit]");
    btn.disabled = true;
    api("/api/admin/crm?r=onboarding", { method: "POST", body: JSON.stringify({
      oppId: currentOpp.id, version: currentOpp.version, action: "link", clientId: clientId,
    }) }).then(function (res) { btn.disabled = false; afterOnb(res, document.getElementById("onb-link-error")); });
  });

  document.getElementById("onb-open-project").addEventListener("click", function () {
    var id = currentOpp && currentOpp.projectClientId;
    if (!id) return;
    hide(oppModal);
    showPage("projects");
    openProject(id);
  });

  document.getElementById("opp-modal-close").addEventListener("click", function () { hide(oppModal); });
  oppModal.addEventListener("click", function (e) { if (e.target === oppModal) hide(oppModal); });

  /* Opportunities inside the contact profile */
  function renderContactOpps(opps) {
    var wrap = document.getElementById("contact-opps");
    wrap.innerHTML = "";
    (opps || []).forEach(function (o) {
      var row = document.createElement("div");
      row.className = "admin-meeting-row";
      row.innerHTML =
        '<div class="admin-meeting-row__main"><div class="admin-meeting-row__name">' + escapeHtml(o.title) + "</div>" +
        '<div class="admin-meeting-row__sub">' + escapeHtml([STAGE_LABELS[o.stage], money(o.value, o.currency), o.owner || "Sin asignar"].filter(Boolean).join(" · ")) + "</div></div>" +
        '<span class="admin-pill admin-pill--' + (o.stage === "ganado" ? "ganado" : o.stage === "perdido" ? "perdido" : "nuevo") + '">' + STAGE_LABELS[o.stage] + "</span>";
      row.addEventListener("click", function () { openOpp(o.id); });
      wrap.appendChild(row);
    });
    if (!(opps || []).length) wrap.innerHTML = '<p class="admin-empty">Sin oportunidades.</p>';
  }

  document.getElementById("contact-new-opp").addEventListener("click", function () {
    var err = document.getElementById("contact-opp-error");
    hide(err);
    var title = window.prompt("Título de la oportunidad:", currentContact.company || currentContact.name || "");
    if (title === null) return;
    api("/api/admin/crm?r=opp", { method: "POST", body: JSON.stringify({ contactId: currentContact.id, title: title, owner: currentContact.owner || null }) }).then(function (res) {
      if (!res.ok) { err.textContent = oppErrorText(res.data && res.data.error); show(err); return; }
      openContact(currentContact.id);
      loadOverview();
    });
  });

  /* ---------------------------- Follow-ups (CRM) --------------------------- */
  var tasksList = document.getElementById("tasks-list");
  var tasksView = document.getElementById("tasks-view");
  var tasksOwner = document.getElementById("tasks-owner");
  var taskModal = document.getElementById("task-modal-backdrop");
  var taskForm = document.getElementById("task-form");
  var taskFormError = document.getElementById("task-form-error");
  var currentTask = null; // null = creating
  var newTaskContext = null; // { contactId, contactName, oppId }

  ACTIVITY_LABELS.task_created = "Tarea creada";
  ACTIVITY_LABELS.task_completed = "Tarea completada";
  ACTIVITY_LABELS.task_reopened = "Tarea reabierta";
  ACTIVITY_LABELS.task_updated = "Tarea actualizada";
  ACTIVITY_LABELS.task_owner_changed = "Responsable de la tarea cambiado";
  ACTIVITY_LABELS.meeting_updated = "Notas de reunión actualizadas";
  var FOLLOW_UP_LABELS = { pendiente: "Seguimiento pendiente", hecho: "Seguimiento hecho", no_requiere: "No requiere seguimiento" };

  function taskDueHtml(t, today) {
    if (!t.dueDate) return "Sin fecha";
    var cls = t.status === "open" ? (t.dueDate < today ? "admin-crm-due--late" : t.dueDate === today ? "admin-crm-due--today" : "") : "";
    var label = t.status === "open" && t.dueDate < today ? "Vencida: " : t.dueDate === today && t.status === "open" ? "Hoy: " : "";
    return '<span class="' + cls + '">' + escapeHtml(label + fmtDay(t.dueDate)) + "</span>";
  }

  function taskRow(t, today, onChange) {
    var row = document.createElement("div");
    row.className = "admin-meeting-row admin-crm-task" + (t.status === "done" ? " is-done" : "");
    var check = document.createElement("button");
    check.type = "button";
    check.className = "admin-crm-task__check";
    check.setAttribute("aria-label", t.status === "done" ? "Reabrir tarea" : "Marcar completada");
    check.textContent = t.status === "done" ? "✓" : "";
    check.addEventListener("click", function (e) {
      e.stopPropagation();
      check.disabled = true;
      api("/api/admin/crm?r=task", { method: "PATCH", body: JSON.stringify({ id: t.id, version: t.version, status: t.status === "done" ? "open" : "done" }) }).then(function () {
        onChange();
        loadOverview();
      });
    });
    var main = document.createElement("div");
    main.className = "admin-meeting-row__main";
    main.innerHTML = '<div class="admin-meeting-row__name">' + escapeHtml(t.title) + "</div>" +
      '<div class="admin-meeting-row__sub">' + taskDueHtml(t, today) +
      (t.contactName ? " · " + escapeHtml(t.contactName) : "") + " · " + escapeHtml(t.owner || "Sin asignar") + "</div>";
    row.appendChild(check);
    row.appendChild(main);
    row.addEventListener("click", function () { openTask(t); });
    return row;
  }

  function loadTasks() {
    if (currentUser.role === "sales") hide(tasksOwner);
    api("/api/admin/crm?r=tasks&view=" + encodeURIComponent(tasksView.value)).then(function (res) {
      if (!res.ok) return;
      var list = (res.data.tasks || []).filter(function (t) {
        return tasksOwner.value !== "__me" || t.owner === currentUser.username;
      });
      tasksList.innerHTML = "";
      list.forEach(function (t) { tasksList.appendChild(taskRow(t, res.data.today, loadTasks)); });
      document.getElementById("tasks-empty").hidden = list.length > 0;
    });
  }
  tasksView.addEventListener("change", loadTasks);
  tasksOwner.addEventListener("change", loadTasks);

  function fillTaskOwners(selected) {
    var sel = document.getElementById("tk-owner");
    var names = crmOwners.slice();
    if (selected && names.indexOf(selected) === -1) names.push(selected);
    sel.innerHTML = names.map(function (n) { return '<option value="' + escapeHtml(n) + '">' + escapeHtml(n) + "</option>"; }).join("");
    sel.value = selected || currentUser.username;
    sel.disabled = currentUser.role === "sales";
  }

  function openTask(t, context) {
    hide(taskFormError);
    currentTask = t || null;
    newTaskContext = t ? null : context || null;
    ensureOwners().then(function () {
      document.getElementById("task-modal-title").textContent = t ? "Tarea" : "Nueva tarea";
      var link = document.getElementById("task-modal-contact");
      var contactId = t ? t.contactId : newTaskContext && newTaskContext.contactId;
      var contactName = t ? t.contactName : newTaskContext && newTaskContext.contactName;
      link.textContent = contactId ? contactName || "Ver contacto" : "";
      link.onclick = function (e) { e.preventDefault(); if (contactId) { hide(taskModal); openContact(contactId); } };
      document.getElementById("tk-title").value = t ? t.title : "";
      document.getElementById("tk-due").value = t ? t.dueDate || "" : "";
      document.getElementById("tk-notes").value = t ? t.notes || "" : "";
      fillTaskOwners(t ? t.owner : currentUser.username);
      var toggle = document.getElementById("tk-toggle");
      toggle.hidden = !t;
      if (t) toggle.textContent = t.status === "done" ? "Reabrir" : "Marcar completada";
      hide(contactModal);
      show(taskModal);
    });
  }

  function afterTaskChange() {
    hide(taskModal);
    loadOverview();
    if (!document.getElementById("view-tasks").hidden) loadTasks();
    var ctx = (currentTask && currentTask.contactId) || (newTaskContext && newTaskContext.contactId);
    if (ctx && document.getElementById("view-tasks").hidden) openContact(ctx);
  }

  taskForm.addEventListener("submit", function (e) {
    e.preventDefault();
    hide(taskFormError);
    var btn = taskForm.querySelector("button[type=submit]");
    btn.disabled = true;
    var fields = {
      title: document.getElementById("tk-title").value,
      dueDate: document.getElementById("tk-due").value,
      notes: document.getElementById("tk-notes").value,
    };
    if (currentUser.role !== "sales") fields.owner = document.getElementById("tk-owner").value;
    var req = currentTask
      ? api("/api/admin/crm?r=task", { method: "PATCH", body: JSON.stringify(Object.assign({ id: currentTask.id, version: currentTask.version }, fields)) })
      : api("/api/admin/crm?r=task", { method: "POST", body: JSON.stringify(Object.assign({
          contactId: newTaskContext && newTaskContext.contactId, oppId: newTaskContext && newTaskContext.oppId }, fields)) });
    req.then(function (res) {
      btn.disabled = false;
      if (!res.ok) {
        taskFormError.textContent = {
          invalid_title: "Escribe la tarea.", invalid_date: "Revisa la fecha.", invalid_owner: "Ese responsable no tiene una cuenta activa.",
          version_conflict: "Otra persona cambió esta tarea. Ciérrala y vuelve a abrirla.", owner_change_forbidden: "Solo un Owner o Manager puede reasignar.",
        }[res.data && res.data.error] || "No se pudo guardar.";
        show(taskFormError);
        return;
      }
      afterTaskChange();
    });
  });

  document.getElementById("tk-toggle").addEventListener("click", function () {
    if (!currentTask) return;
    api("/api/admin/crm?r=task", { method: "PATCH", body: JSON.stringify({ id: currentTask.id, version: currentTask.version, status: currentTask.status === "done" ? "open" : "done" }) }).then(function (res) {
      if (!res.ok) { taskFormError.textContent = "No se pudo actualizar."; show(taskFormError); return; }
      afterTaskChange();
    });
  });

  document.getElementById("tasks-new").addEventListener("click", function () { openTask(null, null); });
  document.getElementById("task-modal-close").addEventListener("click", function () { hide(taskModal); });
  taskModal.addEventListener("click", function (e) { if (e.target === taskModal) hide(taskModal); });

  /* Tasks + meetings inside the contact profile */
  function renderContactTasks(list) {
    var wrap = document.getElementById("contact-tasks");
    wrap.innerHTML = "";
    var today = todayStr();
    (list || []).forEach(function (t) {
      t.contactName = currentContact ? currentContact.name : "";
      wrap.appendChild(taskRow(t, today, function () { openContact(currentContact.id); }));
    });
    if (!(list || []).length) wrap.innerHTML = '<p class="admin-empty">Sin tareas.</p>';
  }

  document.getElementById("contact-new-task").addEventListener("click", function () {
    var open = (currentContactOpps || []).find(function (o) { return o.stage !== "ganado" && o.stage !== "perdido"; });
    openTask(null, { contactId: currentContact.id, contactName: currentContact.name, oppId: open ? open.id : null });
  });

  var MEETINGS_STATUS_TEXT = {
    no_email: "Este contacto no tiene email; las reuniones se vinculan por email.",
    not_configured: "Calendly no está conectado en este entorno, así que no se pueden leer las reuniones.",
    unavailable: "Calendly no respondió. Intenta de nuevo más tarde.",
  };

  function renderContactMeetings(list, status) {
    var wrap = document.getElementById("contact-meetings");
    wrap.innerHTML = "";
    if (status && status !== "ok") { wrap.innerHTML = '<p class="admin-empty">' + escapeHtml(MEETINGS_STATUS_TEXT[status] || "") + "</p>"; return; }
    (list || []).forEach(function (m) {
      var row = document.createElement("div");
      row.className = "admin-meeting-row";
      row.innerHTML =
        '<div class="admin-meeting-row__main"><div class="admin-meeting-row__name">' + escapeHtml(fmtDateTime(m.startTime)) + "</div>" +
        '<div class="admin-meeting-row__sub">' + escapeHtml([m.followUpStatus ? FOLLOW_UP_LABELS[m.followUpStatus] : "", m.notes ? "Con notas" : "Sin notas"].filter(Boolean).join(" · ")) + "</div></div>" +
        '<span class="admin-pill admin-pill--' + (m.status === "canceled" ? "canceled" : "active") + '">' + (m.status === "canceled" ? "Cancelada" : "Agendada") + "</span>";
      row.addEventListener("click", function () {
        hide(contactModal);
        openMeetingDetail(Object.assign({ inviteeName: currentContact.name, inviteeEmail: currentContact.email, contactId: currentContact.id, contactName: currentContact.name, matchedBy: "email", _fromContact: true }, m));
      });
      wrap.appendChild(row);
    });
    if (!(list || []).length) wrap.innerHTML = '<p class="admin-empty">Sin reuniones en Calendly con este email.</p>';
  }

  // Internal meetings created in the panel, listed after the Calendly ones.
  function renderContactAppointments(list) {
    var wrap = document.getElementById("contact-meetings");
    if (!(list || []).length) return;
    if (wrap.querySelector(".admin-empty")) wrap.innerHTML = "";
    var MAP = { programada: "active", realizada: "completed", cancelada: "canceled" };
    list.forEach(function (a) {
      var ev = {
        uuid: a.id, source: "manual", eventName: a.title, status: MAP[a.status] || "active", startTime: a.startTime, endTime: a.endTime,
        meetUrl: a.meetUrl, contactId: a.contactId, contactName: currentContact.name, company: currentContact.company,
        inviteeName: currentContact.name, owner: a.owner, notes: a.notes, version: a.version, history: a.history,
      };
      var row = meetingRow(ev);
      row.addEventListener("click", function () { hide(contactModal); }, true);
      wrap.appendChild(row);
    });
  }

  /* -------------------------------- Users (Owner) -------------------------- */
  var usersList = document.getElementById("users-list");
  var createUserForm = document.getElementById("create-user-form");
  var createUserError = document.getElementById("create-user-error");

  function loadUsers() {
    api("/api/admin/users").then(function (res) {
      if (!res.ok) return;
      usersList.innerHTML = "";
      (res.data.users || []).forEach(function (u) {
        var row = document.createElement("div");
        row.className = "admin-user-row";
        row.innerHTML =
          '<div class="admin-user-row__meta">' + escapeHtml(u.displayName ? u.displayName + " · " + u.username : u.username) +
          '<small>' + (ROLE_LABELS[u.role] || u.role) + (u.disabled ? " · Deshabilitado" : "") + "</small></div>";
        if (u.role !== "owner") {
          var toggleBtn = document.createElement("button");
          toggleBtn.type = "button";
          toggleBtn.className = "admin-btn admin-btn--ghost";
          toggleBtn.textContent = u.disabled ? "Habilitar" : "Deshabilitar";
          toggleBtn.addEventListener("click", function () {
            api("/api/admin/users", {
              method: "PATCH",
              body: JSON.stringify({ username: u.username, disabled: !u.disabled }),
            }).then(function (r) {
              if (r.ok) loadUsers();
            });
          });
          row.appendChild(toggleBtn);

          var resetBtn = document.createElement("button");
          resetBtn.type = "button";
          resetBtn.className = "admin-btn admin-btn--ghost";
          resetBtn.textContent = "Restablecer contraseña";
          resetBtn.addEventListener("click", function () {
            var newPassword = window.prompt(
              "Nueva contraseña para " + u.username + " (mínimo 10 caracteres):"
            );
            if (!newPassword) return;
            if (newPassword.length < 10) {
              window.alert("La contraseña debe tener al menos 10 caracteres.");
              return;
            }
            api("/api/admin/users", {
              method: "PATCH",
              body: JSON.stringify({ username: u.username, newPassword: newPassword }),
            }).then(function (r) {
              window.alert(r.ok ? "Contraseña actualizada." : "No se pudo actualizar la contraseña.");
            });
          });
          row.appendChild(resetBtn);
          row.appendChild(financePerms(u));
        }
        usersList.appendChild(row);
      });
    });
  }

  // Finanzas is closed by default; the owner opens it per account.
  var FIN_PERM_LABELS = [["ver", "Ver gastos"], ["gastos", "Gestionar gastos"], ["ingresos", "Gestionar ingresos"], ["proyecciones", "Ver proyecciones"], ["planificar", "Editar presupuesto, metas y tasas"]];
  function financePerms(u) {
    var box = document.createElement("div");
    box.className = "fin-perms";
    var title = document.createElement("span");
    title.className = "fin-perms__title";
    title.textContent = "Finanzas";
    box.appendChild(title);
    var state = Object.assign({ ver: false, gastos: false, ingresos: false, proyecciones: false, planificar: false }, u.finance || {});
    FIN_PERM_LABELS.forEach(function (p) {
      var lab = document.createElement("label");
      lab.className = "fin-check";
      var cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = !!state[p[0]];
      cb.addEventListener("change", function () {
        var next = Object.assign({}, state);
        next[p[0]] = cb.checked;
        cb.disabled = true;
        api("/api/admin/users", { method: "PATCH", body: JSON.stringify({ username: u.username, finance: next }) }).then(function (r) {
          cb.disabled = false;
          if (r.ok) { state = r.data.finance; toast("Permisos de Finanzas de " + u.username + " actualizados.", "success"); }
          else { cb.checked = !cb.checked; toast("No se pudieron cambiar los permisos.", "error"); }
        });
      });
      lab.appendChild(cb);
      lab.appendChild(document.createTextNode(" " + p[1]));
      box.appendChild(lab);
    });
    return box;
  }

  createUserForm.addEventListener("submit", function (e) {
    e.preventDefault();
    hide(createUserError);
    var username = document.getElementById("new-user-username").value.trim();
    var password = document.getElementById("new-user-password").value;
    var submitBtn = createUserForm.querySelector("button[type=submit]");
    submitBtn.disabled = true;
    api("/api/admin/users", { method: "POST", body: JSON.stringify({ username: username, password: password, role: document.getElementById("new-user-role").value }) })
      .then(function (res) {
        submitBtn.disabled = false;
        if (!res.ok) {
          var messages = {
            invalid_username: "Usuario inválido (3 a 32 caracteres: letras, números, . _ -).",
            weak_password: "La contraseña debe tener al menos 10 caracteres.",
            user_exists: "Ya existe una cuenta con ese usuario.",
          };
          createUserError.textContent = messages[res.data && res.data.error] || "No se pudo crear la cuenta.";
          show(createUserError);
          return;
        }
        createUserForm.reset();
        loadUsers();
      });
  });

  /* --------------------------- Change own password -------------------------- */
  var changePasswordForm = document.getElementById("change-password-form");
  var changePasswordError = document.getElementById("change-password-error");
  var changePasswordSuccess = document.getElementById("change-password-success");

  changePasswordForm.addEventListener("submit", function (e) {
    e.preventDefault();
    hide(changePasswordError);
    hide(changePasswordSuccess);
    var currentPassword = document.getElementById("current-password").value;
    var newPassword = document.getElementById("new-password").value;
    var submitBtn = changePasswordForm.querySelector("button[type=submit]");
    submitBtn.disabled = true;
    api("/api/admin/change-password", {
      method: "POST",
      body: JSON.stringify({ currentPassword: currentPassword, newPassword: newPassword }),
    }).then(function (res) {
      submitBtn.disabled = false;
      if (!res.ok) {
        var messages = {
          invalid_current_password: "La contraseña actual no es correcta.",
          weak_password: "La contraseña nueva debe tener al menos 10 caracteres.",
          missing_fields: "Completa ambos campos.",
          rate_limited: "Demasiados intentos — espera unos minutos.",
        };
        changePasswordError.textContent = messages[res.data && res.data.error] || "No se pudo actualizar la contraseña.";
        show(changePasswordError);
        return;
      }
      changePasswordForm.reset();
      show(changePasswordSuccess);
    });
  });

  /* -------------------------------- Calendar ------------------------------ */
  var WEEKDAY_LABELS = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
  var MONTH_LABELS = [
    "enero", "febrero", "marzo", "abril", "mayo", "junio",
    "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
  ];

  var calInitialized = false;
  var calMode = "month";
  var calAnchor = new Date();
  var calGridEvents = [];
  var calUpcomingEvents = [];
  var calShowingDayKey = null;
  var calSelectedDay = null;
  var calOwnerFilter = "";
  var MEETING_STATUS = { calendly: "Confirmada (Calendly)", manual: "Interna programada", completed: "Realizada", canceled: "Cancelada" };
  function meetingKind(ev) {
    if (ev.status === "canceled") return "canceled";
    if (ev.status === "completed") return "completed";
    return ev.source === "manual" ? "manual" : "calendly";
  }
  function ownerFiltered(events) {
    return calOwnerFilter ? events.filter(function (ev) { return ev.owner === calOwnerFilter; }) : events;
  }

  function dateKey(d) {
    return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
  }
  function startOfDay(d) {
    var r = new Date(d);
    r.setHours(0, 0, 0, 0);
    return r;
  }
  function addDays(d, n) {
    var r = new Date(d);
    r.setDate(r.getDate() + n);
    return r;
  }
  // Monday-first week offset (0 = Monday … 6 = Sunday).
  function mondayOffset(d) {
    return (d.getDay() + 6) % 7;
  }
  function mondayOfWeek(d) {
    return addDays(startOfDay(d), -mondayOffset(d));
  }
  function fmtTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "—";
    return d.toLocaleTimeString("es-DO", { hour: "numeric", minute: "2-digit" });
  }
  function fmtDayLabel(d) {
    return d.toLocaleDateString("es-DO", { weekday: "short", day: "numeric", month: "short" });
  }

  function initCalendarTab() {
    if (calInitialized) return;
    calInitialized = true;

    document.getElementById("cal-prev").addEventListener("click", function () { shiftCalendar(-1); });
    document.getElementById("cal-next").addEventListener("click", function () { shiftCalendar(1); });
    document.getElementById("cal-today").addEventListener("click", function () {
      calAnchor = new Date();
      loadCalendarGrid();
    });
    Array.prototype.slice.call(document.querySelectorAll("[data-cal-mode]")).forEach(function (btn) {
      btn.addEventListener("click", function () {
        calMode = btn.getAttribute("data-cal-mode");
        document.querySelectorAll("[data-cal-mode]").forEach(function (b) {
          b.classList.toggle("is-active", b === btn);
        });
        document.getElementById("cal-month-grid").hidden = calMode !== "month";
        document.getElementById("cal-weekdays").hidden = calMode !== "month";
        document.getElementById("cal-week-view").hidden = calMode !== "week";
        loadCalendarGrid();
      });
    });

    var ownerSel = document.getElementById("cal-owner");
    ensureOwners().then(function (owners) {
      owners.forEach(function (u) {
        var o = document.createElement("option");
        o.value = u;
        o.textContent = u;
        ownerSel.appendChild(o);
      });
    });
    ownerSel.addEventListener("change", function () {
      calOwnerFilter = ownerSel.value;
      if (calMode === "month") renderMonthGrid(calendarWindow()); else renderWeekView(calendarWindow());
      if (calShowingDayKey && calSelectedDay) showDayMeetingsFor(calSelectedDay);
      else renderUpcomingList(ownerFiltered(calUpcomingEvents), "Próximas reuniones");
    });

    var weekdaysEl = document.getElementById("cal-weekdays");
    WEEKDAY_LABELS.forEach(function (label) {
      var el = document.createElement("div");
      el.className = "admin-calendar-weekday";
      el.textContent = label;
      weekdaysEl.appendChild(el);
    });

    loadCalendarGrid();
    loadUpcoming();
  }

  function shiftCalendar(dir) {
    if (calMode === "month") {
      calAnchor = new Date(calAnchor.getFullYear(), calAnchor.getMonth() + dir, 1);
    } else {
      calAnchor = addDays(calAnchor, dir * 7);
    }
    loadCalendarGrid();
  }

  function calendarWindow() {
    if (calMode === "week") {
      var weekStart = mondayOfWeek(calAnchor);
      return { start: weekStart, end: addDays(weekStart, 7) };
    }
    var monthStart = new Date(calAnchor.getFullYear(), calAnchor.getMonth(), 1);
    var monthEnd = new Date(calAnchor.getFullYear(), calAnchor.getMonth() + 1, 1);
    return { start: mondayOfWeek(monthStart), end: addDays(mondayOfWeek(addDays(monthEnd, -1)), 7) };
  }

  function loadCalendarGrid() {
    var win = calendarWindow();
    document.getElementById("cal-label").textContent =
      calMode === "week"
        ? fmtDayLabel(win.start) + " – " + fmtDayLabel(addDays(win.end, -1))
        : MONTH_LABELS[calAnchor.getMonth()] + " " + calAnchor.getFullYear();

    calendarEvents(win.start, win.end)
      .then(function (res) {
        calGridEvents = res.ok ? (res.data.events || []) : [];
        var note = document.getElementById("cal-note");
        if (!res.ok) { note.textContent = "No se pudo cargar el calendario."; note.hidden = false; }
        else if (res.data.configured === false) { note.textContent = "Calendly no está conectado en este entorno: solo se muestran las reuniones internas."; note.hidden = false; }
        else if (res.data.calendlyError) { note.textContent = "Calendly no respondió: solo se muestran las reuniones internas."; note.hidden = false; }
        else note.hidden = true;
        if (calMode === "month") renderMonthGrid(win);
        else renderWeekView(win);
        if (calShowingDayKey && calSelectedDay) showDayMeetingsFor(calSelectedDay);
      });
  }

  function loadUpcoming() {
    var start = new Date();
    var end = addDays(start, 120);
    api("/api/admin/calendar?start=" + encodeURIComponent(start.toISOString()) + "&end=" + encodeURIComponent(end.toISOString()))
      .then(function (res) {
        if (!res.ok) return;
        calUpcomingEvents = (res.data.events || [])
          .filter(function (ev) { return ev.status === "active" && Date.parse(ev.endTime || ev.startTime) >= Date.now(); })
          .sort(function (a, b) { return new Date(a.startTime) - new Date(b.startTime); })
          .slice(0, 25);
        if (!calShowingDayKey) renderUpcomingList(ownerFiltered(calUpcomingEvents), "Próximas reuniones");
      });
  }

  function eventsByDay(events) {
    var map = {};
    events.forEach(function (ev) {
      var k = dateKey(new Date(ev.startTime));
      (map[k] = map[k] || []).push(ev);
    });
    return map;
  }

  function renderMonthGrid(win) {
    var grid = document.getElementById("cal-month-grid");
    grid.innerHTML = "";
    var byDay = eventsByDay(ownerFiltered(calGridEvents));
    var today = dateKey(new Date());
    var cursor = new Date(win.start);
    while (cursor < win.end) {
      (function (day) {
        var k = dateKey(day);
        var dayEvents = (byDay[k] || []).slice().sort(function (a, b) { return Date.parse(a.startTime) - Date.parse(b.startTime); });
        var cell = document.createElement("div");
        cell.className = "admin-calendar-day";
        if (day.getMonth() !== calAnchor.getMonth()) cell.classList.add("is-outside");
        if (k === today) cell.classList.add("is-today");
        if (k === calShowingDayKey) cell.classList.add("is-selected");
        var num = document.createElement("div");
        num.className = "admin-calendar-day__num";
        num.textContent = String(day.getDate());
        cell.appendChild(num);
        if (dayEvents.length) {
          // Names when the cell is wide enough (CSS), dots otherwise.
          var chips = document.createElement("div");
          chips.className = "mg-cal-chips";
          dayEvents.slice(0, 3).forEach(function (ev) {
            var chip = document.createElement("span");
            chip.className = "mg-cal-chip is-" + meetingKind(ev);
            var nm = ev.company || ev.inviteeName || ev.eventName || "Reunión";
            var tm = document.createElement("small");
            tm.textContent = fmtTime(ev.startTime);
            chip.appendChild(document.createTextNode(nm));
            chip.appendChild(tm);
            chip.title = fmtTime(ev.startTime) + " · " + nm;
            chips.appendChild(chip);
          });
          if (dayEvents.length > 3) {
            var more = document.createElement("span");
            more.className = "mg-cal-more";
            more.textContent = "+" + (dayEvents.length - 3) + " más";
            chips.appendChild(more);
          }
          cell.appendChild(chips);
          var dots = document.createElement("div");
          dots.className = "admin-calendar-day__dots";
          dayEvents.slice(0, 5).forEach(function (ev) {
            var dot = document.createElement("span");
            dot.className = "admin-calendar-dot is-" + meetingKind(ev) + (ev.status === "canceled" ? " is-canceled" : "");
            dots.appendChild(dot);
          });
          cell.appendChild(dots);
          cell.setAttribute("aria-label", day.getDate() + ": " + dayEvents.length + " reunión" + (dayEvents.length === 1 ? "" : "es"));
        }
        cell.tabIndex = 0;
        cell.addEventListener("click", function () { showDayMeetings(k, dayEvents, day); });
        cell.addEventListener("keydown", function (e) { if (e.key === "Enter") showDayMeetings(k, dayEvents, day); });
        grid.appendChild(cell);
      })(new Date(cursor));
      cursor = addDays(cursor, 1);
    }
  }

  function renderWeekView(win) {
    var wrap = document.getElementById("cal-week-view");
    wrap.innerHTML = "";
    var byDay = eventsByDay(ownerFiltered(calGridEvents));
    var today = dateKey(new Date());
    var cursor = new Date(win.start);
    while (cursor < win.end) {
      (function (day) {
        var k = dateKey(day);
        var dayEvents = (byDay[k] || []).slice().sort(function (a, b) { return new Date(a.startTime) - new Date(b.startTime); });
        var block = document.createElement("div");
        block.className = "admin-calendar-week-day" + (k === today ? " is-today" : "");
        var head = document.createElement("div");
        head.className = "admin-calendar-week-day__head";
        head.textContent = fmtDayLabel(day);
        block.appendChild(head);
        if (!dayEvents.length) {
          var empty = document.createElement("div");
          empty.className = "admin-calendar-week-day__empty";
          empty.textContent = "Sin reuniones";
          block.appendChild(empty);
        } else {
          dayEvents.forEach(function (ev) { block.appendChild(meetingRow(ev)); });
        }
        wrap.appendChild(block);
      })(new Date(cursor));
      cursor = addDays(cursor, 1);
    }
  }

  function showDayMeetingsFor(day) {
    var k = dateKey(day);
    var list = ownerFiltered(calGridEvents).filter(function (ev) { return dateKey(new Date(ev.startTime)) === k; });
    showDayMeetings(k, list, day);
  }

  function showDayMeetings(k, dayEvents, day) {
    calShowingDayKey = k;
    calSelectedDay = day;
    renderMonthGrid(calendarWindow());
    var sorted = dayEvents.slice().sort(function (a, b) { return new Date(a.startTime) - new Date(b.startTime); });
    renderUpcomingList(sorted, "Reuniones — " + fmtDayLabel(day), true);
  }

  function renderUpcomingList(events, heading, showReset) {
    var headingEl = document.querySelector('[id="view-calendar"] h3');
    if (headingEl) headingEl.textContent = heading;
    var list = document.getElementById("cal-upcoming-list");
    var emptyEl = document.getElementById("cal-upcoming-empty");
    list.innerHTML = "";
    if (showReset) {
      var resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.className = "admin-btn admin-btn--ghost";
      resetBtn.style.marginBottom = "0.6rem";
      resetBtn.textContent = "Ver próximas reuniones";
      resetBtn.addEventListener("click", function () {
        calShowingDayKey = null;
        calSelectedDay = null;
        renderMonthGrid(calendarWindow());
        renderUpcomingList(ownerFiltered(calUpcomingEvents), "Próximas reuniones");
      });
      list.appendChild(resetBtn);
    }
    events.forEach(function (ev) { list.appendChild(meetingRow(ev)); });
    emptyEl.textContent = showReset ? "No hay reuniones este día." : "No hay reuniones próximas.";
    emptyEl.hidden = events.length > 0;
  }

  function meetingRow(ev) {
    var row = document.createElement("div");
    row.className = "admin-meeting-row";
    row.tabIndex = 0;
    var kind = meetingKind(ev);
    var when = document.createElement("div");
    when.className = "admin-meeting-row__time";
    var d = new Date(ev.startTime);
    when.innerHTML = '<span class="mg-when__day">' + escapeHtml(d.toLocaleDateString("es-DO", { weekday: "short", day: "numeric", month: "short" })) + "</span>" +
      '<span class="mg-when__time">' + escapeHtml(fmtTime(ev.startTime) + (ev.endTime ? " – " + fmtTime(ev.endTime) : "")) + "</span>";
    row.appendChild(when);

    var main = document.createElement("div");
    main.className = "admin-meeting-row__main";
    var name = document.createElement("div");
    name.className = "admin-meeting-row__name";
    name.textContent = ev.company || ev.inviteeName || ev.eventName || "Reunión";
    main.appendChild(name);
    var sub = document.createElement("div");
    sub.className = "admin-meeting-row__sub";
    sub.textContent = [ev.inviteeName && ev.inviteeName !== name.textContent ? ev.inviteeName : "", ev.eventName && ev.eventName !== name.textContent ? ev.eventName : "", ev.owner ? "· " + ev.owner : ""].filter(Boolean).join(" ");
    main.appendChild(sub);
    if (ev.meetUrl && ev.status === "active") {
      var meet = document.createElement("a");
      meet.className = "admin-meeting-row__meet";
      meet.href = ev.meetUrl;
      meet.target = "_blank";
      meet.rel = "noopener";
      meet.textContent = "Unirse a Google Meet ↗";
      meet.addEventListener("click", function (e) { e.stopPropagation(); });
      main.appendChild(meet);
    }
    row.appendChild(main);

    var pill = document.createElement("span");
    pill.className = "admin-pill mg-pill--" + kind;
    pill.textContent = { calendly: "Calendly", manual: "Interna", completed: "Realizada", canceled: "Cancelada" }[kind];
    row.appendChild(pill);

    function open() { if (ev.source === "manual") openApptModal(ev); else openMeetingDetail(ev); }
    row.addEventListener("click", open);
    row.addEventListener("keydown", function (e) { if (e.key === "Enter" && e.target === row) open(); });
    return row;
  }

  var meetingModal = document.getElementById("meeting-modal-backdrop");
  var meetingDetailGrid = document.getElementById("meeting-detail-grid");

  function openMeetingDetail(ev) {
    document.getElementById("meeting-modal-title").textContent = ev.eventName || "Reunión";
    meetingDetailGrid.innerHTML = "";
    var rows = [
      ["Invitado", escapeHtml(ev.inviteeName || "—")],
      ["Email", escapeHtml(ev.inviteeEmail || "—")],
      ["Fecha y hora", fmtDate(ev.startTime) + " — " + fmtTime(ev.startTime)],
      ["Estado", ev.status === "canceled" ? "Cancelada" : "Confirmada"],
      ["Google Meet", ev.meetUrl
        ? '<a href="' + escapeHtml(ev.meetUrl) + '" target="_blank" rel="noopener">Unirse</a>'
        : "—"],
    ];
    if (ev.canceledReason) rows.push(["Motivo de cancelación", escapeHtml(ev.canceledReason)]);
    rows.forEach(function (r) { meetingDetailGrid.appendChild(detailItem(r[0], r[1])); });
    currentMeeting = ev;
    var hint = document.getElementById("meeting-link-hint");
    var actions = document.getElementById("meeting-link-actions");
    actions.innerHTML = "";
    if (ev.contactId) {
      hint.textContent = "Vinculada a " + (ev.contactName || "un contacto") + (ev.matchedBy === "lead" ? " (por la solicitud del sitio)." : " (por email exacto).");
      var b = document.createElement("button");
      b.type = "button"; b.className = "admin-btn admin-btn--ghost admin-btn--xs"; b.textContent = "Abrir contacto";
      b.addEventListener("click", function () { hide(meetingModal); openContact(ev.contactId); });
      actions.appendChild(b);
    } else {
      hint.textContent = "No vinculada a un contacto: no hay solicitud del sitio ni un contacto con el mismo email.";
    }
    if (ev.meetUrl && ev.status === "active") actions.insertBefore(meetButton(ev.meetUrl), actions.firstChild);
    var cnote = document.createElement("p");
    cnote.className = "admin-hint";
    cnote.style.cssText = "flex-basis:100%;margin:0.4rem 0 0;";
    cnote.textContent = "Cita de Calendly: para reprogramarla o cancelarla usa Calendly, que avisa al invitado. Aquí guardas notas y el seguimiento.";
    if (ev.leadId) {
      var lb = document.createElement("button");
      lb.type = "button"; lb.className = "admin-btn admin-btn--ghost admin-btn--xs"; lb.textContent = "Abrir prospecto";
      lb.addEventListener("click", function () { hide(meetingModal); openLead(ev.leadId); });
      actions.appendChild(lb);
    }
    actions.appendChild(cnote);
    document.getElementById("meeting-followup").value = ev.followUpStatus || "pendiente";
    document.getElementById("meeting-notes").value = ev.notes || "";
    hide(document.getElementById("meeting-form-error"));
    show(meetingModal);
  }

  var currentMeeting = null;
  document.getElementById("meeting-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var err = document.getElementById("meeting-form-error");
    hide(err);
    var btn = e.target.querySelector("button[type=submit]");
    btn.disabled = true;
    api("/api/admin/crm?r=meeting", { method: "PATCH", body: JSON.stringify({
      uuid: currentMeeting.uuid,
      notes: document.getElementById("meeting-notes").value,
      followUpStatus: document.getElementById("meeting-followup").value,
    }) }).then(function (res) {
      btn.disabled = false;
      if (!res.ok) {
        err.textContent = res.data && res.data.error === "calendly_not_configured" ? "Calendly no está conectado en este entorno." : "No se pudo guardar.";
        show(err);
        return;
      }
      hide(meetingModal);
      if (currentMeeting._fromContact && currentMeeting.contactId) openContact(currentMeeting.contactId);
      if (typeof loadUpcoming === "function" && currentUser.role !== "sales") { loadCalendarGrid(); loadUpcoming(); }
    });
  });
  document.getElementById("meeting-modal-close").addEventListener("click", function () { hide(meetingModal); });
  meetingModal.addEventListener("click", function (e) {
    if (e.target === meetingModal) hide(meetingModal);
  });

  /* ------------------------------- Clients ------------------------------ */
  var PHASE_LABELS = { discover: "Discover", build: "Build", connect: "Connect", refine_launch: "Refine & Launch" };
  var MILESTONE_STATUS_LABELS = {
    upcoming: "Próximo",
    in_progress: "En progreso",
    awaiting_approval: "Pendiente de aprobación",
    done: "Completado (aprobado y verificado)",
  };
  var APPROVAL_STATUS_LABELS = { pending: "Pendiente", approved: "Aprobada", rejected: "Rechazada" };
  var templatesLoaded = false;
  var DAY_STATUS_LABELS = {
    scheduled: "Programado",
    in_progress: "En curso",
    awaiting_approval: "Pendiente de aprobación",
    blocked: "Bloqueado",
    done: "Completado",
  };
  var CATEGORY_LABELS = {
    web: "Sitio web",
    email: "Correo corporativo",
    gbp: "Google Business Profile",
    seo: "SEO",
    sponsors: "Patrocinios",
    brand: "Marca",
    infra: "Boletos e infraestructura",
    analytics: "Analítica",
    merch: "Merch",
    content: "Contenido",
    internal: "Interna (no visible al cliente)",
    delivery: "Entrega",
  };

  function activityRow(a) {
    a = a || { category: "web", text: "", status: "scheduled" };
    var row = document.createElement("div");
    row.className = "admin-subrow pr-activity";
    row.innerHTML =
      '<input type="text" class="pr-act-text" placeholder="Actividad" value="' + escapeHtml(a.text) + '" />' +
      '<select class="pr-act-cat">' + optionsHtml(CATEGORY_LABELS, a.category) + "</select>" +
      '<select class="pr-act-status">' + optionsHtml(DAY_STATUS_LABELS, a.status) + "</select>" +
      '<button type="button" class="admin-icon-btn pr-remove-row" aria-label="Quitar">✕</button>';
    row.querySelector(".pr-remove-row").addEventListener("click", function () { row.remove(); });
    return row;
  }

  function dayEditor(d, startDate) {
    var wrap = document.createElement("details");
    wrap.className = "admin-day";
    wrap.dataset.day = String(d.day);
    wrap.dataset.initialStatus = d.status;
    var date = "";
    if (currentDayDates[d.day]) {
      date = currentDayDates[d.day];
    } else if (startDate) {
      var t = new Date(startDate + "T00:00:00Z");
      t.setUTCDate(t.getUTCDate() + d.day - 1);
      date = t.toISOString().slice(0, 10);
    }
    var internal = d.internal || {};
    wrap.innerHTML =
      '<summary><b>' + (d.day === 0 ? "Preparación" : "Día " + d.day) + "</b> · " + escapeHtml(date) + " · " + escapeHtml(d.title || "(sin título publicado)") +
      ' <span class="admin-day__st">' + DAY_STATUS_LABELS[d.status] + "</span></summary>" +
      '<div class="admin-day__body">' +
      (d.summary ? '<p class="admin-hint" style="margin:0 0 0.5rem;">' + escapeHtml(d.summary) + "</p>" : "") +
      ((d.plan || []).length ? '<p class="admin-hint" style="margin:0 0 0.5rem;">Plan para el cliente: ' + d.plan.map(escapeHtml).join(" · ") + "</p>" : "") +
      '<label class="admin-hint">Estado</label>' +
      '<select class="pr-day-status">' + optionsHtml(DAY_STATUS_LABELS, d.status) + "</select>" +
      '<label class="admin-hint">Tareas del tracker (internas, nunca visibles al cliente)</label>' +
      '<div class="pr-day-acts"></div>' +
      '<button type="button" class="admin-btn admin-btn--ghost admin-btn--xs pr-add-act">+ Actividad</button>' +
      '<details class="admin-day__internal"><summary>Interno (nunca visible al cliente)</summary>' +
      '<textarea class="pr-int-tasks" placeholder="Tareas técnicas detalladas">' + escapeHtml(internal.tasks || "") + "</textarea>" +
      '<input type="text" class="pr-int-owner" placeholder="Responsable / agente" value="' + escapeHtml(internal.owner || "") + '" />' +
      '<input type="text" class="pr-int-deps" placeholder="Dependencias" value="' + escapeHtml(internal.dependencies || "") + '" />' +
      '<textarea class="pr-int-notes" placeholder="Notas internas">' + escapeHtml(internal.notes || "") + "</textarea>" +
      '<textarea class="pr-int-evidence" placeholder="Evidencia de ejecución (enlaces, commits, capturas)">' + escapeHtml(internal.evidence || "") + "</textarea>" +
      "</details>" +
      "</div>";
    var acts = wrap.querySelector(".pr-day-acts");
    (d.activities || []).forEach(function (a) { acts.appendChild(activityRow(a)); });
    wrap.querySelector(".pr-add-act").addEventListener("click", function () { acts.appendChild(activityRow()); });
    return wrap;
  }

  function renderDaysEditor(days, startDate) {
    var el = document.getElementById("pr-days");
    el.innerHTML = "";
    (days || []).forEach(function (d) { el.appendChild(dayEditor(d, startDate)); });
    if (!days || !days.length) el.innerHTML = '<p class="admin-empty">Este proyecto no tiene días definidos.</p>';
  }

  document.getElementById("pr-save-days").addEventListener("click", function () {
    var errEl = document.getElementById("pr-days-error");
    var okEl = document.getElementById("pr-days-saved");
    hide(errEl);
    hide(okEl);
    var newlyDone = [];
    var days = Array.prototype.slice.call(document.querySelectorAll("#pr-days .admin-day")).map(function (w) {
      var status = w.querySelector(".pr-day-status").value;
      if (status === "done" && w.dataset.initialStatus !== "done") newlyDone.push(w.querySelector("summary b").textContent);
      return {
        day: Number(w.dataset.day),
        status: status,
        internal: {
          tasks: w.querySelector(".pr-int-tasks").value.trim(),
          owner: w.querySelector(".pr-int-owner").value.trim(),
          dependencies: w.querySelector(".pr-int-deps").value.trim(),
          notes: w.querySelector(".pr-int-notes").value.trim(),
          evidence: w.querySelector(".pr-int-evidence").value.trim(),
        },
        activities: Array.prototype.slice.call(w.querySelectorAll(".pr-activity")).map(function (r) {
          return { text: r.querySelector(".pr-act-text").value.trim(), category: r.querySelector(".pr-act-cat").value, status: r.querySelector(".pr-act-status").value };
        }),
      };
    });
    if (newlyDone.length && !window.confirm("Vas a marcar como COMPLETADO: " + newlyDone.join(", ") + ".\n\n¿Está aprobado y verificado?")) return;
    var btn = this;
    btn.disabled = true;
    api("/api/admin/project", { method: "PATCH", body: JSON.stringify({ clientId: currentProjectClientId, days: days }) }).then(function (res) {
      btn.disabled = false;
      if (!res.ok) {
        errEl.textContent = "No se pudieron guardar los días.";
        show(errEl);
        return;
      }
      renderDaysEditor(res.data.project.days, res.data.project.startDate);
      okEl.textContent = "Días guardados.";
      show(okEl);
    });
  });

  // ---- Roadmap: draft → approve → publish -------------------------------
  function fmtStamp(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    return isNaN(d) ? "" : d.toLocaleString("es", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  }

  function roadmapRow(d, startDate) {
    var row = document.createElement("div");
    row.className = "admin-day admin-roadmap-row";
    row.dataset.day = String(d.day);
    var date = "";
    if (currentDayDates[d.day]) {
      date = currentDayDates[d.day];
    } else if (startDate) {
      var t = new Date(startDate + "T00:00:00Z");
      t.setUTCDate(t.getUTCDate() + d.day - 1);
      date = t.toISOString().slice(0, 10);
    }
    row.innerHTML =
      '<div class="admin-hint" style="margin:0 0 0.25rem;"><b>' + (d.day === 0 ? "Preparación" : "Día " + d.day) + "</b> · " + escapeHtml(date) + (d.day === 14 ? " · Entrega / lanzamiento" : "") + "</div>" +
      '<input type="text" class="pr-rm-title" maxlength="120" placeholder="Título para el cliente" value="' + escapeHtml(d.title || "") + '" />' +
      '<textarea class="pr-rm-summary" maxlength="500" placeholder="Descripción breve y general">' + escapeHtml(d.summary || "") + "</textarea>" +
      '<div class="admin-hint" style="margin:0.35rem 0 0.2rem;">Plan del día (máx. 3 actividades para el cliente)</div>' +
      [0, 1, 2].map(function (i) {
        return '<input type="text" class="pr-rm-plan" maxlength="140" placeholder="Actividad ' + (i + 1) + '" value="' + escapeHtml((d.plan || [])[i] || "") + '" />';
      }).join("");
    return row;
  }

  function renderRoadmap(p, roadmapList) {
    var sel = document.getElementById("pr-roadmap-template");
    sel.innerHTML = (roadmapList || []).map(function (r) {
      return '<option value="' + escapeHtml(r.key) + '">' + escapeHtml(r.label) + "</option>";
    }).join("");
    var stateEl = document.getElementById("pr-roadmap-state");
    var draft = p.roadmapDraft;
    var published = (p.days || []).some(function (d) { return d.title; });
    var state = published
      ? "Publicada para el cliente" + (p.roadmapPublishedAt ? " el " + fmtStamp(p.roadmapPublishedAt) + (p.roadmapPublishedBy ? " por " + p.roadmapPublishedBy : "") : "") + "."
      : "Aún no hay hoja de ruta publicada: el cliente ve el calendario sin títulos.";
    if (draft) state += " Hay un borrador sin publicar" + (draft.updatedAt ? " (" + fmtStamp(draft.updatedAt) + ")" : "") + ".";
    stateEl.textContent = state;
    var list = document.getElementById("pr-roadmap");
    list.innerHTML = "";
    var actions = document.getElementById("pr-roadmap-actions");
    if (draft && draft.days && draft.days.length) {
      draft.days.forEach(function (d) { list.appendChild(roadmapRow(d, p.startDate)); });
      list.hidden = false;
      actions.hidden = false;
    } else {
      list.hidden = true;
      actions.hidden = true;
    }
    hide(document.getElementById("pr-roadmap-error"));
    hide(document.getElementById("pr-roadmap-saved"));
  }

  function collectRoadmap() {
    return Array.prototype.slice.call(document.querySelectorAll("#pr-roadmap .admin-roadmap-row")).map(function (r) {
      return {
        day: Number(r.dataset.day),
        title: r.querySelector(".pr-rm-title").value.trim(),
        summary: r.querySelector(".pr-rm-summary").value.trim(),
        plan: Array.prototype.slice.call(r.querySelectorAll(".pr-rm-plan")).map(function (x) { return x.value.trim(); }).filter(Boolean),
      };
    });
  }

  function roadmapPatch(body, okText, btn) {
    var errEl = document.getElementById("pr-roadmap-error");
    var okEl = document.getElementById("pr-roadmap-saved");
    hide(errEl);
    hide(okEl);
    if (btn) btn.disabled = true;
    body.clientId = currentProjectClientId;
    api("/api/admin/project", { method: "PATCH", body: JSON.stringify(body) }).then(function (res) {
      if (btn) btn.disabled = false;
      if (!res.ok) {
        var messages = {
          roadmap_missing_titles: "Cada día necesita un título antes de publicar.",
          no_roadmap_draft: "No hay borrador para publicar.",
          invalid_roadmap: "Revisa los títulos y descripciones.",
        };
        errEl.textContent = messages[res.data && res.data.error] || "No se pudo guardar la hoja de ruta.";
        show(errEl);
        return;
      }
      var p = res.data.project;
      renderRoadmap(p, currentRoadmapList);
      renderDaysEditor(p.days, p.startDate);
      okEl.textContent = okText;
      show(okEl);
    });
  }

  var currentRoadmapList = [];
  document.getElementById("pr-roadmap-load").addEventListener("click", function () {
    var key = document.getElementById("pr-roadmap-template").value;
    if (!key) return;
    if (document.querySelector("#pr-roadmap .admin-roadmap-row") && !window.confirm("Esto reemplaza el borrador actual. ¿Continuar?")) return;
    roadmapPatch({ loadRoadmap: key }, "Plantilla cargada como borrador. Adáptala al alcance del cliente antes de publicar.", this);
  });
  document.getElementById("pr-roadmap-save").addEventListener("click", function () {
    roadmapPatch({ roadmapDraft: collectRoadmap() }, "Borrador guardado. El cliente aún no lo ve.", this);
  });
  document.getElementById("pr-roadmap-publish").addEventListener("click", function () {
    var draft = collectRoadmap();
    if (draft.some(function (d) { return !d.title; })) {
      var errEl = document.getElementById("pr-roadmap-error");
      errEl.textContent = "Cada día necesita un título antes de publicar.";
      show(errEl);
      return;
    }
    if (!window.confirm("¿Aprobar esta hoja de ruta y publicarla en el portal del cliente?\n\nSolo cambian títulos y descripciones; los estados y el progreso no se tocan.")) return;
    roadmapPatch({ roadmapDraft: draft, publishRoadmap: true }, "Hoja de ruta aprobada y publicada al cliente.", this);
  });
  document.getElementById("pr-roadmap-discard").addEventListener("click", function () {
    if (!window.confirm("¿Descartar el borrador? Lo publicado no cambia.")) return;
    roadmapPatch({ discardRoadmap: true }, "Borrador descartado.", this);
  });

  function loadTemplates() {
    if (templatesLoaded) return;
    api("/api/admin/clients?templates=1").then(function (res) {
      if (!res.ok) return;
      templatesLoaded = true;
      var sel = document.getElementById("nc-template");
      (res.data.templates || []).forEach(function (t) {
        var opt = document.createElement("option");
        opt.value = t.key;
        opt.textContent = t.label;
        sel.appendChild(opt);
      });
    });
  }

  function loadClients() {
    loadTemplates();
    api("/api/admin/clients").then(function (res) {
      if (!res.ok) return;
      var clients = res.data.clients || [];
      var list = document.getElementById("clients-list");
      var empty = document.getElementById("clients-empty");
      if (!clients.length) {
        list.innerHTML = "";
        show(empty);
        return;
      }
      hide(empty);
      list.innerHTML = clients
        .map(function (c) {
          var m = c.metrics || {};
          var dayText = m.calendarDay != null ? "Día " + m.calendarDay + "/" + m.totalDays : "";
          return (
            '<div class="admin-client-card" data-client-id="' + escapeHtml(c.clientId) + '">' +
            '<div class="admin-client-card__main">' +
            '<div class="admin-client-card__name">' + escapeHtml(c.businessName || c.clientId) + (c.fromCrm ? '<span class="admin-crm-tag" title="Creado o vinculado desde una oportunidad ganada">CRM</span>' : "") + "</div>" +
            '<div class="admin-client-card__sub">' + escapeHtml(c.clientId) + " · " + (c.accounts || []).length + " cuenta(s)" +
            (dayText ? " · " + dayText : "") + " · " + (m.milestonesDone || 0) + "/" + (m.milestonesTotal || 0) + " hitos</div>" +
            "</div>" +
            (PHASE_LABELS[c.phase] ? '<span class="admin-pill">' + PHASE_LABELS[c.phase] + "</span>" : "") +
            '<span class="admin-client-card__pct">' + (Number(c.verifiedProgressPercent) || 0) + "%</span>" +
            "</div>"
          );
        })
        .join("");
      Array.prototype.slice.call(list.querySelectorAll("[data-client-id]")).forEach(function (card) {
        card.addEventListener("click", function () {
          openProject(card.getAttribute("data-client-id"));
        });
      });
    });
  }

  document.getElementById("new-client-btn").addEventListener("click", function () {
    document.getElementById("new-client-form").reset();
    hide(document.getElementById("new-client-error"));
    loadTemplates();
    show(document.getElementById("new-client-modal-backdrop"));
  });
  document.getElementById("new-client-modal-close").addEventListener("click", function () {
    hide(document.getElementById("new-client-modal-backdrop"));
  });
  document.getElementById("new-client-modal-backdrop").addEventListener("click", function (e) {
    if (e.target === this) hide(this);
  });
  document.getElementById("new-client-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var errEl = document.getElementById("new-client-error");
    hide(errEl);
    var payload = {
      template: document.getElementById("nc-template").value || undefined,
      clientId: document.getElementById("nc-client-id").value.trim().toLowerCase(),
      businessName: document.getElementById("nc-business-name").value.trim(),
      startDate: document.getElementById("nc-start-date").value,
      deliveryDate: document.getElementById("nc-delivery-date").value,
      schedule: document.getElementById("nc-schedule").value,
      username: document.getElementById("nc-username").value.trim().toLowerCase(),
      password: document.getElementById("nc-password").value,
    };
    var btn = this.querySelector("button[type=submit]");
    btn.disabled = true;
    api("/api/admin/clients", { method: "POST", body: JSON.stringify(payload) }).then(function (res) {
      btn.disabled = false;
      if (!res.ok) {
        var messages = {
          invalid_client_id: "ID de cliente inválido (letras, números y guiones).",
          invalid_username: "Usuario inválido (3–32: letras, números, . _ -).",
          weak_password: "La contraseña debe tener al menos 10 caracteres.",
          user_exists: "Ese usuario ya existe.",
          invalid_template: "Plantilla inválida.",
          start_date_required: "La plantilla de 14 días necesita la fecha de inicio.",
        };
        errEl.textContent = messages[res.data && res.data.error] || "No se pudo crear.";
        show(errEl);
        return;
      }
      hide(document.getElementById("new-client-modal-backdrop"));
      loadClients();
    });
  });

  var projectModal = document.getElementById("project-modal-backdrop");
  var currentProjectClientId = null;

  function optionsHtml(labels, selected) {
    return Object.keys(labels)
      .map(function (k) {
        return '<option value="' + k + '"' + (k === selected ? " selected" : "") + ">" + labels[k] + "</option>";
      })
      .join("");
  }

  function milestoneRow(m) {
    m = m || { id: "", title: "", phase: "discover", status: "upcoming", note: "" };
    var row = document.createElement("div");
    row.className = "admin-subrow";
    row.innerHTML =
      '<input type="text" class="pr-m-title" placeholder="Título del hito" value="' + escapeHtml(m.title) + '" />' +
      '<input type="text" class="pr-m-note" placeholder="Nota visible para el cliente (opcional)" value="' + escapeHtml(m.note || "") + '" />' +
      '<select class="pr-m-phase">' + optionsHtml(PHASE_LABELS, m.phase) + "</select>" +
      '<select class="pr-m-status">' + optionsHtml(MILESTONE_STATUS_LABELS, m.status) + "</select>" +
      '<button type="button" class="admin-icon-btn pr-remove-row" aria-label="Quitar">✕</button>';
    row.dataset.id = m.id || "";
    row.dataset.initialStatus = m.status || "";
    row.querySelector(".pr-remove-row").addEventListener("click", function () { row.remove(); });
    return row;
  }

  function approvalRow(a) {
    a = a || { id: "", title: "", description: "", status: "pending" };
    var row = document.createElement("div");
    row.className = "admin-subrow";
    row.innerHTML =
      '<input type="text" class="pr-a-title" placeholder="Título" value="' + escapeHtml(a.title) + '" />' +
      '<input type="text" class="pr-a-desc" placeholder="Descripción / activo requerido" value="' + escapeHtml(a.description || "") + '" />' +
      '<select class="pr-a-status">' + optionsHtml(APPROVAL_STATUS_LABELS, a.status) + "</select>" +
      '<button type="button" class="admin-icon-btn pr-remove-row" aria-label="Quitar">✕</button>';
    row.dataset.id = a.id || "";
    row.dataset.requestedAt = a.requestedAt || "";
    row.querySelector(".pr-remove-row").addEventListener("click", function () { row.remove(); });
    return row;
  }

  document.getElementById("pr-add-milestone").addEventListener("click", function () {
    document.getElementById("pr-milestones").appendChild(milestoneRow());
  });
  document.getElementById("pr-add-approval").addEventListener("click", function () {
    document.getElementById("pr-approvals").appendChild(approvalRow());
  });

  // Day dates from the server's schedule (Day 1 = start date).
  var currentDayDates = [];

  function renderProjectMetrics(m) {
    currentDayDates = (m && m.dayDates) || [];
    var el = document.getElementById("pr-metrics");
    if (!m) {
      el.innerHTML = "";
      return;
    }
    el.innerHTML =
      '<div><b>' + (m.calendarDay != null ? m.calendarDay + "/" + m.totalDays : "—") + "</b><span>Día calendario</span></div>" +
      "<div><b>" + m.documentedWorkdays + "</b><span>Jornadas documentadas</span></div>" +
      "<div><b>" + m.milestonesDone + "/" + m.milestonesTotal + "</b><span>Hitos verificados · " + m.verifiedProgressPercent + "%</span></div>";
  }

  function renderProjectUpdates(updates) {
    var el = document.getElementById("pr-updates-list");
    if (!updates || !updates.length) {
      el.innerHTML = '<p class="admin-empty">Sin actualizaciones aún.</p>';
      return;
    }
    el.innerHTML = updates
      .slice()
      .sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; })
      .map(function (u) {
        var published = u.status === "published";
        return (
          '<div class="admin-meeting-row admin-update-row"><div class="admin-meeting-row__main">' +
          '<div class="admin-meeting-row__name">' + escapeHtml(u.date) + " · " + escapeHtml(u.title || "") +
          ' <span class="admin-pill admin-pill--' + (published ? "confirmed" : "pending") + '">' + (published ? "Publicada" : "Borrador") + "</span></div>" +
          (u.summary ? '<div class="admin-meeting-row__sub">' + escapeHtml(u.summary) + "</div>" : "") +
          '<div class="admin-update-row__actions">' +
          '<button type="button" class="admin-btn admin-btn--ghost admin-btn--xs" data-update-id="' + escapeHtml(u.id) + '" data-update-action="' + (published ? "unpublish" : "publish") + '">' + (published ? "Retirar" : "Publicar") + "</button>" +
          '<button type="button" class="admin-btn admin-btn--ghost admin-btn--xs" data-update-id="' + escapeHtml(u.id) + '" data-update-action="delete">Eliminar</button>' +
          "</div></div></div>"
        );
      })
      .join("");
  }

  document.getElementById("pr-updates-list").addEventListener("click", function (e) {
    var btn = e.target.closest("[data-update-action]");
    if (!btn) return;
    var action = btn.getAttribute("data-update-action");
    if (action === "delete" && !window.confirm("¿Eliminar esta actualización?")) return;
    btn.disabled = true;
    api("/api/admin/project", {
      method: "PATCH",
      body: JSON.stringify({ clientId: currentProjectClientId, updateAction: { id: btn.getAttribute("data-update-id"), action: action } }),
    }).then(function (res) {
      btn.disabled = false;
      if (!res.ok) return;
      renderProjectUpdates(res.data.project.dailyUpdates);
      renderProjectMetrics(res.data.metrics);
    });
  });

  function renderAccounts(accounts) {
    var el = document.getElementById("pr-accounts-list");
    if (!accounts || !accounts.length) {
      el.innerHTML = '<p class="admin-empty">Sin cuentas.</p>';
      return;
    }
    var canManage = currentUser && (currentUser.role === "owner" || currentUser.role === "manager");
    el.innerHTML = accounts
      .map(function (a) {
        return (
          '<div class="admin-meeting-row admin-update-row"><div class="admin-meeting-row__main">' +
          '<div class="admin-meeting-row__name">' + escapeHtml(a.username) +
          ' <span class="admin-pill admin-pill--' + (a.disabled ? "canceled" : "active") + '">' + (a.disabled ? "Desactivada" : "Activa") + "</span></div>" +
          (canManage
            ? '<div class="admin-update-row__actions">' +
              '<button type="button" class="admin-btn admin-btn--ghost admin-btn--xs" data-account="' + escapeHtml(a.username) + '" data-account-action="' + (a.disabled ? "enable" : "disable") + '">' + (a.disabled ? "Activar" : "Desactivar") + "</button>" +
              '<button type="button" class="admin-btn admin-btn--ghost admin-btn--xs" data-account="' + escapeHtml(a.username) + '" data-account-action="reset_password">Nueva contraseña</button>' +
              "</div>"
            : "") +
          "</div></div>"
        );
      })
      .join("");
  }

  document.getElementById("pr-accounts-list").addEventListener("click", function (e) {
    var btn = e.target.closest("[data-account-action]");
    if (!btn) return;
    var errEl = document.getElementById("pr-accounts-error");
    hide(errEl);
    var account = { username: btn.getAttribute("data-account"), action: btn.getAttribute("data-account-action") };
    if (account.action === "reset_password") {
      var pw = window.prompt("Nueva contraseña temporal para " + account.username + " (mínimo 10 caracteres):");
      if (!pw) return;
      account.password = pw;
    }
    btn.disabled = true;
    api("/api/admin/project", { method: "PATCH", body: JSON.stringify({ clientId: currentProjectClientId, account: account }) }).then(function (res) {
      btn.disabled = false;
      if (!res.ok) {
        errEl.textContent = res.data && res.data.error === "weak_password" ? "La contraseña debe tener al menos 10 caracteres." : "No se pudo actualizar la cuenta.";
        show(errEl);
        return;
      }
      openProject(currentProjectClientId);
    });
  });


  function openProject(clientId) {
    api("/api/admin/project?clientId=" + encodeURIComponent(clientId)).then(function (res) {
      if (!res.ok) return;
      var p = res.data.project;
      currentProjectClientId = clientId;
      document.getElementById("project-modal-title").textContent = p.businessName || clientId;
      renderProjectComms(document.getElementById("project-comms"), clientId);
      document.getElementById("pr-business-name").value = p.businessName || "";
      document.getElementById("pr-project-name").value = p.projectName || "";
      document.getElementById("pr-start-date").value = p.startDate || "";
      document.getElementById("pr-delivery-date").value = p.deliveryDate || "";
      document.getElementById("pr-schedule").value = p.schedule === "business" ? "business" : "calendar";
      document.getElementById("pr-holidays").value = (p.holidays || []).join(", ");
      document.getElementById("pr-phase").value = p.phase || "discover";
      document.getElementById("pr-status").value = p.status || "in_progress";
      document.getElementById("pr-activity").value = p.currentActivity || "";
      document.getElementById("pr-next-steps").value = p.nextSteps || "";

      var mEl = document.getElementById("pr-milestones");
      mEl.innerHTML = "";
      (p.milestones || []).forEach(function (m) { mEl.appendChild(milestoneRow(m)); });

      var aEl = document.getElementById("pr-approvals");
      aEl.innerHTML = "";
      (p.pendingApprovals || []).forEach(function (a) { aEl.appendChild(approvalRow(a)); });

      var isEmpty = !(p.milestones || []).length && !(p.dailyUpdates || []).length;
      var tpls = res.data.templates || [];
      document.getElementById("pr-template-select").innerHTML = tpls.map(function (t) {
        return '<option value="' + escapeHtml(t.key) + '">' + escapeHtml(t.label) + "</option>";
      }).join("");
      document.getElementById("pr-template-wrap").hidden = !(isEmpty && tpls.length);
      currentRoadmapList = res.data.roadmaps || [];
      renderRoadmap(p, currentRoadmapList);

      renderProjectMetrics(res.data.metrics);
      renderDaysEditor(p.days, p.startDate);
      hide(document.getElementById("pr-days-error"));
      hide(document.getElementById("pr-days-saved"));
      hide(document.getElementById("pr-dates-saved"));
      hide(document.getElementById("pr-dates-error"));
      renderProjectUpdates(p.dailyUpdates);
      renderAccounts(res.data.accounts);
      document.getElementById("pr-delete-wrap").hidden = (res.data.accounts || []).length > 0;
      document.getElementById("du-date").value = (res.data.metrics && res.data.metrics.today) || new Date().toISOString().slice(0, 10);
      document.getElementById("du-title").value = "";
      document.getElementById("du-summary").value = "";
      hide(document.getElementById("project-update-error"));
      hide(document.getElementById("daily-update-error"));
      hide(document.getElementById("pr-accounts-error"));
      show(projectModal);
    });
  }

  document.getElementById("pr-apply-template").addEventListener("click", function () {
    var key = document.getElementById("pr-template-select").value;
    if (!key) return;
    var btn = this;
    btn.disabled = true;
    api("/api/admin/project", { method: "PATCH", body: JSON.stringify({ clientId: currentProjectClientId, applyTemplate: key }) }).then(function (res) {
      btn.disabled = false;
      if (res.ok) openProject(currentProjectClientId);
    });
  });

  document.getElementById("pr-delete-project").addEventListener("click", function () {
    var typed = window.prompt("Esto elimina el proyecto “" + currentProjectClientId + "” (no tiene cuentas). Escribe su ID para confirmar:");
    if (typed == null) return;
    if (typed.trim().toLowerCase() !== currentProjectClientId) {
      window.alert("El ID no coincide. No se eliminó nada.");
      return;
    }
    api("/api/admin/project?clientId=" + encodeURIComponent(currentProjectClientId), { method: "DELETE" }).then(function (res) {
      if (!res.ok) {
        window.alert(res.data && res.data.error === "has_accounts" ? "Este proyecto tiene cuentas de socios; no se puede eliminar." : "No se pudo eliminar.");
        return;
      }
      hide(projectModal);
      loadClients();
    });
  });

  document.getElementById("project-modal-close").addEventListener("click", function () { hide(projectModal); });
  projectModal.addEventListener("click", function (e) {
    if (e.target === projectModal) hide(projectModal);
  });

  document.getElementById("project-update-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var errEl = document.getElementById("project-update-error");
    hide(errEl);

    var newlyDone = [];
    var milestones = Array.prototype.slice.call(document.getElementById("pr-milestones").children).map(function (row) {
      var status = row.querySelector(".pr-m-status").value;
      var title = row.querySelector(".pr-m-title").value.trim();
      if (status === "done" && row.dataset.initialStatus !== "done") newlyDone.push(title);
      return {
        id: row.dataset.id || undefined,
        title: title,
        note: row.querySelector(".pr-m-note").value.trim(),
        phase: row.querySelector(".pr-m-phase").value,
        status: status,
      };
    });
    if (newlyDone.length && !window.confirm("Vas a marcar como COMPLETADO:\n\n• " + newlyDone.join("\n• ") + "\n\n¿Está aprobado por el cliente y verificado?")) {
      return;
    }
    var approvals = Array.prototype.slice.call(document.getElementById("pr-approvals").children).map(function (row) {
      return {
        id: row.dataset.id || undefined,
        title: row.querySelector(".pr-a-title").value.trim(),
        description: row.querySelector(".pr-a-desc").value.trim(),
        status: row.querySelector(".pr-a-status").value,
        requestedAt: row.dataset.requestedAt || undefined,
      };
    });

    var payload = {
      clientId: currentProjectClientId,
      businessName: document.getElementById("pr-business-name").value.trim(),
      projectName: document.getElementById("pr-project-name").value.trim(),
      startDate: document.getElementById("pr-start-date").value,
      deliveryDate: document.getElementById("pr-delivery-date").value,
      schedule: document.getElementById("pr-schedule").value,
      holidays: document.getElementById("pr-holidays").value.split(/[\s,]+/).filter(Boolean),
      phase: document.getElementById("pr-phase").value,
      status: document.getElementById("pr-status").value,
      currentActivity: document.getElementById("pr-activity").value,
      nextSteps: document.getElementById("pr-next-steps").value,
      milestones: milestones,
      pendingApprovals: approvals,
    };

    api("/api/admin/project", { method: "PATCH", body: JSON.stringify(payload) }).then(function (res) {
      if (!res.ok) {
        errEl.textContent = "No se pudo guardar. Revisa que cada hito y aprobación tenga título.";
        show(errEl);
        return;
      }
      hide(projectModal);
      loadClients();
    });
  });

  // Dates have their own save so they don't depend on the long form below.
  document.getElementById("pr-save-dates").addEventListener("click", function () {
    var btn = this;
    var okEl = document.getElementById("pr-dates-saved");
    var errEl = document.getElementById("pr-dates-error");
    hide(okEl);
    hide(errEl);
    var startDate = document.getElementById("pr-start-date").value;
    if (!startDate) {
      errEl.textContent = "Elige una fecha de inicio.";
      show(errEl);
      return;
    }
    btn.disabled = true;
    api("/api/admin/project", {
      method: "PATCH",
      body: JSON.stringify({
        clientId: currentProjectClientId,
        startDate: startDate,
        deliveryDate: document.getElementById("pr-delivery-date").value,
        schedule: document.getElementById("pr-schedule").value,
        holidays: document.getElementById("pr-holidays").value.split(/[\s,]+/).filter(Boolean),
      }),
    }).then(function (res) {
      btn.disabled = false;
      if (!res.ok) {
        var code = res.data && res.data.error;
        errEl.textContent = code === "invalid_holidays"
          ? "Revisa los feriados: usa el formato AAAA-MM-DD separados por comas."
          : "No se pudieron guardar las fechas (" + (code || res.status) + ").";
        show(errEl);
        return;
      }
      var p = res.data.project;
      var m = res.data.metrics || {};
      document.getElementById("pr-start-date").value = p.startDate || "";
      document.getElementById("pr-delivery-date").value = p.deliveryDate || "";
      renderProjectMetrics(m);
      renderDaysEditor(p.days, p.startDate);
      okEl.textContent = "Fechas guardadas ✓" + (m.calendarDay != null && m.totalDays ? " · Hoy es el día " + m.calendarDay + " de " + m.totalDays + "." : "");
      show(okEl);
      loadClients();
    });
  });

  var dailyUpdateForm = document.getElementById("daily-update-form");
  dailyUpdateForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var errEl = document.getElementById("daily-update-error");
    hide(errEl);
    var status = (e.submitter && e.submitter.getAttribute("data-du-status")) || "draft";
    var payload = {
      clientId: currentProjectClientId,
      addDailyUpdate: {
        date: document.getElementById("du-date").value,
        title: document.getElementById("du-title").value.trim(),
        summary: document.getElementById("du-summary").value.trim(),
        status: status,
      },
    };
    var buttons = dailyUpdateForm.querySelectorAll("button[type=submit]");
    Array.prototype.forEach.call(buttons, function (b) { b.disabled = true; });
    api("/api/admin/project", { method: "PATCH", body: JSON.stringify(payload) }).then(function (res) {
      Array.prototype.forEach.call(buttons, function (b) { b.disabled = false; });
      if (!res.ok) {
        errEl.textContent = "No se pudo guardar la actualización (fecha y titular son obligatorios).";
        show(errEl);
        return;
      }
      renderProjectUpdates(res.data.project.dailyUpdates);
      renderProjectMetrics(res.data.metrics);
      document.getElementById("du-title").value = "";
      document.getElementById("du-summary").value = "";
    });
  });

  /* ------------------------------ Toasts -------------------------------- */
  // Short confirmation or error, announced to screen readers; replaces
  // window.alert for routine results.
  function toast(message, kind) {
    var wrap = document.getElementById("mg-toasts");
    var el = document.createElement("div");
    el.className = "mg-toast mg-toast--" + (kind || "info");
    el.setAttribute("role", kind === "error" ? "alert" : "status");
    el.textContent = message;
    wrap.appendChild(el);
    requestAnimationFrame(function () { el.classList.add("is-in"); });
    setTimeout(function () {
      el.classList.remove("is-in");
      setTimeout(function () { el.remove(); }, 250);
    }, kind === "error" ? 6000 : 3200);
  }

  /* ------------------------- Collapsible sidebar ------------------------ */
  var collapseBtn = document.getElementById("mg-collapse");
  function setCollapsed(on) {
    document.body.classList.toggle("mg-sidebar-collapsed", on);
    collapseBtn.setAttribute("aria-pressed", on ? "true" : "false");
    collapseBtn.setAttribute("aria-label", on ? "Expandir menú" : "Contraer menú");
    collapseBtn.title = on ? "Expandir menú" : "Contraer menú";
    try { localStorage.setItem("mg-sidebar-collapsed", on ? "1" : "0"); } catch (e) { /* private mode */ }
  }
  collapseBtn.addEventListener("click", function () { setCollapsed(!document.body.classList.contains("mg-sidebar-collapsed")); });
  try { if (localStorage.getItem("mg-sidebar-collapsed") === "1") setCollapsed(true); } catch (e) { /* ignore */ }
  // Labels become tooltips when collapsed.
  Array.prototype.slice.call(document.querySelectorAll(".mg-sidebar .mg-nav__item")).forEach(function (b) {
    b.title = b.textContent.trim();
  });

  /* -------------------------- Contact picker ---------------------------- */
  // Shared by "Nueva oportunidad" and "Nueva reunión": a searchable list of
  // the contacts this user can see (same endpoint as Contactos).
  var pickerContacts = null;
  function loadPickerContacts() {
    if (pickerContacts) return Promise.resolve(pickerContacts);
    return api("/api/admin/crm?r=contacts").then(function (res) {
      pickerContacts = res.ok ? res.data.contacts || [] : [];
      return pickerContacts;
    });
  }
  function contactLabel(c) {
    return [c.name, c.company, c.email].filter(Boolean).join(" · ");
  }
  function fillPicker(datalistId) {
    return loadPickerContacts().then(function (list) {
      var dl = document.getElementById(datalistId);
      dl.innerHTML = "";
      list.forEach(function (c) {
        var o = document.createElement("option");
        o.value = contactLabel(c);
        dl.appendChild(o);
      });
      return list;
    });
  }
  function pickedContact(inputId) {
    var v = document.getElementById(inputId).value.trim();
    return (pickerContacts || []).find(function (c) { return contactLabel(c) === v; }) || null;
  }
  function ownerOptions(sel, selected, allowNone) {
    return ensureOwners().then(function (owners) {
      var names = owners.slice();
      if (selected && names.indexOf(selected) === -1) names.push(selected);
      sel.innerHTML = (allowNone ? '<option value="">Sin asignar</option>' : "") + names.map(function (n) {
        return '<option value="' + escapeHtml(n) + '">' + escapeHtml(n) + "</option>";
      }).join("");
      sel.value = selected || (allowNone ? "" : currentUser.username);
    });
  }

  /* --------------------------- New opportunity -------------------------- */
  var newOppModal = document.getElementById("newopp-modal-backdrop");
  var newOppForm = document.getElementById("newopp-form");
  var newOppMode = "existing";
  document.getElementById("newopp-stage").innerHTML = STAGES.filter(pipelineIsOpenStage).map(function (st) {
    return '<option value="' + st + '">' + STAGE_LABELS[st] + "</option>";
  }).join("");
  function pipelineIsOpenStage(st) { return st !== "ganado" && st !== "perdido"; }
  function setNewOppMode(mode) {
    newOppMode = mode;
    document.querySelectorAll("[data-newopp-mode]").forEach(function (b) { b.classList.toggle("is-active", b.getAttribute("data-newopp-mode") === mode); });
    document.getElementById("newopp-existing").hidden = mode !== "existing";
    document.querySelectorAll("[data-newcontact]").forEach(function (el) { el.hidden = mode !== "new"; });
  }
  document.querySelectorAll("[data-newopp-mode]").forEach(function (b) {
    b.addEventListener("click", function () { setNewOppMode(b.getAttribute("data-newopp-mode")); });
  });
  document.getElementById("newopp-contact").addEventListener("input", function () {
    var c = pickedContact("newopp-contact");
    var hint = document.getElementById("newopp-contact-hint");
    if (!c) { hint.textContent = ""; return; }
    var open = allOpps.find(function (o) { return o.contactId === c.id && pipelineIsOpen(o); });
    hint.textContent = open ? "Este contacto ya tiene una oportunidad abierta («" + open.title + "», " + STAGE_LABELS[open.stage] + "). Ciérrala antes de abrir otra." : "";
  });
  document.getElementById("opp-new-btn").addEventListener("click", function () {
    newOppForm.reset();
    setNewOppMode("existing");
    hide(document.getElementById("newopp-error"));
    document.getElementById("newopp-contact-hint").textContent = "";
    pickerContacts = null;
    fillPicker("newopp-contacts");
    var sel = document.getElementById("newopp-owner");
    ownerOptions(sel, currentUser.username, true).then(function () { sel.disabled = currentUser.role === "sales"; });
    show(newOppModal);
    setTimeout(function () { document.getElementById("newopp-contact").focus(); }, 50);
  });
  function closeNewOpp() { hide(newOppModal); }
  document.getElementById("newopp-close").addEventListener("click", closeNewOpp);
  newOppModal.addEventListener("click", function (e) { if (e.target === newOppModal) closeNewOpp(); });

  newOppForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var err = document.getElementById("newopp-error");
    hide(err);
    var btn = newOppForm.querySelector("button[type=submit]");
    function fail(msg) { btn.disabled = false; err.textContent = msg; show(err); }
    btn.disabled = true;
    var contactStep;
    if (newOppMode === "existing") {
      var c = pickedContact("newopp-contact");
      if (!c) return fail("Elige un contacto de la lista, o cambia a «Contacto nuevo».");
      contactStep = Promise.resolve(c.id);
    } else {
      contactStep = api("/api/admin/crm?r=contact", { method: "POST", body: JSON.stringify({
        name: document.getElementById("nc2-name").value,
        company: document.getElementById("nc2-company").value,
        email: document.getElementById("nc2-email").value,
        phone: document.getElementById("nc2-phone").value,
      }) }).then(function (res) {
        if (res.ok) { pickerContacts = null; return res.data.contact.id; }
        var code = res.data && res.data.error;
        if (code === "email_exists") {
          if (res.data.contactId) {
            setNewOppMode("existing");
            throw new Error("Ya existe un contacto con ese email. Búscalo en «Contacto existente».");
          }
          throw new Error("Ya existe un contacto con ese email.");
        }
        throw new Error({ name_required: "Escribe al menos el nombre o el negocio.", invalid_email: "Revisa el email." }[code] || "No se pudo crear el contacto.");
      });
    }
    contactStep.then(function (contactId) {
      var body = {
        contactId: contactId,
        title: document.getElementById("newopp-title").value,
        stage: document.getElementById("newopp-stage").value,
        value: document.getElementById("newopp-value").value.trim() || null,
        currency: document.getElementById("newopp-currency").value,
        nextAction: document.getElementById("newopp-action").value,
        nextFollowUpAt: document.getElementById("newopp-next").value || null,
      };
      if (currentUser.role !== "sales") body.owner = document.getElementById("newopp-owner").value || null;
      return api("/api/admin/crm?r=opp", { method: "POST", body: JSON.stringify(body) });
    }).then(function (res) {
      if (!res.ok) return fail(oppErrorText(res.data && res.data.error));
      btn.disabled = false;
      closeNewOpp();
      toast("Oportunidad creada.", "success");
      allOpps.push(Object.assign({}, res.data.opp, { contact: null }));
      loadPipeline();
      loadOverview();
    }, function (ex) { fail(ex.message); });
  });

  /* ------------------------------ Meetings ------------------------------ */
  var apptModal = document.getElementById("appt-modal-backdrop");
  var apptForm = document.getElementById("appt-form");
  var currentAppt = null; // calendar event of a manual meeting being edited
  ACTIVITY_LABELS.meeting_created = "Reunión interna creada";
  ACTIVITY_LABELS.meeting_rescheduled = "Reunión reprogramada";
  ACTIVITY_LABELS.meeting_canceled = "Reunión cancelada";
  ACTIVITY_LABELS.meeting_completed = "Reunión realizada";

  function pad2(n) { return String(n).padStart(2, "0"); }
  function localDateValue(d) { return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
  function localTimeValue(d) { return pad2(d.getHours()) + ":" + pad2(d.getMinutes()); }

  function openApptModal(ev, preset) {
    currentAppt = ev || null;
    apptForm.reset();
    hide(document.getElementById("appt-error"));
    var editing = Boolean(ev);
    document.getElementById("appt-modal-title").textContent = editing ? (ev.eventName || "Reunión") : "Nueva reunión";
    document.getElementById("appt-modal-sub").textContent = editing
      ? (ev.contactName || "") + (ev.company ? " · " + ev.company : "") + " · " + MEETING_STATUS[meetingKind(ev)]
      : "";
    document.getElementById("appt-contact-wrap").hidden = editing;
    document.getElementById("appt-complete").hidden = !editing || ev.status !== "active";
    document.getElementById("appt-cancel").hidden = !editing || ev.status === "canceled";
    document.getElementById("appt-save").textContent = editing ? "Guardar cambios" : "Guardar reunión";
    var disabled = editing && ev.status === "canceled";
    Array.prototype.forEach.call(apptForm.elements, function (el) { if (el.id !== "appt-close") el.disabled = disabled; });
    var start = editing ? new Date(ev.startTime) : (preset && preset.date) || roundedNow();
    document.getElementById("appt-date").value = localDateValue(start);
    document.getElementById("appt-time").value = localTimeValue(start);
    if (editing) {
      var mins = Math.round((Date.parse(ev.endTime) - Date.parse(ev.startTime)) / 60000);
      var dur = document.getElementById("appt-duration");
      if (!Array.prototype.some.call(dur.options, function (o) { return Number(o.value) === mins; })) {
        var o = document.createElement("option"); o.value = String(mins); o.textContent = mins + " min"; dur.appendChild(o);
      }
      dur.value = String(mins);
      document.getElementById("appt-title").value = ev.eventName || "";
      document.getElementById("appt-meet").value = ev.meetUrl || "";
      document.getElementById("appt-notes").value = ev.notes || "";
    } else {
      pickerContacts = null;
      fillPicker("appt-contacts");
      if (preset && preset.contactLabel) document.getElementById("appt-contact").value = preset.contactLabel;
    }
    ownerOptions(document.getElementById("appt-owner"), editing ? ev.owner : currentUser.username, false);
    var quick = document.getElementById("appt-quick");
    quick.innerHTML = "";
    quick.hidden = !(editing && (ev.meetUrl || ev.contactId));
    if (editing && ev.meetUrl) quick.appendChild(meetButton(ev.meetUrl));
    if (editing && ev.contactId) {
      var cb = document.createElement("button");
      cb.type = "button"; cb.className = "admin-btn admin-btn--ghost"; cb.textContent = "Abrir contacto";
      cb.addEventListener("click", function () { hide(apptModal); openContact(ev.contactId); });
      quick.appendChild(cb);
    }
    var hist = document.getElementById("appt-history");
    hist.innerHTML = "";
    hist.hidden = !(editing && ev.history && ev.history.length);
    if (editing) (ev.history || []).slice().reverse().forEach(function (h) {
      var li = document.createElement("li");
      var label = { created: "Creada", rescheduled: "Reprogramada", canceled: "Cancelada", completed: "Realizada", reopened: "Reabierta" }[h.action] || h.action;
      li.innerHTML = escapeHtml(label + (h.start && h.action !== "canceled" ? ": " + fmtDateTimeShort(h.start) : "") + (h.reason ? " · " + h.reason : "")) +
        "<small>" + escapeHtml(fmtDateTime(h.at) + " · " + (h.by || "")) + "</small>";
      hist.appendChild(li);
    });
    show(apptModal);
  }
  function roundedNow() {
    var d = new Date();
    d.setMinutes(Math.ceil((d.getMinutes() + 1) / 15) * 15, 0, 0);
    return d;
  }
  function meetButton(url) {
    var a = document.createElement("a");
    a.className = "admin-btn mg-meet-btn";
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = "Unirse a Google Meet ↗";
    return a;
  }
  function fmtDateTimeShort(iso) {
    var d = new Date(iso);
    return d.toLocaleDateString("es-DO", { weekday: "short", day: "numeric", month: "short" }) + ", " + fmtTime(iso);
  }
  function closeAppt() { hide(apptModal); }
  document.getElementById("appt-close").addEventListener("click", closeAppt);
  apptModal.addEventListener("click", function (e) { if (e.target === apptModal) closeAppt(); });
  document.getElementById("cal-new").addEventListener("click", function () {
    var preset = calShowingDayKey && calSelectedDay ? { date: (function () { var d = roundedNow(); var t = new Date(calSelectedDay); t.setHours(d.getHours() < 9 ? 10 : d.getHours(), d.getMinutes(), 0, 0); return t; })() } : null;
    openApptModal(null, preset);
  });

  function apptError(code) {
    return {
      contact_not_found: "Elige un contacto de la lista.",
      invalid_start: "Revisa la fecha y la hora.",
      invalid_duration: "Duración no válida.",
      invalid_meet_url: "El enlace debe empezar por https://",
      invalid_owner: "Ese responsable no tiene una cuenta activa.",
      duplicate_meeting: "Este contacto ya tiene una reunión a esa hora.",
      version_conflict: "Otra persona cambió esta reunión. Vuelve a abrirla.",
      meeting_canceled: "La reunión está cancelada.",
    }[code] || "No se pudo guardar la reunión.";
  }
  function afterAppt(res, okMsg) {
    var err = document.getElementById("appt-error");
    if (!res.ok) { err.textContent = apptError(res.data && res.data.error); show(err); return; }
    closeAppt();
    toast(okMsg, "success");
    refreshCalendar();
  }
  function refreshCalendar() {
    if (!calInitialized) return;
    loadCalendarGrid();
    loadUpcoming();
    if (currentPage === "overview") loadOverview();
  }

  apptForm.addEventListener("submit", function (e) {
    e.preventDefault();
    hide(document.getElementById("appt-error"));
    var date = document.getElementById("appt-date").value;
    var time = document.getElementById("appt-time").value;
    var start = new Date(date + "T" + time);
    if (!date || !time || isNaN(start.getTime())) { afterAppt({ ok: false, data: { error: "invalid_start" } }); return; }
    var btn = document.getElementById("appt-save");
    btn.disabled = true;
    var common = {
      title: document.getElementById("appt-title").value,
      durationMinutes: Number(document.getElementById("appt-duration").value),
      owner: document.getElementById("appt-owner").value,
      meetUrl: document.getElementById("appt-meet").value.trim(),
      notes: document.getElementById("appt-notes").value,
    };
    if (!currentAppt) {
      var c = pickedContact("appt-contact");
      if (!c) { btn.disabled = false; afterAppt({ ok: false, data: { error: "contact_not_found" } }); return; }
      api("/api/admin/crm?r=appointment", { method: "POST", body: JSON.stringify(Object.assign({ contactId: c.id, start: start.toISOString() }, common)) })
        .then(function (res) { btn.disabled = false; afterAppt(res, "Reunión creada."); });
      return;
    }
    // Edit: details first, then a reschedule if the time changed.
    var ev = currentAppt;
    api("/api/admin/crm?r=appointment", { method: "PATCH", body: JSON.stringify(Object.assign({ id: ev.uuid, version: ev.version, action: "update" }, common)) })
      .then(function (res) {
        if (!res.ok || Date.parse(ev.startTime) === start.getTime()) return { res: res, moved: false };
        return api("/api/admin/crm?r=appointment", { method: "PATCH", body: JSON.stringify({ id: ev.uuid, version: res.data.appointment.version, action: "reschedule", start: start.toISOString(), durationMinutes: common.durationMinutes }) })
          .then(function (r2) { return { res: r2, moved: true }; });
      })
      .then(function (out) { btn.disabled = false; afterAppt(out.res, out.moved ? "Reunión reprogramada." : "Reunión actualizada."); });
  });
  document.getElementById("appt-cancel").addEventListener("click", function () {
    var reason = window.prompt("¿Cancelar esta reunión? Motivo (opcional). No se envía ningún aviso al contacto.", "");
    if (reason === null) return;
    api("/api/admin/crm?r=appointment", { method: "PATCH", body: JSON.stringify({ id: currentAppt.uuid, version: currentAppt.version, action: "cancel", reason: reason }) })
      .then(function (res) { afterAppt(res, "Reunión cancelada."); });
  });
  document.getElementById("appt-complete").addEventListener("click", function () {
    api("/api/admin/crm?r=appointment", { method: "PATCH", body: JSON.stringify({ id: currentAppt.uuid, version: currentAppt.version, action: "complete" }) })
      .then(function (res) { afterAppt(res, "Reunión marcada como realizada."); });
  });

  // Every dialog is announced as one, named by its title.
  Array.prototype.forEach.call(document.querySelectorAll(".admin-modal"), function (m, i) {
    var title = m.querySelector(".admin-modal__title");
    if (!title.id) title.id = "admin-modal-title-" + i;
    m.setAttribute("role", "dialog");
    m.setAttribute("aria-modal", "true");
    m.setAttribute("aria-labelledby", title.id);
  });

  // Escape closes the top-most open dialog.
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    var open = Array.prototype.slice.call(document.querySelectorAll(".admin-modal-backdrop")).filter(function (m) { return !m.hidden; });
    if (open.length) hide(open[open.length - 1]);
  });

  /* ------------------------------ Finanzas ------------------------------ */
  // Internal and confidential. The server checks every permission; the
  // page only hides what the account can't use.
  var finTab = "";
  var finMonth = null;
  var finMeta = null;       // {permissions, categories, settingsVersion, currentMonth}
  var finProjects = null;
  var finData = null;       // last month payload
  var finTemplates = [];
  var finEditing = null;    // expense being edited
  var finView = "concepto"; // "concepto" (unified) or "detalle"
  var finConcepts = [];
  var finRecEditing = null; // template being edited
  var FIN_STATUS = { pagado: "Pagado", pendiente: "Pendiente", planificado: "Planificado" };
  var FIN_FREQ = { mensual: "Mensual", trimestral: "Trimestral", anual: "Anual" };
  var FIN_ERRORS = {
    name_required: "Escribe el nombre del gasto.",
    invalid_amount: "Monto no válido. Usa un número mayor que cero, con hasta 2 decimales.",
    invalid_currency: "Moneda no válida.",
    fx_rate_required: "Para DOP indica la tasa de cambio (DOP por 1 USD).",
    fx_date_required: "Para DOP indica la fecha de la tasa.",
    invalid_category: "Elige una categoría activa.",
    invalid_kind: "Tipo no válido.",
    invalid_project: "Ese proyecto no existe.",
    invalid_date: "Indica la fecha del gasto.",
    invalid_due_date: "Fecha de vencimiento no válida.",
    invalid_status: "Estado no válido.",
    invalid_paid_at: "Fecha de pago no válida.",
    invalid_receipt_url: "El enlace del recibo debe empezar con https://.",
    invalid_frequency: "Elige la frecuencia.",
    invalid_start_month: "Indica el primer mes.",
    invalid_end_month: "El último mes no puede ser anterior al primero.",
    invalid_day: "El día debe estar entre 1 y 31.",
    from_in_past: "Los cambios no pueden aplicar a meses pasados.",
    invalid_from: "Mes no válido.",
    version_conflict: "Alguien más cambió este registro. Ciérralo y vuelve a abrirlo.",
    archived: "Este registro está archivado.",
    forbidden: "No tienes permiso para esta acción.",
    invalid_categories: "Revisa las categorías: cada una necesita un nombre y debe quedar al menos una activa.",
  };
  var MONTHS_ES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

  function finErr(res) {
    return FIN_ERRORS[res && res.data && res.data.error] || "No se pudo guardar. Intenta de nuevo.";
  }
  function usd(cents) {
    return new Intl.NumberFormat("es-DO", { style: "currency", currency: "USD", minimumFractionDigits: 2 }).format((cents || 0) / 100);
  }
  function amountIn(cents, currency) {
    return new Intl.NumberFormat("es-DO", { style: "currency", currency: currency, minimumFractionDigits: 2 }).format(cents / 100);
  }
  function centsToInput(c) { return (c / 100).toFixed(2); }
  function monthLabel(m) {
    var p = m.split("-");
    var s = MONTHS_ES[Number(p[1]) - 1] + " " + p[0];
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  function shiftMonth(m, n) {
    var p = m.split("-").map(Number);
    var i = p[0] * 12 + (p[1] - 1) + n;
    return Math.floor(i / 12) + "-" + pad2((i % 12) + 1);
  }
  function fmtDay(d) {
    if (!d) return "";
    var p = d.split("-");
    return Number(p[2]) + " " + MONTHS_ES[Number(p[1]) - 1].slice(0, 3);
  }
  function catName(id) {
    var c = finMeta && finMeta.categories.filter(function (x) { return x.id === id; })[0];
    return c ? c.name : id;
  }
  function canWrite() { return Boolean(finMeta && finMeta.permissions.gastos); }

  function finLoadMeta() {
    return api("/api/admin/finance?r=me").then(function (res) {
      if (!res.ok) throw res;
      finMeta = res.data;
      if (!finMonth) finMonth = finMeta.currentMonth;
      Array.prototype.forEach.call(document.querySelectorAll("[data-fin-write]"), function (el) { el.hidden = !canWrite(); });
      Array.prototype.forEach.call(document.querySelectorAll("[data-fin-owner]"), function (el) { el.hidden = !finMeta.permissions.planificar; });
      Array.prototype.forEach.call(document.querySelectorAll("[data-fin-income]"), function (el) { el.hidden = !finMeta.permissions.ingresos; });
      fillCategorySelects();
    });
  }

  function fillCategorySelects() {
    var filter = document.getElementById("fin-filter-category");
    var keep = filter.value;
    filter.innerHTML = '<option value="">Todas las categorías</option>';
    finMeta.categories.forEach(function (c) {
      var o = document.createElement("option"); o.value = c.id; o.textContent = c.name + (c.archived ? " (archivada)" : ""); filter.appendChild(o);
    });
    filter.value = keep;
  }

  function categoryOptions(select, current) {
    select.innerHTML = "";
    finMeta.categories.forEach(function (c) {
      if (c.archived && c.id !== current) return;
      var o = document.createElement("option"); o.value = c.id; o.textContent = c.name + (c.archived ? " (archivada)" : "");
      select.appendChild(o);
    });
    if (current) select.value = current;
  }

  function loadFinProjects() {
    if (finProjects) return Promise.resolve(finProjects);
    return api("/api/admin/finance?r=projects").then(function (res) {
      finProjects = res.ok ? res.data.projects : [];
      return finProjects;
    });
  }
  function projectOptions(select, current) {
    select.innerHTML = '<option value="">Gasto general de la empresa</option>';
    (finProjects || []).forEach(function (p) {
      var o = document.createElement("option"); o.value = p.clientId; o.textContent = p.name; select.appendChild(o);
    });
    select.value = current || "";
  }
  function projectName(id) {
    var p = (finProjects || []).filter(function (x) { return x.clientId === id; })[0];
    return p ? p.name : id;
  }

  function finTabsAllowed() {
    var p = finMeta.permissions;
    var tabs = [];
    if (p.ver) tabs.push("resumen");
    if (p.ver || p.ingresos) tabs.push("ingresos");
    if (p.ver || p.gastos) tabs.push("gastos", "recurrentes");
    if (p.ver || p.proyecciones || p.planificar) tabs.push("presupuesto");
    if (p.proyecciones || p.planificar) tabs.push("proyecciones");
    if (p.ver) tabs.push("cfo");
    if (p.owner) tabs.push("historial");
    return tabs;
  }

  function showFinance(sub) {
    var start = finMeta ? Promise.resolve() : finLoadMeta();
    start.then(function () {
      var tabs = finTabsAllowed();
      finTab = tabs.indexOf(sub) !== -1 ? sub : tabs.indexOf(finTab) !== -1 ? finTab : tabs[0];
      Array.prototype.forEach.call(document.querySelectorAll("[data-fin-tab]"), function (b) {
        var t = b.getAttribute("data-fin-tab");
        b.hidden = tabs.indexOf(t) === -1;
        var on = t === finTab;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
      });
      Array.prototype.forEach.call(document.querySelectorAll("[data-fin-panel]"), function (p) {
        p.hidden = p.getAttribute("data-fin-panel") !== finTab;
      });
      document.getElementById("fin-monthbar").hidden = finTab === "recurrentes" || finTab === "historial";
      var hash = "#/finance/" + finTab;
      if (window.location.hash !== hash) history.replaceState(null, "", hash);
      loadFinProjects().then(loadFinTab);
    }).catch(function () {
      var e = document.getElementById("fin-error");
      e.textContent = "No se pudo abrir Finanzas.";
      show(e);
    });
  }

  function loadFinTab() {
    document.getElementById("fin-month-label").textContent = monthLabel(finMonth);
    if (finTab === "resumen") loadFinSummary();
    if (finTab === "ingresos") loadFinIncome();
    if (finTab === "gastos") loadFinMonth();
    if (finTab === "recurrentes") loadFinTemplates();
    if (finTab === "presupuesto") loadFinBudget();
    if (finTab === "proyecciones") loadFinProjections();
    if (finTab === "cfo") window.MGCfo.load(finMonth);
    if (finTab === "historial") loadFinAudit();
  }
  Array.prototype.forEach.call(document.querySelectorAll("[data-fin-tab]"), function (b) {
    b.addEventListener("click", function () { showFinance(b.getAttribute("data-fin-tab")); });
  });

  /* Gastos del mes */
  function loadFinMonth() {
    document.getElementById("fin-month-label").textContent = monthLabel(finMonth);
    document.getElementById("fin-next").disabled = false;
    var kpis = document.getElementById("fin-kpis");
    var kpiVals = kpis.querySelectorAll("b");
    Array.prototype.forEach.call(kpiVals, function (b) { b.classList.add("is-loading"); });
    hide(document.getElementById("fin-error"));
    var month = finMonth;
    api("/api/admin/finance?r=expenses&month=" + month + (document.getElementById("fin-show-archived").checked ? "&archived=1" : "")).then(function (res) {
      if (month !== finMonth) return;
      Array.prototype.forEach.call(kpiVals, function (b) { b.classList.remove("is-loading"); });
      if (!res.ok) {
        var e = document.getElementById("fin-error");
        e.textContent = res.status === 403 ? "No tienes acceso a los gastos." : "No se pudieron cargar los gastos.";
        show(e);
        return;
      }
      finData = res.data;
      renderFinMonth();
    });
  }

  function renderFinMonth() {
    var t = finData.totals;
    document.getElementById("fin-total").textContent = usd(t.totalUsdCents);
    document.getElementById("fin-total-note").textContent = t.count + (t.count === 1 ? " gasto" : " gastos") + (finData.archivedCount ? " · " + finData.archivedCount + " archivado" + (finData.archivedCount === 1 ? "" : "s") : "");
    document.getElementById("fin-paid").textContent = usd(t.paidUsdCents);
    document.getElementById("fin-unpaid").textContent = usd(t.unpaidUsdCents);
    document.getElementById("fin-planned").textContent = usd(t.plannedUsdCents);

    var bars = document.getElementById("fin-by-category");
    bars.innerHTML = "";
    var cats = Object.keys(t.byCategory).sort(function (a, b) { return t.byCategory[b] - t.byCategory[a]; });
    var max = cats.length ? t.byCategory[cats[0]] : 0;
    if (!cats.length) bars.innerHTML = '<p class="admin-empty">Sin gastos en este mes.</p>';
    cats.forEach(function (id) {
      var v = t.byCategory[id];
      var row = document.createElement("button");
      row.type = "button";
      row.className = "fin-bar";
      row.title = "Filtrar por " + catName(id);
      row.innerHTML = '<span class="fin-bar__label"></span><span class="fin-bar__track"><i></i></span><span class="fin-bar__value"></span>';
      row.querySelector(".fin-bar__label").textContent = catName(id);
      row.querySelector("i").style.width = Math.max(2, Math.round((v / max) * 100)) + "%";
      row.querySelector(".fin-bar__value").textContent = usd(v) + " · " + Math.round((v / t.totalUsdCents) * 100) + "%";
      row.addEventListener("click", function () { document.getElementById("fin-filter-category").value = id; renderFinList(); });
      bars.appendChild(row);
    });
    var split = document.getElementById("fin-split");
    split.textContent = t.count ? "Fijos " + usd(t.fixedUsdCents) + " · Variables " + usd(t.variableUsdCents) : "";

    var up = document.getElementById("fin-upcoming");
    up.innerHTML = "";
    (finData.upcoming || []).forEach(function (u) {
      var row = document.createElement("div");
      row.className = "fin-upcoming__row";
      var name = document.createElement("span"); name.textContent = u.name + " · día " + u.dayOfMonth;
      var val = document.createElement("b"); val.textContent = usd(u.amountUsdCents);
      row.appendChild(name); row.appendChild(val);
      up.appendChild(row);
    });
    document.getElementById("fin-upcoming-empty").hidden = (finData.upcoming || []).length > 0;
    renderFinList();
  }

  function renderFinList() {
    if (!finData) return;
    var q = document.getElementById("fin-search").value.trim().toLowerCase();
    var cat = document.getElementById("fin-filter-category").value;
    var st = document.getElementById("fin-filter-status").value;
    var list = document.getElementById("fin-list");
    list.innerHTML = "";
    var rows = finData.expenses.filter(function (e) {
      if (cat && e.category !== cat) return false;
      if (st && e.status !== st) return false;
      if (q && (e.name + " " + (e.vendor || "") + " " + (e.description || "")).toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
    if (finView === "concepto") renderConcepts(list, rows);
    else rows.forEach(function (e) { list.appendChild(finRow(e)); });
    var empty = document.getElementById("fin-empty");
    empty.textContent = finData.expenses.length ? "Ningún gasto coincide con los filtros." : "No hay gastos registrados en este mes.";
    empty.hidden = rows.length > 0;
  }

  // Unified view: one line per concept (same name, case-insensitive)
  // inside its category, with the month's total.
  function renderConcepts(list, rows) {
    var cats = {};
    rows.forEach(function (e) {
      var c = cats[e.category] || (cats[e.category] = { total: 0, concepts: {} });
      var key = e.name.trim().toLowerCase();
      var k = c.concepts[key] || (c.concepts[key] = { name: e.name.trim(), total: 0, paid: 0, unpaid: 0, planned: 0, count: 0, dop: false });
      if (!e.archived) {
        c.total += e.amountUsdCents;
        k.total += e.amountUsdCents;
        if (e.status === "pagado") k.paid += e.amountUsdCents;
        else if (e.status === "pendiente") k.unpaid += e.amountUsdCents;
        else k.planned += e.amountUsdCents;
      }
      k.count += 1;
      if (e.currency === "DOP") k.dop = true;
    });
    Object.keys(cats).sort(function (a, b) { return cats[b].total - cats[a].total; }).forEach(function (id) {
      var c = cats[id];
      var group = document.createElement("section");
      group.className = "fin-group";
      var head = document.createElement("div");
      head.className = "fin-group__head";
      var hn = document.createElement("span"); hn.textContent = catName(id);
      var ht = document.createElement("b"); ht.textContent = usd(c.total);
      head.appendChild(hn); head.appendChild(ht);
      group.appendChild(head);
      Object.keys(c.concepts).map(function (k) { return c.concepts[k]; })
        .sort(function (a, b) { return b.total - a.total; })
        .forEach(function (k) {
          var row = document.createElement("button");
          row.type = "button";
          row.className = "fin-concept";
          row.title = "Ver el detalle de " + k.name;
          var name = document.createElement("span"); name.className = "fin-concept__name"; name.textContent = k.name;
          var meta = document.createElement("small");
          var bits = [];
          if (k.count > 1) bits.push(k.count + " registros");
          if (k.unpaid) bits.push("por pagar " + usd(k.unpaid));
          if (k.planned) bits.push("planificado " + usd(k.planned));
          if (!k.unpaid && !k.planned && k.paid) bits.push("pagado");
          if (k.dop) bits.push("incluye DOP");
          meta.textContent = bits.join(" · ");
          name.appendChild(meta);
          var total = document.createElement("span"); total.className = "fin-concept__total"; total.textContent = usd(k.total);
          row.appendChild(name); row.appendChild(total);
          row.addEventListener("click", function () {
            document.getElementById("fin-search").value = k.name;
            setFinView("detalle");
          });
          group.appendChild(row);
        });
      list.appendChild(group);
    });
  }

  function setFinView(v) {
    finView = v;
    Array.prototype.forEach.call(document.querySelectorAll("[data-fin-view]"), function (b) {
      b.classList.toggle("is-active", b.getAttribute("data-fin-view") === v);
    });
    renderFinList();
  }
  Array.prototype.forEach.call(document.querySelectorAll("[data-fin-view]"), function (b) {
    b.addEventListener("click", function () { setFinView(b.getAttribute("data-fin-view")); });
  });

  function loadConcepts() {
    return api("/api/admin/finance?r=concepts").then(function (res) {
      if (!res.ok) return;
      finConcepts = res.data.concepts;
      var dl = document.getElementById("fin-concepts");
      dl.innerHTML = "";
      finConcepts.forEach(function (c) { var o = document.createElement("option"); o.value = c.name; dl.appendChild(o); });
    });
  }
  // Picking a known concept fills its usual category.
  ["fexp", "frec"].forEach(function (p) {
    document.getElementById(p + "-name").addEventListener("change", function () {
      var v = this.value.trim().toLowerCase();
      var hit = finConcepts.filter(function (c) { return c.name.toLowerCase() === v; })[0];
      var sel = document.getElementById(p + "-category");
      if (hit && Array.prototype.some.call(sel.options, function (o) { return o.value === hit.category; })) sel.value = hit.category;
    });
  });

  function finRow(e) {
    var row = document.createElement("button");
    row.type = "button";
    row.className = "fin-row" + (e.archived ? " is-archived" : "");
    var main = document.createElement("span"); main.className = "fin-row__main";
    var name = document.createElement("b"); name.textContent = e.name;
    var sub = document.createElement("small");
    sub.textContent = [catName(e.category), e.vendor, e.kind === "variable" ? "Variable" : "Fijo", e.projectId ? "Proyecto: " + projectName(e.projectId) : "", e.recurringId ? "Recurrente" : ""].filter(Boolean).join(" · ");
    main.appendChild(name); main.appendChild(sub);
    var date = document.createElement("span"); date.className = "fin-row__date"; date.textContent = fmtDay(e.date);
    var status = document.createElement("span");
    status.className = "admin-pill fin-pill fin-pill--" + e.status;
    status.textContent = e.archived ? "Archivado" : FIN_STATUS[e.status];
    var amount = document.createElement("span"); amount.className = "fin-row__amount";
    amount.textContent = usd(e.amountUsdCents);
    if (e.currency === "DOP") {
      var orig = document.createElement("small");
      orig.textContent = amountIn(e.amountCents, "DOP") + " · tasa " + e.fxRate;
      amount.appendChild(orig);
    }
    row.appendChild(date); row.appendChild(main); row.appendChild(status); row.appendChild(amount);
    row.addEventListener("click", function () { openExpense(e); });
    return row;
  }

  ["fin-search", "fin-filter-category", "fin-filter-status"].forEach(function (id) {
    document.getElementById(id).addEventListener(id === "fin-search" ? "input" : "change", renderFinList);
  });
  document.getElementById("fin-show-archived").addEventListener("change", loadFinMonth);
  document.getElementById("fin-prev").addEventListener("click", function () { finMonth = shiftMonth(finMonth, -1); loadFinTab(); });
  document.getElementById("fin-next").addEventListener("click", function () { finMonth = shiftMonth(finMonth, 1); loadFinTab(); });
  document.getElementById("fin-this-month").addEventListener("click", function () { finMonth = finMeta.currentMonth; loadFinTab(); });

  /* Modal de gasto */
  var fexpModal = document.getElementById("fexp-modal-backdrop");
  var fexpForm = document.getElementById("fexp-form");
  function fxToggle(prefix) {
    var dop = document.getElementById(prefix + "-currency").value === "DOP";
    Array.prototype.forEach.call(document.querySelectorAll("#" + prefix + "-form [data-fx]"), function (el) { el.hidden = !dop; });
    if (prefix === "fexp") fxPreview();
  }
  function fxPreview() {
    var out = document.getElementById("fexp-usd");
    var a = Number(String(document.getElementById("fexp-amount").value).replace(/,/g, ""));
    var r = Number(String(document.getElementById("fexp-rate").value).replace(/,/g, ""));
    out.textContent = a > 0 && r > 0 ? "Equivale a " + usd(Math.round((a * 100) / r)) + " con esta tasa. El valor en USD queda fijo al guardar." : "El valor en USD se calcula con la tasa que registres y queda fijo.";
  }
  ["fexp", "frec"].forEach(function (p) {
    document.getElementById(p + "-currency").addEventListener("change", function () { fxToggle(p); });
  });
  document.getElementById("fexp-amount").addEventListener("input", fxPreview);
  document.getElementById("fexp-rate").addEventListener("input", fxPreview);
  function paidToggle() {
    document.getElementById("fexp-paid-wrap").hidden = document.getElementById("fexp-status").value !== "pagado";
  }
  document.getElementById("fexp-status").addEventListener("change", function () {
    paidToggle();
    if (document.getElementById("fexp-status").value === "pagado" && !document.getElementById("fexp-paid").value) {
      document.getElementById("fexp-paid").value = localDateValue(new Date());
    }
  });

  function openExpense(e) {
    loadConcepts();
    finEditing = e || null;
    fexpForm.reset();
    hide(document.getElementById("fexp-error"));
    var editing = Boolean(e);
    document.getElementById("fexp-title").textContent = editing ? e.name : "Nuevo gasto";
    document.getElementById("fexp-sub").textContent = editing
      ? (e.recurringId ? "Generado por un gasto recurrente · " : "") + "Registrado por " + e.createdBy
      : "Se registra en el mes de su fecha.";
    categoryOptions(document.getElementById("fexp-category"), editing ? e.category : null);
    projectOptions(document.getElementById("fexp-project"), editing ? e.projectId : "");
    var today = localDateValue(new Date());
    var defaultDate = finMonth === today.slice(0, 7) ? today : finMonth + "-01";
    if (editing) {
      document.getElementById("fexp-name").value = e.name;
      document.getElementById("fexp-amount").value = centsToInput(e.amountCents);
      document.getElementById("fexp-currency").value = e.currency;
      document.getElementById("fexp-rate").value = e.fxRate || "";
      document.getElementById("fexp-rate-date").value = e.fxDate || "";
      document.getElementById("fexp-kind").value = e.kind;
      document.getElementById("fexp-vendor").value = e.vendor || "";
      document.getElementById("fexp-date").value = e.date;
      document.getElementById("fexp-status").value = e.status;
      document.getElementById("fexp-paid").value = e.paidAt || "";
      document.getElementById("fexp-due").value = e.dueDate || "";
      document.getElementById("fexp-receipt").value = e.receiptUrl || "";
      document.getElementById("fexp-desc").value = e.description || "";
      document.getElementById("fexp-notes").value = e.notes || "";
    } else {
      document.getElementById("fexp-date").value = defaultDate;
      document.getElementById("fexp-rate-date").value = today;
    }
    fxToggle("fexp");
    paidToggle();
    var locked = !canWrite() || (editing && e.archived);
    Array.prototype.forEach.call(fexpForm.elements, function (el) { el.disabled = locked && el.id !== "fexp-archive"; });
    var archiveBtn = document.getElementById("fexp-archive");
    archiveBtn.hidden = !editing || !canWrite();
    archiveBtn.disabled = false;
    archiveBtn.textContent = editing && e.archived ? "Restaurar" : "Archivar";
    document.getElementById("fexp-save").hidden = !canWrite() || (editing && e.archived);
    document.getElementById("fexp-save").textContent = editing ? "Guardar cambios" : "Guardar gasto";
    var hist = document.getElementById("fexp-history");
    hist.innerHTML = "";
    hist.hidden = !(editing && e.history && e.history.length);
    if (editing) {
      var labels = { created: "Creado", updated: "Actualizado", generated: "Generado automáticamente" };
      (e.history || []).forEach(function (h) {
        var li = document.createElement("li");
        li.className = "admin-crm-timeline__item";
        var b = document.createElement("div");
        b.textContent = (labels[h.action] || h.action) + (h.fields ? ": " + h.fields.map(finFieldLabel).join(", ") : "");
        var s = document.createElement("small");
        s.textContent = fmtDateTime(h.at) + " · " + h.by;
        li.appendChild(b); li.appendChild(s);
        hist.appendChild(li);
      });
    }
    show(fexpModal);
    if (!locked) document.getElementById("fexp-name").focus();
  }
  var FIN_FIELD_LABELS = {
    name: "nombre", description: "descripción", amountCents: "monto", currency: "moneda", fxRate: "tasa", fxDate: "fecha de la tasa",
    amountUsdCents: "valor en USD", category: "categoría", vendor: "proveedor", date: "fecha", dueDate: "vencimiento", status: "estado",
    paidAt: "fecha de pago", kind: "tipo", projectId: "proyecto", receiptUrl: "recibo", notes: "notas", archived: "archivado",
    endMonth: "último mes", dayOfMonth: "día", appliesFrom: "aplica desde", recurringId: "plantilla", month: "mes", finance: "permisos",
    categories: "categorías", name_: "nombre", frequency: "frecuencia", startMonth: "primer mes",
    oppId: "oportunidad", type: "tipo", method: "método", revenueCents: "meta de ingresos", profitCents: "meta de utilidad",
    commissionPct: "comisión %", processingPct: "procesamiento %", amounts: "montos",
  };
  function finFieldLabel(f) { return FIN_FIELD_LABELS[f] || f; }

  document.getElementById("fin-new-expense").addEventListener("click", function () { openExpense(null); });

  fexpForm.addEventListener("submit", function (ev) {
    ev.preventDefault();
    var err = document.getElementById("fexp-error");
    hide(err);
    var dop = document.getElementById("fexp-currency").value === "DOP";
    var status = document.getElementById("fexp-status").value;
    var body = {
      name: document.getElementById("fexp-name").value,
      amount: document.getElementById("fexp-amount").value.trim(),
      currency: document.getElementById("fexp-currency").value,
      category: document.getElementById("fexp-category").value,
      kind: document.getElementById("fexp-kind").value,
      vendor: document.getElementById("fexp-vendor").value,
      date: document.getElementById("fexp-date").value,
      status: status,
      dueDate: document.getElementById("fexp-due").value || null,
      projectId: document.getElementById("fexp-project").value || null,
      receiptUrl: document.getElementById("fexp-receipt").value.trim(),
      description: document.getElementById("fexp-desc").value,
      notes: document.getElementById("fexp-notes").value,
    };
    if (dop) { body.fxRate = document.getElementById("fexp-rate").value.trim(); body.fxDate = document.getElementById("fexp-rate-date").value; }
    if (status === "pagado") body.paidAt = document.getElementById("fexp-paid").value || localDateValue(new Date());
    if (finEditing) { body.id = finEditing.id; body.version = finEditing.version; }
    var btn = document.getElementById("fexp-save");
    btn.disabled = true;
    api("/api/admin/finance?r=expense", { method: finEditing ? "PATCH" : "POST", body: JSON.stringify(body) }).then(function (res) {
      btn.disabled = false;
      if (!res.ok) { err.textContent = finErr(res); show(err); return; }
      hide(fexpModal);
      toast(finEditing ? "Gasto actualizado." : "Gasto registrado.", "success");
      var m = res.data.expense.date.slice(0, 7);
      if (m !== finMonth) { finMonth = m; }
      loadFinMonth();
    });
  });

  document.getElementById("fexp-archive").addEventListener("click", function () {
    if (!finEditing) return;
    var archive = !finEditing.archived;
    if (archive && !window.confirm("¿Archivar «" + finEditing.name + "»? Deja de contar en los totales, pero no se borra.")) return;
    api("/api/admin/finance?r=expense", { method: "PATCH", body: JSON.stringify({ id: finEditing.id, version: finEditing.version, archived: archive }) }).then(function (res) {
      if (!res.ok) { var err = document.getElementById("fexp-error"); err.textContent = finErr(res); show(err); return; }
      hide(fexpModal);
      toast(archive ? "Gasto archivado." : "Gasto restaurado.", "success");
      loadFinMonth();
    });
  });

  Array.prototype.forEach.call(document.querySelectorAll("[data-close-modal]"), function (b) {
    b.addEventListener("click", function () { hide(b.closest(".admin-modal-backdrop")); });
  });

  /* Recurrentes */
  function loadFinTemplates() {
    var list = document.getElementById("fin-rec-list");
    list.innerHTML = '<p class="admin-empty">Cargando…</p>';
    api("/api/admin/finance?r=recurring").then(function (res) {
      list.innerHTML = "";
      if (!res.ok) { list.innerHTML = '<p class="admin-error-text">No se pudieron cargar los recurrentes.</p>'; return; }
      finTemplates = res.data.templates;
      var cur = res.data.currentMonth;
      finTemplates.forEach(function (t) {
        var v = currentVersion(t, cur);
        var row = document.createElement("button");
        row.type = "button";
        row.className = "fin-row" + (t.archived ? " is-archived" : "");
        var freq = document.createElement("span"); freq.className = "fin-row__date"; freq.textContent = FIN_FREQ[t.frequency];
        var main = document.createElement("span"); main.className = "fin-row__main";
        var name = document.createElement("b"); name.textContent = v.name;
        var sub = document.createElement("small");
        sub.textContent = [catName(v.category), v.vendor, v.kind === "variable" ? "Variable" : "Fijo", "desde " + monthLabel(t.startMonth).toLowerCase(), t.endMonth ? "hasta " + monthLabel(t.endMonth).toLowerCase() : "", "día " + v.dayOfMonth].filter(Boolean).join(" · ");
        main.appendChild(name); main.appendChild(sub);
        var pill = document.createElement("span");
        pill.className = "admin-pill fin-pill fin-pill--" + (t.archived ? "archivado" : "pagado");
        pill.textContent = t.archived ? "Detenido" : "Activo";
        var amount = document.createElement("span"); amount.className = "fin-row__amount"; amount.textContent = usd(v.amountUsdCents);
        if (v.currency === "DOP") { var o = document.createElement("small"); o.textContent = amountIn(v.amountCents, "DOP") + " · tasa " + v.fxRate; amount.appendChild(o); }
        var later = t.versions.filter(function (x) { return x.from > cur; })[0];
        if (later) { var n = document.createElement("small"); n.textContent = "Desde " + monthLabel(later.from) + ": " + usd(later.amountUsdCents); amount.appendChild(n); }
        row.appendChild(freq); row.appendChild(main); row.appendChild(pill); row.appendChild(amount);
        row.addEventListener("click", function () { openRecurring(t); });
        list.appendChild(row);
      });
      document.getElementById("fin-rec-empty").hidden = finTemplates.length > 0;
    });
  }
  function currentVersion(t, month) {
    var v = t.versions[0];
    t.versions.forEach(function (x) { if (x.from <= month) v = x; });
    return v;
  }

  var frecModal = document.getElementById("frec-modal-backdrop");
  var frecForm = document.getElementById("frec-form");
  function openRecurring(t) {
    loadConcepts();
    finRecEditing = t || null;
    frecForm.reset();
    hide(document.getElementById("frec-error"));
    var editing = Boolean(t);
    var cur = finMeta.currentMonth;
    var v = editing ? currentVersion(t, cur) : null;
    if (editing) {
      var later = t.versions.filter(function (x) { return x.from > cur; });
      if (later.length) v = later[later.length - 1];
    }
    document.getElementById("frec-title").textContent = editing ? v.name : "Nuevo gasto recurrente";
    document.getElementById("frec-sub").textContent = editing ? FIN_FREQ[t.frequency] + " desde " + monthLabel(t.startMonth).toLowerCase() : "";
    categoryOptions(document.getElementById("frec-category"), v ? v.category : null);
    projectOptions(document.getElementById("frec-project"), v ? v.projectId : "");
    document.getElementById("frec-frequency").disabled = editing;
    document.getElementById("frec-start").disabled = editing;
    document.getElementById("frec-from-wrap").hidden = !editing;
    if (editing) {
      document.getElementById("frec-name").value = v.name;
      document.getElementById("frec-amount").value = centsToInput(v.amountCents);
      document.getElementById("frec-currency").value = v.currency;
      document.getElementById("frec-rate").value = v.fxRate || "";
      document.getElementById("frec-rate-date").value = v.fxDate || "";
      document.getElementById("frec-kind").value = v.kind;
      document.getElementById("frec-vendor").value = v.vendor || "";
      document.getElementById("frec-frequency").value = t.frequency;
      document.getElementById("frec-start").value = t.startMonth;
      document.getElementById("frec-end").value = t.endMonth || "";
      document.getElementById("frec-day").value = v.dayOfMonth;
      document.getElementById("frec-notes").value = v.notes || "";
      document.getElementById("frec-from").value = cur;
      document.getElementById("frec-from").min = cur;
      document.getElementById("frec-note").textContent = "Los meses ya generados conservan su monto. Si este mes ya se generó, el cambio aplica desde el siguiente; ese gasto se edita aparte en Gastos.";
    } else {
      document.getElementById("frec-start").value = cur;
      document.getElementById("frec-rate-date").value = localDateValue(new Date());
      document.getElementById("frec-note").textContent = "Se genera un gasto pendiente cada período, al abrir ese mes. Los meses futuros se muestran como «por generar».";
    }
    fxToggle("frec");
    var locked = !canWrite() || (editing && t.archived);
    Array.prototype.forEach.call(frecForm.elements, function (el) {
      if (el.id === "frec-frequency" || el.id === "frec-start") return;
      el.disabled = locked && el.id !== "frec-archive";
    });
    var arch = document.getElementById("frec-archive");
    arch.hidden = !editing || !canWrite();
    arch.textContent = editing && t.archived ? "Reactivar" : "Detener";
    document.getElementById("frec-save").hidden = !canWrite() || (editing && t.archived);
    show(frecModal);
  }
  document.getElementById("fin-new-recurring").addEventListener("click", function () { openRecurring(null); });

  frecForm.addEventListener("submit", function (ev) {
    ev.preventDefault();
    var err = document.getElementById("frec-error");
    hide(err);
    var body = {
      name: document.getElementById("frec-name").value,
      amount: document.getElementById("frec-amount").value.trim(),
      currency: document.getElementById("frec-currency").value,
      category: document.getElementById("frec-category").value,
      kind: document.getElementById("frec-kind").value,
      vendor: document.getElementById("frec-vendor").value,
      dayOfMonth: Number(document.getElementById("frec-day").value || 1),
      projectId: document.getElementById("frec-project").value || null,
      notes: document.getElementById("frec-notes").value,
      endMonth: document.getElementById("frec-end").value || null,
    };
    if (body.currency === "DOP") { body.fxRate = document.getElementById("frec-rate").value.trim(); body.fxDate = document.getElementById("frec-rate-date").value; }
    if (finRecEditing) {
      body.id = finRecEditing.id; body.version = finRecEditing.version;
      body.from = document.getElementById("frec-from").value || finMeta.currentMonth;
    } else {
      body.frequency = document.getElementById("frec-frequency").value;
      body.startMonth = document.getElementById("frec-start").value;
    }
    var btn = document.getElementById("frec-save");
    btn.disabled = true;
    api("/api/admin/finance?r=recurring", { method: finRecEditing ? "PATCH" : "POST", body: JSON.stringify(body) }).then(function (res) {
      btn.disabled = false;
      if (!res.ok) { err.textContent = finErr(res); show(err); return; }
      hide(frecModal);
      var msg = "Gasto recurrente guardado.";
      if (finRecEditing && res.data.appliesFrom) msg = "Cambios guardados. Aplican desde " + monthLabel(res.data.appliesFrom).toLowerCase() + ".";
      else if (finRecEditing) msg = "Sin cambios en el monto ni los datos.";
      toast(msg, "success");
      loadFinTemplates();
    });
  });

  document.getElementById("frec-archive").addEventListener("click", function () {
    if (!finRecEditing) return;
    var stop = !finRecEditing.archived;
    if (stop && !window.confirm("¿Detener este gasto recurrente? No se generan más meses; los gastos ya generados se conservan.")) return;
    api("/api/admin/finance?r=recurring", { method: "PATCH", body: JSON.stringify({ id: finRecEditing.id, version: finRecEditing.version, archived: stop }) }).then(function (res) {
      if (!res.ok) { var err = document.getElementById("frec-error"); err.textContent = finErr(res); show(err); return; }
      hide(frecModal);
      toast(stop ? "Recurrente detenido." : "Recurrente reactivado.", "success");
      loadFinTemplates();
    });
  });

  /* Categorías (dueño) */
  var fcatModal = document.getElementById("fcat-modal-backdrop");
  function catRow(c) {
    var row = document.createElement("div");
    row.className = "fin-cat-row";
    if (c.id) row.setAttribute("data-id", c.id);
    var input = document.createElement("input");
    input.type = "text"; input.maxLength = 60; input.value = c.name || ""; input.setAttribute("aria-label", "Nombre de la categoría");
    var lab = document.createElement("label");
    lab.className = "fin-check";
    var cb = document.createElement("input"); cb.type = "checkbox"; cb.checked = !!c.archived;
    lab.appendChild(cb); lab.appendChild(document.createTextNode(" Archivada"));
    row.appendChild(input); row.appendChild(lab);
    return row;
  }
  document.getElementById("fin-categories-btn").addEventListener("click", function () {
    var list = document.getElementById("fcat-list");
    list.innerHTML = "";
    finMeta.categories.forEach(function (c) { list.appendChild(catRow(c)); });
    hide(document.getElementById("fcat-error"));
    show(fcatModal);
  });
  document.getElementById("fcat-add").addEventListener("click", function () {
    var r = catRow({ name: "" });
    document.getElementById("fcat-list").appendChild(r);
    r.querySelector("input").focus();
  });
  document.getElementById("fcat-save").addEventListener("click", function () {
    var cats = Array.prototype.map.call(document.querySelectorAll("#fcat-list .fin-cat-row"), function (r) {
      return { id: r.getAttribute("data-id") || undefined, name: r.querySelector("input[type=text]").value, archived: r.querySelector("input[type=checkbox]").checked };
    }).filter(function (c) { return c.id || c.name.trim(); });
    api("/api/admin/finance?r=categories", { method: "PATCH", body: JSON.stringify({ version: finMeta.settingsVersion, categories: cats }) }).then(function (res) {
      if (!res.ok) { var e = document.getElementById("fcat-error"); e.textContent = finErr(res); show(e); return; }
      finMeta.categories = res.data.categories;
      finMeta.settingsVersion = res.data.settingsVersion;
      fillCategorySelects();
      hide(fcatModal);
      toast("Categorías actualizadas.", "success");
      if (finData) renderFinMonth();
    });
  });

  /* Historial (dueño) */
  var FIN_AUDIT_LABELS = {
    expense_created: "Gasto creado", expense_updated: "Gasto actualizado", expense_archived: "Gasto archivado", expense_restored: "Gasto restaurado",
    recurring_created: "Recurrente creado", recurring_updated: "Recurrente actualizado", recurring_generated: "Gasto recurrente generado",
    categories_updated: "Categorías actualizadas", permissions_updated: "Permisos de Finanzas cambiados",
    payment_created: "Pago registrado", payment_updated: "Pago actualizado", payment_voided: "Pago anulado", payment_restored: "Pago restaurado",
    expenses_confirmed: "Gastos del mes confirmados como completos", expenses_reopened: "Confirmación de gastos retirada",
    contract_rate_set: "Tasa de contrato fijada", budget_updated: "Presupuesto actualizado", target_updated: "Metas actualizadas", rates_updated: "Porcentajes actualizados",
  };
  function auditValue(f, v) {
    if (v === null || v === undefined || v === "") return "—";
    if (f === "amountUsdCents" || f === "amountCents" || f === "revenueCents" || f === "profitCents") return (v / 100).toFixed(2);
    if (f === "amounts" && typeof v === "object") return Object.keys(v).map(function (k) { return catName(k) + " " + (v[k] / 100).toFixed(2); }).join(", ") || "vacío";
    if (f === "category") return catName(v);
    if (f === "finance" && typeof v === "object") return Object.keys(v).filter(function (k) { return v[k]; }).join(", ") || "sin acceso";
    if (Array.isArray(v)) return v.join(", ");
    if (typeof v === "boolean") return v ? "sí" : "no";
    return String(v);
  }
  function loadFinAudit() {
    var ol = document.getElementById("fin-audit");
    ol.innerHTML = "";
    api("/api/admin/finance?r=audit").then(function (res) {
      if (!res.ok) return;
      res.data.entries.forEach(function (a) {
        var li = document.createElement("li");
        li.className = "admin-crm-timeline__item";
        var b = document.createElement("div");
        var parts = a.changes ? Object.keys(a.changes).filter(function (f) { return f !== "recurringId"; }).map(function (f) {
          var c = a.changes[f];
          if (f === "categories") {
            var added = c[1].filter(function (n) { return c[0].indexOf(n) === -1; });
            var gone = c[0].filter(function (n) { return c[1].indexOf(n) === -1; });
            return [added.length ? "nuevas: " + added.join(", ") : "", gone.length ? "renombradas o retiradas: " + gone.join(", ") : ""].filter(Boolean).join(" · ") || "estado de archivo cambiado";
          }
          if (c[0] === null || c[0] === undefined) return finFieldLabel(f) + ": " + auditValue(f, c[1]);
          return finFieldLabel(f) + ": " + auditValue(f, c[0]) + " → " + auditValue(f, c[1]);
        }) : [];
        b.textContent = (FIN_AUDIT_LABELS[a.action] || a.action) + (parts.length ? " · " + parts.join(" · ") : "");
        var s = document.createElement("small");
        s.textContent = fmtDateTime(a.at) + " · " + a.by;
        li.appendChild(b); li.appendChild(s);
        ol.appendChild(li);
      });
      document.getElementById("fin-audit-empty").hidden = res.data.entries.length > 0;
    });
  }

  /* Finanzas · Resumen */
  function pctText(r) { return r === null || r === undefined ? "—" : (Math.round(r * 1000) / 10).toFixed(1).replace(".", ",") + "%"; }
  function signClass(c) { return c < 0 ? "is-neg" : c > 0 ? "is-pos" : ""; }
  function kpiCard(label, tag, value, note, cls) {
    var d = document.createElement("div");
    d.className = "fin-kpi" + (cls ? " " + cls : "");
    var l = document.createElement("span"); l.textContent = label;
    var v = document.createElement("b"); v.textContent = value;
    var n = document.createElement("small"); n.textContent = note || "\u00a0";
    if (tag) { var t = document.createElement("em"); t.className = "fin-tag fin-tag--" + tag[0]; t.textContent = tag[1]; n.insertBefore(document.createTextNode(" "), n.firstChild); n.insertBefore(t, n.firstChild); }
    d.appendChild(l); d.appendChild(v); d.appendChild(n);
    return d;
  }
  function progressBar(ratio) {
    var w = document.createElement("div"); w.className = "fin-progress";
    var i = document.createElement("i"); i.style.width = Math.max(0, Math.min(100, Math.round((ratio || 0) * 100))) + "%";
    w.appendChild(i);
    return w;
  }

  function loadFinSummary() {
    var box = document.getElementById("fin-sum-kpis");
    box.innerHTML = "";
    for (var i = 0; i < 8; i++) { var sk = kpiCard("Cargando", null, "—", ""); sk.querySelector("b").classList.add("is-loading"); box.appendChild(sk); }
    var month = finMonth;
    api("/api/admin/finance?r=summary&month=" + month).then(function (res) {
      if (month !== finMonth) return;
      box.innerHTML = "";
      if (!res.ok) { box.innerHTML = '<p class="admin-error-text">No se pudo cargar el resumen financiero.</p>'; return; }
      var d = res.data, c = d.current;
      box.appendChild(kpiCard("Ventas contratadas", ["contract", "Contratado"], usd(c.contractedUsdCents),
        c.contractedCount + (c.contractedCount === 1 ? " venta ganada" : " ventas ganadas") + (c.contractedWithoutValue ? " · " + c.contractedWithoutValue + " sin tasa o valor" : "")));
      box.appendChild(kpiCard("Cobrado", ["real", "Real"], usd(c.collectedUsdCents), (c.refundsUsdCents ? "Reembolsos restados: " + usd(c.refundsUsdCents) : "Pagos registrados en el mes") + (d.undatedCollectedUsdCents ? " · + " + usd(d.undatedCollectedUsdCents) + " con fecha por confirmar" : "")));
      box.appendChild(kpiCard("Por cobrar", ["date", "A la fecha"], usd(d.receivableUsdCents), d.receivableDeals + (d.receivableDeals === 1 ? " venta con saldo" : " ventas con saldo") + (d.dealsWithoutRate ? " · " + d.dealsWithoutRate + " en DOP sin tasa" : "")));
      box.appendChild(kpiCard("Gastos operativos", null, usd(c.expensesUsdCents), "Pagados " + usd(c.expensesPaidUsdCents)));
      // Without all the expenses, profit and margin would look better than they are.
      var known = d.expensesConfirmed;
      box.appendChild(known ? kpiCard("Utilidad operativa", ["proj", "Proyectado"], usd(c.projectedProfitUsdCents), "Contratado − gastos", signClass(c.projectedProfitUsdCents)) : kpiCard("Utilidad operativa", null, "Pendiente", "Falta confirmar los gastos del mes"));
      box.appendChild(kpiCard("Flujo de caja", ["real", "Real"], usd(c.cashFlowUsdCents), "Cobrado − gastos pagados" + (known ? "" : " registrados"), signClass(c.cashFlowUsdCents)));
      box.appendChild(!known ? kpiCard("Margen operativo", null, "Pendiente", "Falta confirmar los gastos del mes") : kpiCard("Margen operativo", ["proj", "Proyectado"], c.marginRatio === null ? "Sin ventas" : pctText(c.marginRatio), "Utilidad ÷ ventas contratadas", c.marginRatio === null ? "" : signClass(c.marginRatio)));
      var goal = kpiCard("Meta del mes", null, d.target && d.target.revenue.target ? pctText(d.target.revenue.ratio) : "Sin meta",
        d.target && d.target.revenue.target ? usd(d.target.revenue.actual) + " de " + usd(d.target.revenue.target) + " cobrados" : (finMeta.permissions.planificar ? "Defínela en Proyecciones" : "Aún no está definida"));
      if (d.target && d.target.revenue.target) goal.appendChild(progressBar(d.target.revenue.ratio));
      box.appendChild(goal);
      renderFinChart(d.history);
    });
  }

  var finChartHistory = null, finChartTimer = null;
  window.addEventListener("resize", function () {
    if (!finChartHistory || finTab !== "resumen") return;
    clearTimeout(finChartTimer);
    finChartTimer = setTimeout(function () { renderFinChart(finChartHistory); }, 150);
  });
  function renderFinChart(history) {
    finChartHistory = history;
    var wrap = document.getElementById("fin-chart");
    var W = Math.max(280, Math.round(wrap.clientWidth || wrap.parentNode.clientWidth || 720)), H = 240, padL = 52, padR = 8, padT = 12, padB = 30;
    var max = 0;
    history.forEach(function (m) { max = Math.max(max, m.contractedUsdCents, m.collectedUsdCents, m.expensesUsdCents); });
    var step = niceStep(max / 4);
    var top = Math.max(step * 4, step);
    var plotH = H - padT - padB, plotW = W - padL - padR;
    var groupW = plotW / history.length;
    var barW = Math.min(18, (groupW - 16) / 3);
    var series = [["contractedUsdCents", "is-contracted", "Contratado"], ["collectedUsdCents", "is-collected", "Cobrado"], ["expensesUsdCents", "is-expenses", "Gastos"]];
    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" class="fin-chart__svg">';
    for (var g = 0; g <= 4; g++) {
      var y = padT + plotH - (plotH * g) / 4;
      svg += '<line class="fin-chart__grid" x1="' + padL + '" x2="' + (W - padR) + '" y1="' + y + '" y2="' + y + '"/>';
      svg += '<text class="fin-chart__axis" x="' + (padL - 8) + '" y="' + (y + 4) + '" text-anchor="end">' + shortUsd((top * g) / 4) + "</text>";
    }
    history.forEach(function (m, i) {
      var gx = padL + groupW * i + (groupW - (barW * 3 + 4)) / 2;
      series.forEach(function (s, k) {
        var v = Math.max(0, m[s[0]]);
        var h = top ? (v / top) * plotH : 0;
        var x = gx + k * (barW + 2);
        var y0 = padT + plotH - h;
        if (h > 0) svg += '<path class="fin-chart__bar ' + s[1] + '" d="' + roundedTop(x, y0, barW, h, Math.min(4, h)) + '"/>';
      });
      svg += '<rect class="fin-chart__hit" data-i="' + i + '" x="' + (padL + groupW * i) + '" y="' + padT + '" width="' + groupW + '" height="' + plotH + '"/>';
      var p = m.month.split("-");
      svg += '<text class="fin-chart__axis" x="' + (padL + groupW * i + groupW / 2) + '" y="' + (H - 10) + '" text-anchor="middle">' + MONTHS_ES[Number(p[1]) - 1].slice(0, 3) + "</text>";
    });
    svg += '<line class="fin-chart__base" x1="' + padL + '" x2="' + (W - padR) + '" y1="' + (padT + plotH) + '" y2="' + (padT + plotH) + '"/></svg>';
    wrap.innerHTML = svg + '<div class="fin-chart__tip" hidden></div>';
    var tip = wrap.querySelector(".fin-chart__tip");
    Array.prototype.forEach.call(wrap.querySelectorAll(".fin-chart__hit"), function (r) {
      r.addEventListener("mouseenter", function () {
        var m = history[Number(r.getAttribute("data-i"))];
        tip.innerHTML = "";
        var t = document.createElement("b"); t.textContent = monthLabel(m.month); tip.appendChild(t);
        series.forEach(function (s) {
          var row = document.createElement("div");
          var dot = document.createElement("i"); dot.className = s[1];
          row.appendChild(dot); row.appendChild(document.createTextNode(s[2] + ": " + usd(m[s[0]])));
          tip.appendChild(row);
        });
        var rect = r.getBoundingClientRect(), box = wrap.getBoundingClientRect();
        tip.hidden = false;
        var left = rect.left - box.left + rect.width / 2 - tip.offsetWidth / 2;
        tip.style.left = Math.max(0, Math.min(box.width - tip.offsetWidth, left)) + "px";
        r.classList.add("is-hover");
      });
      r.addEventListener("mouseleave", function () { tip.hidden = true; r.classList.remove("is-hover"); });
    });
    var tbody = document.getElementById("fin-chart-tbody");
    tbody.innerHTML = "";
    history.slice().reverse().forEach(function (m) {
      var tr = document.createElement("tr");
      [monthLabel(m.month), usd(m.contractedUsdCents), usd(m.collectedUsdCents), usd(m.expensesUsdCents), usd(m.cashFlowUsdCents)].forEach(function (v) {
        var td = document.createElement("td"); td.textContent = v; tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
  }
  function niceStep(v) {
    if (!(v > 0)) return 10000;
    var p = Math.pow(10, Math.floor(Math.log10(v)));
    var n = v / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
  }
  function shortUsd(c) {
    var v = c / 100;
    if (v >= 1000) return "$" + (Math.round(v / 100) / 10).toString().replace(".0", "") + "k";
    return "$" + Math.round(v);
  }
  function roundedTop(x, y, w, h, r) {
    return "M" + x + "," + (y + h) + "V" + (y + r) + "Q" + x + "," + y + " " + (x + r) + "," + y + "H" + (x + w - r) + "Q" + (x + w) + "," + y + " " + (x + w) + "," + (y + r) + "V" + (y + h) + "Z";
  }
  document.getElementById("fin-chart-toggle").addEventListener("click", function () {
    var t = document.getElementById("fin-chart-table");
    var on = t.hidden;
    t.hidden = !on;
    document.getElementById("fin-chart").hidden = on;
    this.textContent = on ? "Ver gráfico" : "Ver tabla";
    this.setAttribute("aria-pressed", on ? "true" : "false");
  });

  /* Finanzas · Ingresos */
  var PAY_TYPES = { anticipo: "Anticipo", parcial: "Pago parcial", final: "Pago final", reembolso: "Reembolso", otro: "Otro" };
  var PAY_METHODS = { transferencia: "Transferencia", efectivo: "Efectivo", tarjeta: "Tarjeta", stripe: "Stripe", otro: "Otro", por_confirmar: "Método por confirmar" };
  var PAY_STATUS = { sin_registrar: "Sin registrar", pendiente: "Pendiente", parcial: "Parcial", pagado: "Pagado" };
  var finDeals = [];
  var finPayEditing = null;
  var finContractDeal = null;
  Object.assign(FIN_ERRORS, {
    invalid_opportunity: "Elige la oportunidad del pago.",
    opportunity_lost: "Esa oportunidad está perdida.",
    invalid_payment_type: "Elige el tipo de pago.",
    invalid_method: "Elige el método de pago.",
    duplicate_reference: "Ya hay un pago con esa referencia y método. No se registró de nuevo.",
    not_dop: "Esa venta no está en DOP.",
    invalid_percent: "Usa un porcentaje entre 0 y 100.",
    invalid_month: "Mes no válido.",
  });

  function loadFinIncome() {
    var month = finMonth;
    var pl = document.getElementById("fin-pay-list"), dl = document.getElementById("fin-deal-list");
    pl.innerHTML = '<p class="admin-empty">Cargando…</p>';
    ["fin-inc-collected", "fin-inc-refunds", "fin-inc-receivable"].forEach(function (id) { document.getElementById(id).classList.add("is-loading"); });
    loadFinUndated();
    loadFinStripe();
    if (finMeta && finMeta.permissions.ingresos && finMeta.permissions.planificar) loadFinRegister();
    Promise.all([
      api("/api/admin/finance?r=payments&month=" + month),
      api("/api/admin/finance?r=receivables"),
    ]).then(function (out) {
      if (month !== finMonth) return;
      ["fin-inc-collected", "fin-inc-refunds", "fin-inc-receivable"].forEach(function (id) { document.getElementById(id).classList.remove("is-loading"); });
      var pr = out[0], rr = out[1];
      pl.innerHTML = "";
      if (!pr.ok || !rr.ok) { pl.innerHTML = '<p class="admin-error-text">No se pudieron cargar los ingresos.</p>'; return; }
      var pays = pr.data.payments;
      var live = pays.filter(function (p) { return !p.archived; });
      var collected = live.reduce(function (s, p) { return s + (p.type === "reembolso" ? -p.amountUsdCents : p.amountUsdCents); }, 0);
      var refunds = live.filter(function (p) { return p.type === "reembolso"; }).reduce(function (s, p) { return s + p.amountUsdCents; }, 0);
      document.getElementById("fin-inc-collected").textContent = usd(collected);
      document.getElementById("fin-inc-collected-note").textContent = live.length + (live.length === 1 ? " pago" : " pagos") + " en el mes";
      document.getElementById("fin-inc-refunds").textContent = usd(refunds);
      pays.forEach(function (p) { pl.appendChild(payRow(p)); });
      document.getElementById("fin-pay-empty").hidden = pays.length > 0;
      var deals = rr.data.deals;
      var bal = deals.reduce(function (s, d) { return s + (d.balanceUsdCents || 0); }, 0);
      document.getElementById("fin-inc-receivable").textContent = usd(bal);
      var noRate = deals.filter(function (d) { return d.contractUsdCents === null && d.value !== null; }).length;
      document.getElementById("fin-inc-receivable-note").textContent = deals.filter(function (d) { return d.balanceUsdCents > 0; }).length + " ventas con saldo" + (noRate ? " · " + noRate + " en DOP sin tasa" : "");
      dl.innerHTML = "";
      deals.forEach(function (d) { dl.appendChild(dealRow(d)); });
      document.getElementById("fin-deal-empty").hidden = deals.length > 0;
    });
  }

  function loadFinUndated() {
    api("/api/admin/finance?r=undated").then(function (res) {
      var wrap = document.getElementById("fin-undated");
      var list = res.ok ? res.data.payments : [];
      wrap.hidden = !list.length;
      var box = document.getElementById("fin-undated-list");
      box.innerHTML = "";
      list.forEach(function (p) { box.appendChild(payRow(p)); });
    });
  }

  /* Stripe: read-only import (see api/_lib/finance-stripe.js). Shown only
     once a key is set; the Integraciones card explains how otherwise. */
  Object.assign(FIN_ERRORS, {
    stripe_not_configured: "Stripe aún no está conectado.",
    live_key_outside_production: "La clave real de Stripe solo funciona en Producción.",
    stripe_unauthorized: "Stripe rechazó la clave. Revísala en Vercel.",
    stripe_permission_missing: "A la clave le falta el permiso de lectura de Balance o Charges.",
    stripe_unreachable: "No se pudo contactar con Stripe. Intenta de nuevo.",
    stripe_error: "Stripe devolvió un error. Intenta de nuevo.",
    sync_in_progress: "Ya hay una sincronización en curso.",
    too_many_transactions: "Hay demasiados movimientos desde esa fecha. Elige una fecha más reciente.",
    already_settled: "Ese movimiento ya está registrado.",
    currency: "Solo se importan cobros en USD.",
  });
  var STRIPE_REASONS = {
    no_match: "No se encontró el cliente (sin metadatos ni email conocido).",
    several_deals: "El cliente tiene varias ventas con saldo: elige cuál.",
    no_open_deal: "El cliente no tiene ventas ganadas con saldo.",
    original_not_assigned: "Reembolso de un cobro aún sin asignar.",
    possible_duplicate: "Ya hay un pago manual igual en esa venta. ¿Es el mismo?",
    exceeds_balance: "El importe supera el saldo de la venta.",
    duplicate_reference: "Ese cobro ya está registrado a mano con la misma referencia.",
    currency: "Cobro en otra moneda: regístralo a mano.",
  };
  function loadFinStripe() {
    var box = document.getElementById("fin-stripe");
    api("/api/admin/finance?r=stripe").then(function (res) {
      if (!res.ok || !res.data.status.configured) { box.hidden = true; return; }
      var d = res.data, st = d.status, state = d.state;
      var canWrite = finMeta && finMeta.permissions.ingresos;
      box.hidden = false;
      var h = '<div class="fin-stripe__head"><div><b>Stripe' + (st.mode === "test" ? ' <em class="fin-tag">Modo prueba</em>' : "") + "</b><small>" +
        (st.blocked ? "La clave real solo funciona en Producción." :
          state.lastSyncAt ? "Última sincronización: " + escapeHtml(fmtDateTime(state.lastSyncAt)) : "Aún no se ha sincronizado.") +
        (state.lastError ? ' · <span class="fin-warn-inline">' + escapeHtml(FIN_ERRORS[state.lastError] || state.lastError) + "</span>" : "") +
        "</small></div>";
      if (canWrite && !st.blocked) {
        h += '<div class="fin-stripe__actions">' +
          (state.cursor ? "" : '<label class="fin-stripe__from">Importar desde <input type="date" id="fin-stripe-from" value="' + finMonth + '-01"></label>') +
          '<button type="button" class="admin-btn" id="fin-stripe-sync">Sincronizar</button></div>';
      }
      h += "</div>";
      if (d.pending.length) {
        h += '<p class="admin-hint" style="margin:0.6rem 0 0.4rem;">' + d.pending.length + (d.pending.length === 1 ? " movimiento" : " movimientos") +
          " de Stripe por asignar. No cuentan como cobrado hasta que se asignen a una venta.</p>";
      }
      box.innerHTML = h;
      var list = document.createElement("div");
      list.className = "fin-list";
      d.pending.forEach(function (it) { list.appendChild(stripeRow(it, canWrite)); });
      box.appendChild(list);
      if ((d.recorded || []).length) {
        var hist = document.createElement("details");
        hist.className = "fin-stripe__ignored fin-stripe__history";
        hist.open = true;
        hist.innerHTML = "<summary>Historial de pagos de Stripe (" + d.recorded.length + ")</summary>";
        var hl = document.createElement("div"); hl.className = "fin-list";
        d.recorded.forEach(function (it) {
          var row = stripeRow(it, false);
          var pill = row.querySelector(".fin-pill");
          pill.className = "admin-pill fin-pill fin-pill--pagado";
          pill.textContent = "Asignado";
          if (it.dealLabel) row.querySelector(".fin-row__main small").textContent =
            ["Asignado a " + it.dealLabel, it.payerEmail, it.feeCents ? "comisión " + usd(it.feeCents) : ""].filter(Boolean).join(" · ");
          hl.appendChild(row);
        });
        hist.appendChild(hl);
        box.appendChild(hist);
      }
      if ((d.ignored || []).length) {
        var ig = document.createElement("details");
        ig.className = "fin-stripe__ignored";
        ig.innerHTML = "<summary>Marcados como “No es de un cliente” (" + d.ignored.length + ")</summary>";
        var il = document.createElement("div"); il.className = "fin-list";
        d.ignored.forEach(function (it) {
          var row = stripeRow(it, false);
          row.querySelector(".fin-pill").textContent = "No es de un cliente";
          if (canWrite) {
            var acts = document.createElement("span"); acts.className = "fin-row__actions";
            var rb = document.createElement("button"); rb.type = "button"; rb.className = "admin-btn admin-btn--ghost fin-small-btn"; rb.textContent = "Restaurar";
            rb.addEventListener("click", function () {
              rb.disabled = true;
              api("/api/admin/finance?r=stripe", { method: "POST", body: JSON.stringify({ action: "ignore", txnId: it.txnId, ignored: false }) }).then(function (r) {
                rb.disabled = false;
                if (!r.ok) { toast(finErr(r), "error"); return; }
                toast(r.data.item.status === "registrado" ? "Pago restaurado y registrado en su venta." : "Pago restaurado: queda por asignar.");
                loadFinIncome();
              });
            });
            acts.appendChild(rb); row.appendChild(acts);
          }
          il.appendChild(row);
        });
        ig.appendChild(il);
        box.appendChild(ig);
      }
      var btn = document.getElementById("fin-stripe-sync");
      if (btn) btn.addEventListener("click", function () {
        btn.disabled = true;
        btn.textContent = "Sincronizando…";
        var from = document.getElementById("fin-stripe-from");
        api("/api/admin/finance?r=stripe", { method: "POST", body: JSON.stringify({ action: "sync", from: from ? from.value : undefined }) }).then(function (r) {
          if (!r.ok) { toast(finErr(r), "error"); loadFinStripe(); return; }
          var c = r.data.counts;
          toast(c.imported ? c.imported + " nuevos · " + c.recorded + " registrados · " + c.pending + " por asignar" : "Sin movimientos nuevos.");
          loadFinIncome();
        });
      });
    });
  }
  function stripeRow(it, canWrite) {
    var row = document.createElement("div");
    row.className = "fin-row fin-row--static";
    var date = document.createElement("span"); date.className = "fin-row__date"; date.textContent = fmtDay(it.date);
    var main = document.createElement("span"); main.className = "fin-row__main";
    var b = document.createElement("b"); b.textContent = (it.kind === "refund" ? "Reembolso · " : "") + (it.payerName || it.payerEmail || it.description || it.chargeId || "Cobro de Stripe");
    var sm = document.createElement("small"); sm.textContent = [it.payerEmail, STRIPE_REASONS[it.reason] || "", it.feeCents ? "comisión " + usd(it.feeCents) : ""].filter(Boolean).join(" · ");
    main.appendChild(b); main.appendChild(sm);
    var amt = document.createElement("span"); amt.className = "fin-row__amount" + (it.kind === "refund" ? " is-neg" : "");
    amt.textContent = (it.kind === "refund" ? "−" : "") + usd(it.amountCents);
    var pill = document.createElement("span"); pill.className = "admin-pill fin-pill fin-pill--pendiente"; pill.textContent = "Por asignar";
    row.appendChild(date); row.appendChild(main); row.appendChild(pill); row.appendChild(amt);
    if (canWrite && it.currency === "usd") {
      var actions = document.createElement("span"); actions.className = "fin-row__actions";
      var sel = document.createElement("select");
      sel.setAttribute("aria-label", "Venta");
      sel.innerHTML = '<option value="">Elegir venta…</option>';
      api("/api/admin/finance?r=deals").then(function (r) {
        (r.ok ? r.data.deals : []).filter(function (x) { return x.stage === "ganado"; }).forEach(function (x) {
          var o = document.createElement("option"); o.value = x.oppId; o.textContent = x.client || x.title;
          if (x.oppId === it.suggestedOppId) o.selected = true;
          sel.appendChild(o);
        });
      });
      var ok = document.createElement("button"); ok.type = "button"; ok.className = "admin-btn fin-small-btn"; ok.textContent = "Asignar";
      ok.addEventListener("click", function () {
        if (!sel.value) { toast("Elige la venta.", "error"); return; }
        ok.disabled = true;
        api("/api/admin/finance?r=stripe", { method: "POST", body: JSON.stringify({ action: "assign", txnId: it.txnId, oppId: sel.value }) }).then(function (r) {
          ok.disabled = false;
          if (!r.ok) { toast(STRIPE_REASONS[r.data && r.data.error] || finErr(r), "error"); return; }
          toast("Pago de Stripe registrado.");
          loadFinIncome();
        });
      });
      var ig = document.createElement("button"); ig.type = "button"; ig.className = "admin-btn admin-btn--ghost fin-small-btn"; ig.textContent = "No es de un cliente";
      ig.addEventListener("click", function () {
        ig.disabled = true;
        api("/api/admin/finance?r=stripe", { method: "POST", body: JSON.stringify({ action: "ignore", txnId: it.txnId }) }).then(function (r) {
          ig.disabled = false;
          if (!r.ok) { toast(finErr(r), "error"); return; }
          loadFinIncome();
        });
      });
      actions.appendChild(sel); actions.appendChild(ok); actions.appendChild(ig);
      row.appendChild(actions);
    }
    return row;
  }

  /* Owner: registration of existing clients (dry run first). */
  var REG_STEPS = { contact: "Contacto", opportunity: "Oportunidad ganada", terms: "Condiciones comerciales", project_link: "Vínculo con el proyecto existente", down_payment: "Anticipo" };
  var REG_ACTIONS = { reuse: "Se reutiliza", in_place: "Ya está registrado", create: "Se crea", set: "Se registra", link: "Se vincula", move_to_won: "Se mueve a Ganado" };
  var REG_BLOCK = {
    project_not_found: "No existe el proyecto del portal con ese ID. No se crea nada.",
    ambiguous_contact: "Hay más de un contacto con ese nombre. Revisa duplicados en Contactos antes de registrar.",
    client_number_taken: "Ese número de cliente ya está en uso.",
    opportunity_linked_to_other_project: "La oportunidad ya está vinculada a otro proyecto.",
    opportunity_not_usd: "La oportunidad existente no está en USD.",
  };
  function loadFinRegister() {
    var box = document.getElementById("fin-register");
    api("/api/admin/finance?r=register").then(function (res) {
      if (!res.ok) { box.hidden = true; return; }
      var pending = res.data.plans.filter(function (p) { return !p.done; });
      box.hidden = !pending.length;
      box.innerHTML = "";
      pending.forEach(function (p) {
        var card = document.createElement("div");
        card.className = "fin-register__card";
        var t = (p.steps || []).find(function (s) { return s.step === "terms"; });
        var h = '<div class="fin-register__head"><div><b>Registro pendiente · ' + escapeHtml(p.businessName) + "</b>" +
          '<small>Vincula la venta y los pagos al cliente y proyecto existentes (' + escapeHtml(p.clientId) + "). No toca el portal, las cuentas ni el proyecto.</small></div></div>";
        if (p.blocking) h += '<p class="fin-warn">' + escapeHtml(REG_BLOCK[p.blocking] || p.blocking) + "</p>";
        h += '<ul class="fin-register__steps">' + (p.steps || []).map(function (s) {
          var extra = "";
          if (s.step === "terms") extra = " · " + usd(s.priceCents) + " − " + usd(s.discountCents) + " (" + pct2(s.discountPct) + ") = " + usd(s.finalCents) + " · anticipo " + usd(s.downPaymentCents) + " · cliente #" + s.clientNumber;
          if (s.step === "down_payment") extra = " · " + usd(s.amountCents) + " con fecha y método por confirmar";
          if (s.step === "opportunity" && s.label) extra = " · " + s.label;
          if (s.step === "contact" && s.label) extra = " · " + s.label;
          return "<li><b>" + escapeHtml(REG_STEPS[s.step] || s.step) + "</b> " + escapeHtml((REG_ACTIONS[s.action] || s.action) + extra) + "</li>";
        }).join("") + "</ul>";
        if (!p.blocking) h += '<div class="admin-btn-row"><button type="button" class="admin-btn" data-reg="' + escapeHtml(p.key) + '">Registrar ' + escapeHtml(p.businessName) + "</button></div>";
        card.innerHTML = h;
        var btn = card.querySelector("[data-reg]");
        if (btn) btn.addEventListener("click", function () {
          if (!window.confirm("¿Registrar " + p.businessName + " con estos datos? Se puede ejecutar una sola vez; si ya existe, no se duplica.")) return;
          btn.disabled = true;
          api("/api/admin/finance?r=register", { method: "POST", body: JSON.stringify({ client: p.key, confirm: "REGISTRAR" }) }).then(function (r2) {
            btn.disabled = false;
            if (!r2.ok) { toast(REG_BLOCK[r2.data && r2.data.error] || "No se pudo registrar.", "error"); return; }
            toast(r2.data.alreadyRegistered ? "Ya estaba registrado. No se duplicó nada." : p.businessName + " registrado.", "success");
            loadFinTab();
          });
        });
        box.appendChild(card);
      });
    });
  }

  function payRow(p) {
    var row = document.createElement("button");
    row.type = "button";
    row.className = "fin-row" + (p.archived ? " is-archived" : "");
    var date = document.createElement("span"); date.className = "fin-row__date"; date.textContent = p.date ? fmtDay(p.date) : "Sin fecha";
    var main = document.createElement("span"); main.className = "fin-row__main";
    var b = document.createElement("b"); b.textContent = (p.client || "Cliente") + (p.oppTitle && p.oppTitle !== p.client ? " · " + p.oppTitle : "");
    var sm = document.createElement("small"); sm.textContent = [PAY_TYPES[p.type], PAY_METHODS[p.method], p.reference ? "Ref. " + p.reference : ""].filter(Boolean).join(" · ");
    main.appendChild(b); main.appendChild(sm);
    var pill = document.createElement("span");
    pill.className = "admin-pill fin-pill fin-pill--" + (p.archived ? "archivado" : p.type === "reembolso" ? "pendiente" : "pagado");
    pill.textContent = p.archived ? "Anulado" : p.type === "reembolso" ? "Reembolso" : "Cobrado";
    var amt = document.createElement("span"); amt.className = "fin-row__amount" + (p.type === "reembolso" ? " is-neg" : "");
    amt.textContent = (p.type === "reembolso" ? "−" : "") + usd(p.amountUsdCents);
    if (p.currency === "DOP") { var o = document.createElement("small"); o.textContent = amountIn(p.amountCents, "DOP") + " · tasa " + p.fxRate; amt.appendChild(o); }
    row.appendChild(date); row.appendChild(main); row.appendChild(pill); row.appendChild(amt);
    row.addEventListener("click", function () { openPayment(p); });
    return row;
  }

  function dealRow(d) {
    var row = document.createElement("div");
    row.className = "fin-row fin-row--static";
    var date = document.createElement("span"); date.className = "fin-row__date"; date.textContent = d.closedAt ? fmtDay(d.closedAt.slice(0, 10)) : "";
    var main = document.createElement("span"); main.className = "fin-row__main";
    var b = document.createElement("b"); b.textContent = d.client || d.title || "Venta";
    var sm = document.createElement("small");
    var contract = d.contractUsdCents === null ? (d.value === null ? "Sin valor" : amountIn(Math.round(d.value * 100), d.currency) + " · falta la tasa") : "Contratado " + usd(d.contractUsdCents) + (d.currency === "DOP" ? " (" + amountIn(Math.round(d.value * 100), "DOP") + ")" : "");
    sm.textContent = contract + " · cobrado " + usd(d.collectedUsdCents) + (d.overpaidUsdCents ? " · sobrepago " + usd(d.overpaidUsdCents) : "");
    main.appendChild(b); main.appendChild(sm);
    var pill = document.createElement("span");
    pill.className = "admin-pill fin-pill fin-pill--" + (d.paymentStatus === "pagado" ? "pagado" : d.paymentStatus === "parcial" ? "planificado" : "pendiente");
    pill.textContent = PAY_STATUS[d.paymentStatus] || d.paymentStatus;
    var amt = document.createElement("span"); amt.className = "fin-row__amount";
    amt.textContent = d.balanceUsdCents === null ? "—" : usd(d.balanceUsdCents);
    var lab = document.createElement("small"); lab.textContent = "saldo"; amt.appendChild(lab);
    row.appendChild(date); row.appendChild(main); row.appendChild(pill); row.appendChild(amt);
    if (finMeta.permissions.ingresos) {
      var actions = document.createElement("span"); actions.className = "fin-row__actions";
      if (d.currency === "DOP") {
        var rb = document.createElement("button"); rb.type = "button"; rb.className = "admin-btn admin-btn--ghost fin-small-btn";
        rb.textContent = d.contractRate ? "Tasa " + d.contractRate.fxRate : "Fijar tasa";
        rb.addEventListener("click", function () { openContract(d); });
        actions.appendChild(rb);
      }
      var pb = document.createElement("button"); pb.type = "button"; pb.className = "admin-btn admin-btn--ghost fin-small-btn"; pb.textContent = "+ Pago";
      pb.addEventListener("click", function () { openPayment(null, d.oppId); });
      actions.appendChild(pb);
      row.appendChild(actions);
    }
    return row;
  }

  var fpayModal = document.getElementById("fpay-modal-backdrop");
  var fpayForm = document.getElementById("fpay-form");
  document.getElementById("fpay-currency").addEventListener("change", function () { fxToggle("fpay"); });
  var finPayAfter = null;
  function openPayment(p, oppId, after, profile) {
    finPayEditing = p || null;
    finPayAfter = after || null;
    fpayForm.reset();
    hide(document.getElementById("fpay-error"));
    var editing = Boolean(p);
    document.getElementById("fpay-title").textContent = editing ? "Pago · " + (p.client || "") : "Registrar pago";
    document.getElementById("fpay-deal-wrap").hidden = editing;
    document.getElementById("fpay-ref-wrap").hidden = editing;
    var today = localDateValue(new Date());
    document.getElementById("fpay-date").value = editing ? (p.date || "") : (!finMonth || finMonth === today.slice(0, 7) ? today : finMonth + "-01");
    document.getElementById("fpay-date-unknown").checked = editing && !p.date;
    document.getElementById("fpay-date").disabled = editing && !p.date;
    var balEl = document.getElementById("fpay-balance");
    balEl.hidden = !(profile && profile.contractKnown && !editing);
    if (profile && profile.contractKnown && !editing) {
      balEl.textContent = "Saldo pendiente: " + usd(profile.balanceUsdCents) + " de " + usd(profile.contractUsdCents) + ". Registrar un pago no cambia el valor contratado.";
      document.getElementById("fpay-type").value = profile.collectedUsdCents ? (profile.balanceUsdCents ? "parcial" : "otro") : "anticipo";
    }
    document.getElementById("fpay-rate-date").value = today;
    if (editing) {
      document.getElementById("fpay-type").value = p.type;
      document.getElementById("fpay-amount").value = centsToInput(p.amountCents);
      document.getElementById("fpay-currency").value = p.currency;
      document.getElementById("fpay-rate").value = p.fxRate || "";
      document.getElementById("fpay-rate-date").value = p.fxDate || today;
      document.getElementById("fpay-method").value = p.method;
      document.getElementById("fpay-notes").value = p.notes || "";
      document.getElementById("fpay-sub").textContent = (p.reference ? "Ref. " + p.reference + " · " : "") + "Registrado por " + p.createdBy;
    } else {
      document.getElementById("fpay-sub").textContent = "El pago queda ligado a la oportunidad y actualiza su estado de pago.";
      var sel = document.getElementById("fpay-deal");
      sel.innerHTML = '<option value="">Cargando…</option>';
      api("/api/admin/finance?r=deals").then(function (res) {
        finDeals = res.ok ? res.data.deals : [];
        sel.innerHTML = '<option value="">Elige la venta…</option>';
        finDeals.forEach(function (d) {
          var o = document.createElement("option");
          o.value = d.oppId;
          o.textContent = (d.client || d.title) + (d.title && d.title !== d.client ? " · " + d.title : "") + (d.stage === "ganado" ? " (ganada)" : " (en curso)") + (d.value !== null ? " · " + amountIn(Math.round(d.value * 100), d.currency) : "");
          sel.appendChild(o);
        });
        if (oppId) sel.value = oppId;
      });
    }
    fxToggle("fpay");
    var locked = !finMeta.permissions.ingresos || (editing && p.archived);
    Array.prototype.forEach.call(fpayForm.elements, function (el) { el.disabled = locked && el.id !== "fpay-void"; });
    var v = document.getElementById("fpay-void");
    v.hidden = !editing || !finMeta.permissions.ingresos;
    v.textContent = editing && p.archived ? "Restaurar" : "Anular";
    document.getElementById("fpay-save").hidden = !finMeta.permissions.ingresos || (editing && p.archived);
    var hist = document.getElementById("fpay-history");
    hist.innerHTML = "";
    hist.hidden = !(editing && p.history && p.history.length);
    if (editing) (p.history || []).forEach(function (h) {
      var li = document.createElement("li"); li.className = "admin-crm-timeline__item";
      var b = document.createElement("div"); b.textContent = (h.action === "created" ? "Registrado" : "Actualizado") + (h.fields ? ": " + h.fields.map(finFieldLabel).join(", ") : "");
      var sm = document.createElement("small"); sm.textContent = fmtDateTime(h.at) + " · " + h.by;
      li.appendChild(b); li.appendChild(sm); hist.appendChild(li);
    });
    show(fpayModal);
  }
  document.getElementById("fin-new-payment").addEventListener("click", function () { openPayment(null); });
  document.getElementById("fpay-date-unknown").addEventListener("change", function (e) {
    document.getElementById("fpay-date").disabled = e.target.checked;
  });
  fpayForm.addEventListener("submit", function (ev) {
    ev.preventDefault();
    var err = document.getElementById("fpay-error");
    hide(err);
    var body = {
      type: document.getElementById("fpay-type").value,
      amount: document.getElementById("fpay-amount").value.trim(),
      currency: document.getElementById("fpay-currency").value,
      date: document.getElementById("fpay-date").value,
      method: document.getElementById("fpay-method").value,
      notes: document.getElementById("fpay-notes").value,
    };
    if (document.getElementById("fpay-date-unknown").checked) { body.dateUnknown = true; delete body.date; }
    if (body.currency === "DOP") { body.fxRate = document.getElementById("fpay-rate").value.trim(); body.fxDate = document.getElementById("fpay-rate-date").value; }
    if (finPayEditing) { body.id = finPayEditing.id; body.version = finPayEditing.version; }
    else { body.oppId = document.getElementById("fpay-deal").value; body.reference = document.getElementById("fpay-ref").value.trim(); }
    var btn = document.getElementById("fpay-save");
    btn.disabled = true;
    api("/api/admin/finance?r=payment", { method: finPayEditing ? "PATCH" : "POST", body: JSON.stringify(body) }).then(function (res) {
      btn.disabled = false;
      if (!res.ok) {
        err.textContent = res.data && res.data.error === "exceeds_balance"
          ? "El pago supera el saldo pendiente (" + usd(res.data.balanceUsdCents) + "). Revisa el monto."
          : finErr(res);
        show(err);
        return;
      }
      hide(fpayModal);
      toast(finPayEditing ? "Pago actualizado." : "Pago registrado.", "success");
      if (finPayAfter) { finPayAfter(); return; }
      var m = res.data.payment.date ? res.data.payment.date.slice(0, 7) : finMonth;
      if (m !== finMonth) finMonth = m;
      loadFinTab();
    });
  });
  document.getElementById("fpay-void").addEventListener("click", function () {
    if (!finPayEditing) return;
    var voiding = !finPayEditing.archived;
    if (voiding && !window.confirm("¿Anular este pago? Deja de contar como cobrado, pero no se borra.")) return;
    api("/api/admin/finance?r=payment", { method: "PATCH", body: JSON.stringify({ id: finPayEditing.id, version: finPayEditing.version, archived: voiding }) }).then(function (res) {
      if (!res.ok) { var e = document.getElementById("fpay-error"); e.textContent = finErr(res); show(e); return; }
      hide(fpayModal);
      toast(voiding ? "Pago anulado." : "Pago restaurado.", "success");
      if (finPayAfter) { finPayAfter(); return; }
      loadFinTab();
    });
  });

  var fctrModal = document.getElementById("fctr-modal-backdrop");
  function openContract(d) {
    finContractDeal = d;
    document.getElementById("fctr-title").textContent = "Tasa del contrato · " + (d.client || d.title);
    document.getElementById("fctr-rate").value = d.contractRate ? d.contractRate.fxRate : "";
    document.getElementById("fctr-date").value = d.contractRate ? d.contractRate.fxDate : (d.closedAt ? d.closedAt.slice(0, 10) : localDateValue(new Date()));
    hide(document.getElementById("fctr-error"));
    show(fctrModal);
  }
  document.getElementById("fctr-form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    api("/api/admin/finance?r=contract", { method: "PATCH", body: JSON.stringify({ oppId: finContractDeal.oppId, fxRate: document.getElementById("fctr-rate").value.trim(), fxDate: document.getElementById("fctr-date").value }) }).then(function (res) {
      if (!res.ok) { var e = document.getElementById("fctr-error"); e.textContent = finErr(res); show(e); return; }
      hide(fctrModal);
      toast("Tasa del contrato guardada.", "success");
      loadFinTab();
    });
  });

  /* Finanzas · Presupuesto */
  var finBudget = null;
  function loadFinBudget() {
    var month = finMonth;
    var tb = document.getElementById("fin-bud-rows");
    tb.innerHTML = '<tr><td colspan="6">Cargando…</td></tr>';
    api("/api/admin/finance?r=budget&month=" + month).then(function (res) {
      if (month !== finMonth) return;
      tb.innerHTML = "";
      if (!res.ok) { tb.innerHTML = '<tr><td colspan="6">No se pudo cargar el presupuesto.</td></tr>'; return; }
      var b = finBudget = res.data;
      document.getElementById("fin-bud-planned").textContent = b.plannedUsdCents ? usd(b.plannedUsdCents) : "Sin presupuesto";
      document.getElementById("fin-bud-actual").textContent = usd(b.actualUsdCents);
      document.getElementById("fin-bud-actual-note").textContent = b.plannedUsdCents ? pctText(b.actualUsdCents / b.plannedUsdCents) + " del presupuesto" : "Gastos del mes";
      var rem = b.plannedUsdCents - b.actualUsdCents;
      var remEl = document.getElementById("fin-bud-remaining");
      remEl.textContent = b.plannedUsdCents ? usd(rem) : "—";
      remEl.className = b.plannedUsdCents ? signClass(rem) : "";
      document.getElementById("fin-bud-remaining-note").textContent = b.plannedUsdCents ? (rem < 0 ? "Por encima del presupuesto" : "Disponible") : "Define un presupuesto";
      document.getElementById("fin-bud-estimate").textContent = usd(b.estimatedMonthEndUsdCents);
      document.getElementById("fin-bud-estimate-note").textContent = b.upcomingUsdCents ? "Incluye " + usd(b.upcomingUsdCents) + " de recurrentes por generar" : "Gastos registrados del mes";
      b.rows.forEach(function (r) {
        if (!r.plannedUsdCents && !r.actualUsdCents) return;
        var tr = document.createElement("tr");
        var cells = [
          r.name + (r.archived ? " (archivada)" : ""),
          r.plannedUsdCents ? usd(r.plannedUsdCents) : "—",
          usd(r.actualUsdCents),
          r.plannedUsdCents ? usd(r.remainingUsdCents) : "—",
          r.plannedUsdCents ? (r.varianceUsdCents > 0 ? "+" : "") + usd(r.varianceUsdCents) : "Sin presupuesto",
        ];
        cells.forEach(function (v, i) {
          var td = document.createElement("td"); td.textContent = v;
          if (i === 3 && r.plannedUsdCents) td.className = signClass(r.remainingUsdCents);
          if (i === 4 && r.plannedUsdCents) td.className = r.varianceUsdCents > 0 ? "is-neg" : "";
          tr.appendChild(td);
        });
        var td = document.createElement("td");
        if (r.consumedRatio !== null) {
          var w = document.createElement("div"); w.className = "fin-consumed";
          var bar = progressBar(r.consumedRatio); if (r.consumedRatio > 1) bar.classList.add("is-over");
          var t = document.createElement("span"); t.textContent = pctText(r.consumedRatio);
          w.appendChild(bar); w.appendChild(t); td.appendChild(w);
        } else td.textContent = "—";
        tr.appendChild(td);
        tb.appendChild(tr);
      });
      if (!tb.children.length) tb.innerHTML = '<tr><td colspan="6">Sin presupuesto ni gastos en este mes.</td></tr>';
      var up = document.getElementById("fin-bud-upcoming");
      up.innerHTML = "";
      b.upcoming.forEach(function (u) {
        var row = document.createElement("div"); row.className = "fin-upcoming__row";
        var n = document.createElement("span"); n.textContent = u.name + " · " + catName(u.category) + " · día " + u.dayOfMonth;
        var v = document.createElement("b"); v.textContent = usd(u.amountUsdCents);
        row.appendChild(n); row.appendChild(v); up.appendChild(row);
      });
      document.getElementById("fin-bud-upcoming-empty").hidden = b.upcoming.length > 0;
    });
  }
  var fbudModal = document.getElementById("fbud-modal-backdrop");
  function fillBudgetInputs(amounts) {
    var list = document.getElementById("fbud-list");
    list.innerHTML = "";
    finMeta.categories.forEach(function (c) {
      if (c.archived && !amounts[c.id]) return;
      var row = document.createElement("label"); row.className = "fin-cat-row fin-bud-row";
      var n = document.createElement("span"); n.textContent = c.name;
      var i = document.createElement("input"); i.type = "text"; i.inputMode = "decimal"; i.setAttribute("data-cat", c.id); i.placeholder = "0.00";
      i.value = amounts[c.id] ? centsToInput(amounts[c.id]) : "";
      row.appendChild(n); row.appendChild(i); list.appendChild(row);
    });
  }
  document.getElementById("fin-edit-budget").addEventListener("click", function () {
    if (!finBudget) return;
    document.getElementById("fbud-title").textContent = "Presupuesto · " + monthLabel(finMonth);
    var amounts = {};
    finBudget.rows.forEach(function (r) { if (r.plannedUsdCents) amounts[r.category] = r.plannedUsdCents; });
    fillBudgetInputs(amounts);
    hide(document.getElementById("fbud-error"));
    show(fbudModal);
  });
  document.getElementById("fbud-copy").addEventListener("click", function () {
    api("/api/admin/finance?r=budget&month=" + shiftMonth(finMonth, -1)).then(function (res) {
      if (!res.ok) return;
      var amounts = {};
      res.data.rows.forEach(function (r) { if (r.plannedUsdCents) amounts[r.category] = r.plannedUsdCents; });
      if (!Object.keys(amounts).length) { toast("El mes anterior no tiene presupuesto.", "info"); return; }
      fillBudgetInputs(amounts);
    });
  });
  document.getElementById("fbud-save").addEventListener("click", function () {
    var amounts = {};
    Array.prototype.forEach.call(document.querySelectorAll("#fbud-list input[data-cat]"), function (i) { if (i.value.trim()) amounts[i.getAttribute("data-cat")] = i.value.trim(); });
    api("/api/admin/finance?r=budget", { method: "PATCH", body: JSON.stringify({ month: finMonth, version: finBudget.version, amounts: amounts }) }).then(function (res) {
      if (!res.ok) { var e = document.getElementById("fbud-error"); e.textContent = finErr(res); show(e); return; }
      hide(fbudModal);
      toast("Presupuesto guardado.", "success");
      loadFinBudget();
    });
  });

  /* Finanzas · Proyecciones */
  var finProj = null;
  function centsFromInput(id) {
    var v = String(document.getElementById(id).value || "").replace(/,/g, "");
    var n = Number(v);
    return isFinite(n) ? Math.round(n * 100) : 0;
  }
  function numFromInput(id) {
    var n = Number(String(document.getElementById(id).value || "").replace(/,/g, ""));
    return isFinite(n) ? n : 0;
  }
  function setVal(id, v) { document.getElementById(id).value = v; }
  function outRow(label, value, cls) {
    var d = document.createElement("div"); d.className = "fin-out";
    var l = document.createElement("span"); l.textContent = label;
    var b = document.createElement("b"); b.textContent = value; if (cls) b.className = cls;
    d.appendChild(l); d.appendChild(b);
    return d;
  }
  function loadFinProjections() {
    var month = finMonth;
    document.getElementById("fin-targets").innerHTML = '<p class="admin-empty">Cargando…</p>';
    Promise.all([
      api("/api/admin/finance?r=projections&month=" + month),
      api("/api/admin/finance?r=profitability"),
    ]).then(function (out) {
      if (month !== finMonth) return;
      var res = out[0];
      if (!res.ok) { document.getElementById("fin-targets").innerHTML = '<p class="admin-error-text">No se pudieron cargar las proyecciones.</p>'; return; }
      finProj = res.data;
      renderTargets();
      renderMonthEnd();
      resetBreakEven();
      resetSimulator();
      renderProfitability(out[1].ok ? out[1].data.projects : []);
    });
  }
  function renderTargets() {
    var box = document.getElementById("fin-targets");
    box.innerHTML = "";
    var p = finProj.progress;
    if (!p) {
      box.innerHTML = '<p class="admin-empty" style="margin:0;"></p>';
      box.firstChild.textContent = finMeta.permissions.planificar ? "Aún no hay metas para " + monthLabel(finMonth).toLowerCase() + ". Usa «Editar metas»." : "Aún no hay metas para este mes.";
      return;
    }
    [["Ingresos cobrados", p.revenue, true], ["Utilidad operativa (cobrado − gastos)", p.profit, false]].forEach(function (t) {
      var g = t[1];
      var d = document.createElement("div"); d.className = "fin-target";
      var head = document.createElement("div"); head.className = "fin-target__head";
      var l = document.createElement("span"); l.textContent = t[0];
      var v = document.createElement("b"); v.textContent = g.target ? (t[2] || finProj.expensesConfirmed ? usd(g.actual) : "Gastos por confirmar") + " de " + usd(g.target) : "Sin meta";
      head.appendChild(l); head.appendChild(v); d.appendChild(head);
      if (g.target && (t[2] || finProj.expensesConfirmed)) {
        d.appendChild(progressBar(g.ratio));
        var n = document.createElement("small");
        var bits = [pctText(g.ratio), g.remaining ? "faltan " + usd(g.remaining) : "meta alcanzada"];
        if (t[2] && g.remaining && g.salesNeeded !== null) bits.push("≈ " + g.salesNeeded + (g.salesNeeded === 1 ? " venta más" : " ventas más") + " al ticket promedio");
        if (t[2] && g.remaining && g.salesNeeded === null) bits.push("sin ticket promedio para estimar ventas");
        n.textContent = bits.join(" · ");
        d.appendChild(n);
      }
      box.appendChild(d);
    });
  }
  function renderMonthEnd() {
    var box = document.getElementById("fin-monthend");
    box.innerHTML = "";
    var m = finProj.monthEnd;
    if (!finProj.isCurrent) {
      var p0 = document.createElement("p"); p0.className = "admin-hint"; p0.style.margin = "0 0 0.6rem";
      p0.textContent = "Mes cerrado o futuro: se muestran las cifras registradas, sin proyectar.";
      box.appendChild(p0);
    } else {
      var p1 = document.createElement("p"); p1.className = "admin-hint"; p1.style.margin = "0 0 0.6rem";
      p1.textContent = "Al ritmo de cobro actual (día " + m.dayOfMonth + " de " + m.daysInMonth + "), más los gastos registrados y los recurrentes por generar.";
      box.appendChild(p1);
    }
    box.appendChild(outRow("Ingresos cobrados estimados", usd(m.revenuePaceUsdCents)));
    box.appendChild(outRow("Costos operativos estimados", usd(m.costsUsdCents)));
    box.appendChild(finProj.expensesConfirmed ? outRow("Utilidad operativa estimada", usd(m.profitUsdCents), signClass(m.profitUsdCents)) : outRow("Utilidad operativa estimada", "Pendiente: falta confirmar los gastos"));
  }
  function resetBreakEven() {
    var s = finProj.suggested;
    setVal("fin-be-fixed", centsToInput(s.fixedCents));
    setVal("fin-be-ticket", centsToInput(s.ticketCents));
    setVal("fin-be-variable", centsToInput(s.variableCents));
    setVal("fin-be-commission", s.commissionPct);
    setVal("fin-be-processing", s.processingPct);
    setVal("fin-be-sold", s.salesSoFar);
    document.getElementById("fin-be-source").textContent =
      "Valores reales: gastos fijos del mes (incluye recurrentes por generar), ticket promedio de " + s.ticketDeals + (s.ticketDeals === 1 ? " venta" : " ventas") + " de los últimos 90 días y costo directo promedio de " + s.variableProjects + (s.variableProjects === 1 ? " proyecto" : " proyectos") + ". Puedes cambiarlos.";
    computeBreakEven();
  }
  function computeBreakEven() {
    var r = window.MGFinanceCalc.breakEven({
      fixedCents: centsFromInput("fin-be-fixed"), ticketCents: centsFromInput("fin-be-ticket"), variableCents: centsFromInput("fin-be-variable"),
      commissionPct: numFromInput("fin-be-commission"), processingPct: numFromInput("fin-be-processing"), salesSoFar: numFromInput("fin-be-sold"),
    });
    var out = document.getElementById("fin-be-out");
    out.innerHTML = "";
    out.appendChild(outRow("Margen de contribución por venta", usd(r.contributionCents) + (r.marginRatio !== null ? " (" + pctText(r.marginRatio) + ")" : ""), signClass(r.contributionCents)));
    if (!r.reachable) {
      var w = document.createElement("p"); w.className = "fin-warn";
      w.textContent = "Con estos supuestos cada venta no cubre sus costos variables y comisiones, así que no hay punto de equilibrio. Sube el precio o baja los costos por cliente.";
      out.appendChild(w);
      return;
    }
    out.appendChild(outRow("Ventas mínimas para cubrir los gastos fijos", String(r.salesNeeded)));
    out.appendChild(outRow("Ventas adicionales necesarias este mes", r.additionalSales === 0 ? "Ninguna: ya se cubrió" : String(r.additionalSales), r.additionalSales === 0 ? "is-pos" : ""));
  }
  ["fin-be-fixed", "fin-be-ticket", "fin-be-variable", "fin-be-commission", "fin-be-processing", "fin-be-sold"].forEach(function (id) {
    document.getElementById(id).addEventListener("input", computeBreakEven);
  });
  document.getElementById("fin-be-reset").addEventListener("click", function () { if (finProj) resetBreakEven(); });
  document.getElementById("fin-save-rates").addEventListener("click", function () {
    api("/api/admin/finance?r=rates", { method: "PATCH", body: JSON.stringify({ commissionPct: document.getElementById("fin-be-commission").value, processingPct: document.getElementById("fin-be-processing").value }) }).then(function (res) {
      if (!res.ok) { toast(finErr(res), "error"); return; }
      finProj.suggested.commissionPct = res.data.commissionPct;
      finProj.suggested.processingPct = res.data.processingPct;
      toast("Porcentajes guardados como predeterminados.", "success");
    });
  });

  function resetSimulator() {
    var s = finProj.suggested;
    setVal("fin-sim-price", centsToInput(s.ticketCents || 0));
    setVal("fin-sim-volume", Math.max(1, s.salesSoFar));
    setVal("fin-sim-fixed", centsToInput(s.fixedCents));
    setVal("fin-sim-variable", centsToInput(s.variableCents));
    setVal("fin-sim-commission", s.commissionPct);
    setVal("fin-sim-processing", s.processingPct);
    computeSim();
  }
  function computeSim() {
    var r = window.MGFinanceCalc.simulate({
      priceCents: centsFromInput("fin-sim-price"), volume: numFromInput("fin-sim-volume"), fixedCents: centsFromInput("fin-sim-fixed"),
      variableCents: centsFromInput("fin-sim-variable"), commissionPct: numFromInput("fin-sim-commission"), processingPct: numFromInput("fin-sim-processing"),
    });
    var out = document.getElementById("fin-sim-out");
    out.innerHTML = "";
    out.appendChild(outRow("Ingresos simulados", usd(r.revenueCents)));
    out.appendChild(outRow("Costos variables y comisiones", usd(r.variableTotalCents)));
    out.appendChild(outRow("Utilidad operativa simulada", usd(r.profitCents), signClass(r.profitCents)));
    out.appendChild(outRow("Margen operativo simulado", r.marginRatio === null ? "—" : pctText(r.marginRatio), r.marginRatio === null ? "" : signClass(r.marginRatio)));
    out.appendChild(outRow("Punto de equilibrio", r.breakEven.reachable ? r.breakEven.salesNeeded + (r.breakEven.salesNeeded === 1 ? " venta" : " ventas") : "No se alcanza con estos supuestos"));
  }
  ["fin-sim-price", "fin-sim-volume", "fin-sim-fixed", "fin-sim-variable", "fin-sim-commission", "fin-sim-processing"].forEach(function (id) {
    document.getElementById(id).addEventListener("input", computeSim);
  });

  function renderProfitability(list) {
    var tb = document.getElementById("fin-proj-rows");
    tb.innerHTML = "";
    list.forEach(function (p) {
      var tr = document.createElement("tr");
      [p.name, p.contractUsdCents === null ? (p.oppId ? "Falta valor o tasa" : "Sin venta ligada") : usd(p.contractUsdCents), usd(p.directCostsUsdCents),
        p.contributionUsdCents === null ? "—" : usd(p.contributionUsdCents) + (p.marginRatio !== null ? " (" + pctText(p.marginRatio) + ")" : ""), usd(p.collectedUsdCents)].forEach(function (v, i) {
        var td = document.createElement("td"); td.textContent = v;
        if (i === 3 && p.contributionUsdCents !== null) td.className = signClass(p.contributionUsdCents);
        tr.appendChild(td);
      });
      tb.appendChild(tr);
    });
    document.getElementById("fin-proj-empty").hidden = list.length > 0;
  }

  var ftgtModal = document.getElementById("ftgt-modal-backdrop");
  document.getElementById("fin-edit-target").addEventListener("click", function () {
    document.getElementById("ftgt-title").textContent = "Metas · " + monthLabel(finMonth);
    var t = finProj && finProj.target;
    setVal("ftgt-revenue", t && t.revenueCents ? centsToInput(t.revenueCents) : "");
    setVal("ftgt-profit", t && t.profitCents ? centsToInput(t.profitCents) : "");
    hide(document.getElementById("ftgt-error"));
    show(ftgtModal);
  });
  document.getElementById("ftgt-form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    api("/api/admin/finance?r=target", { method: "PATCH", body: JSON.stringify({ month: finMonth, revenue: document.getElementById("ftgt-revenue").value.trim(), profit: document.getElementById("ftgt-profit").value.trim() }) }).then(function (res) {
      if (!res.ok) { var e = document.getElementById("ftgt-error"); e.textContent = finErr(res); show(e); return; }
      hide(ftgtModal);
      toast("Metas guardadas.", "success");
      loadFinProjections();
    });
  });

  /* ------------------------------ Settings ------------------------------ */
  var currentSettingsTab = "profile";

  function showSettings(tab) {
    var tabs = Array.prototype.slice.call(document.querySelectorAll("[data-settings-tab]"));
    var ok = tabs.filter(allowed).map(function (b) { return b.getAttribute("data-settings-tab"); });
    if (ok.indexOf(tab) === -1) tab = ok.indexOf(currentSettingsTab) !== -1 && !tab ? currentSettingsTab : "profile";
    currentSettingsTab = tab;
    tabs.forEach(function (b) {
      var on = b.getAttribute("data-settings-tab") === tab;
      b.classList.toggle("is-active", on);
      if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    });
    Array.prototype.slice.call(document.querySelectorAll("[data-settings-panel]")).forEach(function (el) {
      el.hidden = el.getAttribute("data-settings-panel") !== tab;
    });
    if (tab === "profile") fillProfile();
    if (tab === "team") {
      var owner = currentUser.role === "owner";
      document.getElementById("team-owner-only").hidden = !owner;
      document.getElementById("team-not-owner").hidden = owner;
      if (owner) loadUsers();
    }
    if (tab === "integrations") renderIntegrations();
    if (tab === "notifications") renderNotifications();
  }
  Array.prototype.slice.call(document.querySelectorAll("[data-settings-tab]")).forEach(function (b) {
    b.addEventListener("click", function () { showPage("settings", b.getAttribute("data-settings-tab")); });
  });

  /* My profile */
  var profileForm = document.getElementById("profile-form");
  var pendingAvatar; // undefined = unchanged, null = remove, string = new image

  function fillProfile() {
    var p = currentUser.profile || {};
    pendingAvatar = undefined;
    document.getElementById("profile-name").value = p.displayName || "";
    document.getElementById("profile-email").value = p.email || "";
    document.getElementById("profile-username").value = currentUser.username;
    document.getElementById("profile-role").value = ROLE_LABELS[currentUser.role] || currentUser.role;
    paintAvatar(document.getElementById("profile-avatar"), p);
    hide(document.getElementById("profile-error"));
    hide(document.getElementById("profile-success"));
    changePasswordForm.reset();
    hide(changePasswordError);
    hide(changePasswordSuccess);
  }

  // Resize in the browser: a square 160 px JPEG (~10-20 KB) is all the
  // server accepts, so the original photo never leaves the device.
  function resizeImage(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onerror = reject;
      reader.onload = function () {
        var img = new Image();
        img.onerror = reject;
        img.onload = function () {
          var size = 160;
          var side = Math.min(img.width, img.height);
          var canvas = document.createElement("canvas");
          canvas.width = size;
          canvas.height = size;
          canvas.getContext("2d").drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
          resolve(canvas.toDataURL("image/jpeg", 0.85));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  document.getElementById("profile-avatar-input").addEventListener("change", function (e) {
    var file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    resizeImage(file).then(function (dataUrl) {
      pendingAvatar = dataUrl;
      paintAvatar(document.getElementById("profile-avatar"), { avatar: dataUrl });
    }, function () {
      var err = document.getElementById("profile-error");
      err.textContent = "No se pudo leer esa imagen.";
      show(err);
    });
  });
  document.getElementById("profile-avatar-remove").addEventListener("click", function () {
    pendingAvatar = null;
    paintAvatar(document.getElementById("profile-avatar"), { displayName: document.getElementById("profile-name").value });
  });

  profileForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var err = document.getElementById("profile-error");
    var ok = document.getElementById("profile-success");
    hide(err);
    hide(ok);
    var body = {
      displayName: document.getElementById("profile-name").value,
      email: document.getElementById("profile-email").value,
    };
    if (pendingAvatar !== undefined) body.avatar = pendingAvatar;
    var btn = profileForm.querySelector("button[type=submit]");
    btn.disabled = true;
    api("/api/admin/me", { method: "PATCH", body: JSON.stringify(body) }).then(function (res) {
      btn.disabled = false;
      if (!res.ok) {
        err.textContent = { invalid_email: "Revisa el email.", invalid_avatar: "La imagen no es válida o es demasiado grande." }[res.data && res.data.error] || "No se pudo guardar el perfil.";
        show(err);
        return;
      }
      currentUser.profile = res.data.profile;
      pendingAvatar = undefined;
      renderCurrentUser();
      paintAvatar(document.getElementById("profile-avatar"), currentUser.profile);
      show(ok);
    });
  });

  /* Integrations and notifications: read-only status from /api/admin/me
     (booleans only; keys are managed in Vercel). */
  function statusRow(title, on, detail) {
    return '<div class="mg-integration"><div><div class="mg-integration__title">' + escapeHtml(title) + "</div>" +
      '<div class="mg-integration__detail">' + escapeHtml(detail) + "</div></div>" +
      '<span class="mg-status ' + (on ? "is-on" : "is-off") + '">' + (on ? "Activo" : "No configurado") + "</span></div>";
  }
  function renderIntegrations() {
    var i = currentUser.integrations || {};
    var st = currentUser.store || {};
    document.getElementById("integrations-list").innerHTML =
      statusRow("Base de datos", !!st.configured, st.database === "production" ? "Producción" : "Vista previa (aislada de producción)") +
      statusRow("Email de avisos", !!i.leadEmail, "Envía un aviso al equipo por cada nueva solicitud.");
    if (currentUser.role === "sales") return;
    loadIntegrationCenter();
  }

  /* Configuración → Integraciones (Integraciones V1.0). Status comes from
     /api/admin/integrations?r=center: booleans and dates only. */
  var INT_KIND = { api: "API", feed: "Suscripción", link: "Enlaces" };
  var INT_ACTIONS = {
    feed_created: "creó su enlace de calendario", feed_regenerated: "regeneró su enlace de calendario", feed_revoked: "desactivó su enlace de calendario",
    link_set: "guardó un enlace", link_removed: "quitó un enlace", template_created: "creó una plantilla", template_updated: "editó una plantilla",
    template_archived: "archivó una plantilla", template_restored: "restauró una plantilla", connection_approved: "conectó ChatGPT",
    connection_revoked: "desconectó ChatGPT", connection_failed: "intentó conectar ChatGPT y falló", trace: "registró un paso de conexión", tool_called: "consultó desde ChatGPT",
    access_created: "creó la clave del diagnóstico nocturno", access_revoked: "desactivó la clave del diagnóstico nocturno",
  };
  var INT_SERVICES = { google_calendar: "Google Calendar", whatsapp: "WhatsApp", dropbox: "Dropbox", chatgpt: "ChatGPT", claude: "Claude", stripe: "Stripe" };
  function logoSvg(key) {
    var l = (window.MGIntegrationLogos || {})[key];
    if (!l) return "";
    return '<span class="mg-int-logo" style="--logo:' + l.hex + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + l.path + '"/></svg></span>';
  }
  function intCard(o) {
    var card = document.createElement("article");
    card.className = "mg-int-card";
    card.innerHTML =
      '<header class="mg-int-card__head">' + logoSvg(o.logo) +
      '<div class="mg-int-card__name"><b>' + escapeHtml(o.name) + '</b><span class="mg-kind-tag mg-kind-tag--' + o.kind + '"><i class="mg-kind mg-kind--' + o.kind + '"></i>' + INT_KIND[o.kind] + "</span></div>" +
      '<span class="mg-status ' + (o.state === "on" ? "is-on" : o.state === "warn" ? "is-warn" : "") + '">' + escapeHtml(o.stateText) + "</span></header>" +
      '<p class="mg-int-card__desc">' + escapeHtml(o.desc) + "</p>" +
      (o.facts && o.facts.length ? '<ul class="mg-int-card__facts">' + o.facts.map(function (f) { return "<li>" + f + "</li>"; }).join("") + "</ul>" : "") +
      (o.action ? '<p class="mg-int-card__action">' + o.action + "</p>" : "");
    var body = document.createElement("div");
    body.className = "mg-int-card__body";
    card.appendChild(body);
    return { card: card, body: body };
  }
  function lastText(e) {
    if (!e) return "";
    return escapeHtml(fmtDateTime(e.at)) + " · " + escapeHtml(e.by) + " " + escapeHtml(INT_ACTIONS[e.action] || e.action);
  }
  function copyButton(text) {
    var b = document.createElement("button");
    b.type = "button"; b.className = "admin-btn admin-btn--ghost admin-btn--xs"; b.textContent = "Copiar";
    b.addEventListener("click", function () {
      (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(function () { toast("Copiado."); }, function () { toast("No se pudo copiar: selecciónalo y cópialo a mano.", "error"); });
    });
    return b;
  }
  function loadIntegrationCenter() {
    var grid = document.getElementById("int-cards");
    api("/api/admin/integrations?r=center").then(function (res) {
      if (!res.ok) { grid.innerHTML = '<p class="admin-error-text">No se pudo cargar el estado de las integraciones.</p>'; return; }
      var d = res.data;
      document.getElementById("int-legend").hidden = false;
      grid.innerHTML = "";

      // Calendly: existing, operational, not reconfigured here.
      var cal = d.calendly;
      var calOn = cal.api && cal.eventUrl;
      grid.appendChild(intCard({
        logo: "calendly", name: "Calendly", kind: "api",
        state: calOn ? "on" : "warn", stateText: calOn ? "Operativo" : "Revisar",
        desc: "Integración existente: agenda pública, confirmación de reservas y lectura de reuniones para el Calendario. No requiere reconfiguración.",
        facts: [
          (cal.eventUrl ? "✓" : "✕") + " Página de reservas en la web",
          (cal.api ? "✓" : "✕") + " Lectura de reuniones (Calendario y perfiles)",
          (cal.webhook ? "✓" : "–") + " Confirmación automática de reservas" + (cal.webhook ? "" : (d.environment === "production" ? " (sin registrar)" : " (solo en Producción)")),
        ],
      }).card);

      // Google Calendar: through Calendly + private subscription feed.
      var gc = d.googleCalendar;
      var g = intCard({
        logo: "googleCalendar", name: "Google Calendar", kind: "feed",
        state: gc.myFeed.active ? "on" : gc.viaCalendly ? "on" : "", stateText: gc.myFeed.active ? "Suscrito" : gc.viaCalendly ? "Vía Calendly" : "Pendiente",
        desc: "Las reservas de Calendly ya llegan a Google Calendar a través de Calendly. Además, cada cuenta puede suscribirse a un calendario privado con las citas internas, los seguimientos y las entregas del CRM (sin duplicar Calendly).",
        facts: [
          gc.myFeed.active ? "Tu enlace se creó el " + escapeHtml(fmtDateTime(gc.myFeed.createdAt)) + (gc.myFeed.lastFetchAt ? " · Google lo leyó por última vez el " + escapeHtml(fmtDateTime(gc.myFeed.lastFetchAt)) : " · Google aún no lo ha leído") : "Aún no has creado tu enlace privado.",
          "Google actualiza los calendarios suscritos cada pocas horas (no al instante).",
        ],
      });
      var gBtns = document.createElement("div"); gBtns.className = "mg-int-card__btns";
      var gen = document.createElement("button"); gen.type = "button"; gen.className = "admin-btn admin-btn--xs";
      gen.textContent = gc.myFeed.active ? "Regenerar enlace" : "Crear mi enlace privado";
      var out = document.createElement("div"); out.className = "mg-int-secret"; out.hidden = true;
      gen.addEventListener("click", function () {
        if (gc.myFeed.active && !window.confirm("El enlace actual dejará de funcionar y tendrás que volver a añadir el nuevo en Google Calendar. ¿Continuar?")) return;
        gen.disabled = true;
        api("/api/admin/calendar-feed", { method: "POST" }).then(function (r) {
          gen.disabled = false;
          if (!r.ok) { toast("No se pudo crear el enlace.", "error"); return; }
          out.hidden = false;
          out.innerHTML = '<p><b>Tu enlace privado</b> (solo se muestra ahora; no lo compartas):</p><code>' + escapeHtml(r.data.url) + "</code>" +
            '<ol><li>Abre Google Calendar en el ordenador.</li><li>Junto a “Otros calendarios”, pulsa <b>+</b> → <b>Desde URL</b>.</li><li>Pega el enlace y pulsa <b>Añadir calendario</b>.</li></ol>';
          out.insertBefore(copyButton(r.data.url), out.querySelector("ol"));
        });
      });
      gBtns.appendChild(gen);
      if (gc.myFeed.active) {
        var off = document.createElement("button"); off.type = "button"; off.className = "admin-btn admin-btn--ghost admin-btn--xs"; off.textContent = "Desactivar";
        off.addEventListener("click", function () {
          if (!window.confirm("El calendario suscrito dejará de actualizarse. ¿Desactivar el enlace?")) return;
          api("/api/admin/calendar-feed", { method: "DELETE" }).then(function (r) { if (r.ok) { toast("Enlace desactivado."); loadIntegrationCenter(); } });
        });
        gBtns.appendChild(off);
      }
      g.body.appendChild(gBtns); g.body.appendChild(out);
      grid.appendChild(g.card);

      // Stripe
      var sp = d.stripe;
      var spState = !sp.configured ? "" : sp.blocked || sp.lastError ? "warn" : "on";
      var spText = !sp.configured ? "Pendiente de configuración" : sp.blocked ? "Solo en Producción" : sp.lastError ? "Error" : sp.mode === "test" ? "Modo prueba" : "Activo";
      grid.appendChild(intCard({
        logo: "stripe", name: "Stripe", kind: "api", state: spState, stateText: spText,
        desc: "Importa pagos, reembolsos y comisiones de la cuenta de Stripe de Mvrtin Grow® con una clave de solo lectura. Lo dudoso queda por asignar en Finanzas → Ingresos.",
        facts: sp.configured ? [
          sp.lastSyncAt ? "Última sincronización: " + escapeHtml(fmtDateTime(sp.lastSyncAt)) : "Aún no se ha sincronizado.",
          sp.lastError ? '<span class="fin-warn-inline">' + escapeHtml(FIN_ERRORS[sp.lastError] || sp.lastError) + "</span>" : "Sin errores.",
        ] : ["Falta la clave restringida de solo lectura en Vercel (STRIPE_RESTRICTED_KEY)."],
      }).card);

      // WhatsApp
      var wa = d.whatsapp;
      var w = intCard({
        logo: "whatsapp", name: "WhatsApp Business", kind: "link", state: "on", stateText: "Activo",
        desc: "Botones de WhatsApp en contactos y prospectos, plantillas reutilizables, enlace al grupo de cada cliente y registro manual de seguimientos. Sin API ni envíos automáticos.",
        facts: [wa.salesNumber ? "Número corporativo de ventas: " + wa.salesNumber.display : "", wa.cloudApi ? "" : "Cloud API sin conectar", wa.templates + (wa.templates === 1 ? " plantilla activa" : " plantillas activas"), wa.last ? "Último cambio: " + lastText(wa.last) : ""].filter(Boolean),
      });
      var manage = document.createElement("button"); manage.type = "button"; manage.className = "admin-btn admin-btn--ghost admin-btn--xs"; manage.textContent = "Gestionar plantillas";
      var tplBox = document.createElement("div"); tplBox.className = "mg-int-templates"; tplBox.hidden = true;
      manage.addEventListener("click", function () {
        tplBox.hidden = !tplBox.hidden;
        w.card.classList.toggle("is-wide", !tplBox.hidden);
        if (!tplBox.hidden) renderTemplateManager(tplBox);
      });
      var wb = document.createElement("div"); wb.className = "mg-int-card__btns"; wb.appendChild(manage);
      w.body.appendChild(wb); w.body.appendChild(tplBox);
      grid.appendChild(w.card);

      // ChatGPT
      var gpt = d.chatgpt;
      var mcpUrl = location.origin + "/api/mcp";
      var c = intCard({
        logo: "chatgpt", name: "ChatGPT", kind: "api",
        state: gpt.connections ? "on" : "", stateText: gpt.connections ? "Conectado" : "Disponible",
        desc: "Conector de solo lectura (MCP) para consultar ventas, cobros, gastos, saldos, seguimientos y proyectos desde ChatGPT, con tu usuario y tus permisos. No puede cambiar nada.",
        facts: gpt.connections ? gpt.grants.map(function (gr) { return escapeHtml(gr.clientName) + " · conectado el " + escapeHtml(fmtDateTime(gr.createdAt)) + (gr.lastUsedAt ? " · último uso " + escapeHtml(fmtDateTime(gr.lastUsedAt)) : ""); }) : ["No hay ninguna conexión con tu cuenta."],
      });
      var how = document.createElement("details"); how.className = "mg-int-how";
      how.innerHTML = "<summary>Cómo conectarlo</summary><ol>" +
        "<li>Desde una computadora, en <b>chatgpt.com</b> (la app del iPhone no lo permite): abre <b>Complementos</b> (Plugins) en la barra lateral.</li>" +
        "<li>Pulsa <b>+</b> → <b>Agregar servidor MCP personalizado</b>. Nombre: <i>Mvrtin Grow CRM</i>.</li>" +
        "<li>URL del servidor MCP: <code>" + escapeHtml(mcpUrl) + "</code>. Autenticación: <b>OAuth</b>.</li>" +
        "<li>ChatGPT abrirá una página de Mvrtin Grow®: entra con tu usuario del panel y pulsa <b>Permitir acceso</b>.</li></ol>" +
        '<p class="admin-hint">Sin coste adicional con tu plan. Las respuestas pasan por OpenAI.</p>';
      how.querySelector("ol").after(copyButton(mcpUrl));
      c.body.appendChild(how);
      (gpt.grants || []).forEach(function (gr) {
        var b = document.createElement("button"); b.type = "button"; b.className = "admin-btn admin-btn--ghost admin-btn--xs"; b.textContent = "Desconectar " + gr.clientName;
        b.addEventListener("click", function () {
          if (!window.confirm("ChatGPT dejará de tener acceso al CRM con tu cuenta. ¿Desconectar?")) return;
          api("/api/admin/integrations?r=chatgpt", { method: "POST", body: JSON.stringify({ action: "revoke", grantId: gr.id }) }).then(function (r) { if (r.ok) { toast("ChatGPT desconectado."); loadIntegrationCenter(); } });
        });
        c.body.appendChild(b);
      });
      grid.appendChild(c.card);

      grid.appendChild(claudeCard(d.claude, d.environment));

      // Dropbox
      grid.appendChild(intCard({
        logo: "dropbox", name: "Dropbox", kind: "link", state: "on", stateText: "Enlaces",
        desc: "Cada cliente, proyecto y contacto puede tener su carpeta de Dropbox con un botón “Documentación”. Se abre en Dropbox con sus permisos de siempre; no es una conexión por API y no se copia nada al CRM.",
        facts: [d.dropbox.last ? "Último cambio: " + lastText(d.dropbox.last) : "Añade la carpeta desde el perfil del cliente o del proyecto."],
      }).card);

      loadIntegrationHistory();
    });
  }
  // The nightly diagnosis: a scheduled Claude task signs in with this key.
  function claudeCard(cl, environment) {
    var c = intCard({
      logo: "claude", name: "Claude", kind: "api",
      state: cl.active ? "on" : "", stateText: cl.active ? "Clave activa" : "Sin clave",
      desc: "Cada noche Claude hace el diagnóstico de los leads interesados y lo deja en Agentes, por revisar. Su clave solo puede leer esas tareas pendientes y guardar el resultado.",
      facts: cl.active
        ? ["Creada el " + escapeHtml(fmtDateTime(cl.createdAt)) + " por " + escapeHtml(cl.by), cl.lastUsedAt ? "Último uso: " + escapeHtml(fmtDateTime(cl.lastUsedAt)) : "Todavía no se ha usado."]
        : [currentUser.role === "owner" ? "Crea la clave para que la tarea de cada noche pueda entrar." : "Solo una cuenta Owner puede crear la clave."],
    });
    if (currentUser.role !== "owner") return c.card;
    var row = document.createElement("div"); row.className = "mg-int-card__btns";
    var out = document.createElement("div"); out.className = "mg-int-secret"; out.hidden = true;
    var button = function (text, ghost, question, action, done) {
      var b = document.createElement("button"); b.type = "button"; b.textContent = text;
      b.className = "admin-btn admin-btn--xs" + (ghost ? " admin-btn--ghost" : "");
      b.addEventListener("click", function () {
        if (question && !window.confirm(question)) return;
        b.disabled = true;
        api("/api/admin/integrations?r=agents", { method: "POST", body: JSON.stringify({ action: action }) }).then(function (r) {
          b.disabled = false;
          if (r.ok) done(r.data); else toast("No se pudo guardar el cambio.", "error");
        });
      });
      row.appendChild(b);
    };
    button(cl.active ? "Crear otra clave" : "Crear clave", false, cl.active && "La clave actual dejará de funcionar. ¿Continuar?", "create", function (data) {
      out.hidden = false;
      var state = c.card.querySelector(".mg-status"); state.className = "mg-status is-on"; state.textContent = "Clave activa";
      out.innerHTML = "<p><b>Clave</b> (solo se muestra ahora; no la pegues en ningún chat):</p><code>" + escapeHtml(data.key) + "</code>" +
        "<ol><li>En Claude, abre los ajustes del proyecto → <b>Cloud environment</b> → engranaje → <b>Network secrets</b> → <b>Add secret</b>.</li>" +
        "<li>En <b>Allowed websites</b> escribe <b>" + escapeHtml(location.host) + "</b>.</li>" +
        "<li>Pega la clave en <b>Value</b>, deja <b>Authorization</b> y <b>Bearer</b> como están y pulsa <b>Add</b>.</li></ol>" +
        (environment === "production" ? "" : "<p>Esta clave es de Preview: no sirve en Producción.</p>");
      out.insertBefore(copyButton(data.key), out.querySelector("ol"));
    });
    if (cl.active) button("Desactivar", true, "Claude dejará de hacer el diagnóstico de cada noche. ¿Desactivar la clave?", "revoke", function () { toast("Clave desactivada."); loadIntegrationCenter(); });
    c.body.appendChild(row); c.body.appendChild(out);
    return c.card;
  }
  function loadIntegrationHistory() {
    api("/api/admin/integrations?r=audit").then(function (res) {
      var box = document.getElementById("int-history");
      var list = res.ok ? res.data.entries : [];
      box.hidden = !list.length;
      document.getElementById("int-history-list").innerHTML = list.slice(0, 60).map(function (e) {
        var extra = e.detail && e.detail.reason ? " (" + escapeHtml(e.detail.reason) + ")" : e.detail && e.detail.tool ? " (" + escapeHtml(e.detail.tool) + ")" : e.detail && e.detail.name ? " (" + escapeHtml(e.detail.name) + ")" : "";
        return "<li><span>" + escapeHtml(fmtDateTime(e.at)) + "</span> <b>" + escapeHtml(INT_SERVICES[e.service] || e.service) + "</b> · " + escapeHtml(e.by) + " " + escapeHtml(INT_ACTIONS[e.action] || e.action) + extra + "</li>";
      }).join("");
    });
  }
  function renderTemplateManager(box) {
    box.innerHTML = '<p class="admin-empty">Cargando…</p>';
    loadWaTemplates(true).then(function (t) {
      box.innerHTML = '<p class="admin-hint" style="margin:0 0 0.6rem;">Variables: {nombre}, {empresa}, {mi_nombre}. Se rellenan al abrir WhatsApp; tú revisas y envías.</p>';
      var list = document.createElement("div"); list.className = "mg-int-tpl-list";
      t.templates.forEach(function (x) { list.appendChild(templateEditor(x, t, box)); });
      box.appendChild(list);
      box.appendChild(templateEditor(null, t, box));
    });
  }
  function templateEditor(x, t, box) {
    var f = document.createElement("form");
    f.className = "mg-int-tpl" + (x && x.archived ? " is-archived" : "") + (x ? "" : " is-new");
    var cats = (t.categories || Object.keys(WA_CATEGORIES)).map(function (c) { return '<option value="' + c + '">' + escapeHtml(WA_CATEGORIES[c] || c) + "</option>"; }).join("");
    f.innerHTML = (x ? "" : "<b>Nueva plantilla</b>") +
      '<div class="mg-int-tpl__row"><input name="name" maxlength="80" placeholder="Nombre" required><select name="category">' + cats + "</select></div>" +
      '<textarea name="body" maxlength="1500" rows="3" placeholder="Mensaje" required></textarea>' +
      '<div class="mg-int-tpl__row"><button type="submit" class="admin-btn admin-btn--xs">' + (x ? "Guardar" : "Crear plantilla") + "</button>" +
      (x ? '<button type="button" class="admin-btn admin-btn--ghost admin-btn--xs" data-archive>' + (x.archived ? "Restaurar" : "Archivar") + "</button>" : "") + "</div>";
    if (x) { f.elements.name.value = x.name; f.elements.category.value = x.category; f.elements.body.value = x.body; }
    else f.elements.category.value = "seguimiento";
    function send(payload) {
      api("/api/admin/integrations?r=templates", { method: "POST", body: JSON.stringify(Object.assign({ version: t.version }, payload)) }).then(function (r) {
        if (!r.ok) { toast(r.status === 409 ? "Otra persona cambió las plantillas. Se recargaron." : "Revisa el nombre y el mensaje.", "error"); renderTemplateManager(box); return; }
        toast("Plantillas actualizadas.");
        renderTemplateManager(box);
      });
    }
    f.addEventListener("submit", function (e) {
      e.preventDefault();
      send({ action: x ? "update" : "create", id: x ? x.id : undefined, name: f.elements.name.value, category: f.elements.category.value, body: f.elements.body.value });
    });
    var ar = f.querySelector("[data-archive]");
    if (ar) ar.addEventListener("click", function () { send({ action: "archive", id: x.id, archived: !x.archived }); });
    return f;
  }
  function renderNotifications() {
    var i = currentUser.integrations || {};
    var staff = currentUser.role !== "sales";
    document.getElementById("notifications-list").innerHTML =
      (staff ? statusRow("Nueva solicitud del formulario", !!i.leadEmail, "Email al buzón del equipo configurado en Vercel.") : "") +
      statusRow("Seguimientos vencidos", true, "Se muestran en Resumen y en Seguimientos (dentro del panel, sin email).") +
      statusRow("Próximo contacto vencido", true, "Se muestra en Resumen a partir de las fechas del Pipeline.");
  }

  /* ------------------- WhatsApp and Dropbox (links only) ------------------- */
  // Nothing is sent from the panel: WhatsApp opens with the message
  // prefilled and the person sends it; a follow-up is then registered by
  // hand. Dropbox folders open in a new tab with their own permissions.
  var waTemplates = null;
  var WA_CATEGORIES = { prospeccion: "Prospección", seguimiento: "Seguimiento", onboarding: "Onboarding", cobro: "Cobro", otro: "Otro" };
  var LINK_ERRORS = { invalid_dropbox_url: "Pega un enlace https de una carpeta de Dropbox.", invalid_whatsapp_group_url: "Pega un enlace de invitación https://chat.whatsapp.com/…" };
  function loadWaTemplates(force) {
    if (waTemplates && !force) return Promise.resolve(waTemplates);
    return api("/api/admin/integrations?r=templates").then(function (res) {
      waTemplates = res.ok ? res.data : { templates: [], version: 0, categories: [] };
      return waTemplates;
    });
  }
  function canEditLinks() { return currentUser && currentUser.role !== "sales"; }
  function fillTemplate(body, contact) {
    var first = String((contact && contact.name) || "").trim().split(/\s+/)[0] || "";
    var mine = String((currentUser.profile && currentUser.profile.displayName) || currentUser.username || "").trim();
    return body.replace(/\{nombre\}/g, first).replace(/\{empresa\}/g, (contact && contact.company) || "tu negocio").replace(/\{mi_nombre\}/g, mine);
  }
  function openTab(url) {
    var w = window.open(url, "_blank", "noopener");
    if (w) w.opener = null;
  }
  function linkButton(label, url) {
    var a = document.createElement("a");
    a.className = "admin-btn admin-btn--ghost admin-btn--xs";
    a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer";
    a.textContent = label;
    return a;
  }
  // opts: {contact?, wa?, waBlocked?, links, save(fields) -> api promise}
  function renderComms(box, opts) {
    box.innerHTML = "";
    var links = opts.links || {};
    var row = document.createElement("div");
    row.className = "mg-comms__row";
    if (opts.contact) {
      if (opts.wa) {
        var waBtn = document.createElement("button");
        waBtn.type = "button"; waBtn.className = "admin-btn admin-btn--xs mg-comms__wa"; waBtn.textContent = "WhatsApp";
        waBtn.addEventListener("click", function () { openTab("https://wa.me/" + opts.wa); askLog(null); });
        row.appendChild(waBtn);
        var sel = document.createElement("select");
        sel.className = "mg-comms__tpl"; sel.setAttribute("aria-label", "Plantilla de WhatsApp");
        sel.innerHTML = '<option value="">Mensaje con plantilla…</option>';
        loadWaTemplates().then(function (t) {
          var groups = {};
          t.templates.filter(function (x) { return !x.archived; }).forEach(function (x) { (groups[x.category] = groups[x.category] || []).push(x); });
          Object.keys(groups).forEach(function (cat) {
            var og = document.createElement("optgroup"); og.label = WA_CATEGORIES[cat] || cat;
            groups[cat].forEach(function (x) { var o = document.createElement("option"); o.value = x.id; o.textContent = x.name; og.appendChild(o); });
            sel.appendChild(og);
          });
        });
        sel.addEventListener("change", function () {
          var tpl = waTemplates && waTemplates.templates.find(function (x) { return x.id === sel.value; });
          sel.value = "";
          if (!tpl) return;
          openTab("https://wa.me/" + opts.wa + "?text=" + encodeURIComponent(fillTemplate(tpl.body, opts.contact)));
          askLog(tpl);
        });
        row.appendChild(sel);
      } else {
        var none = document.createElement("span"); none.className = "mg-comms__none"; none.textContent = opts.waBlocked === "do_not_contact" ? "Marcado como «No contactar»" : opts.waBlocked ? "Sin autorización para contactar (Astra)" : "Sin WhatsApp válido";
        row.appendChild(none);
      }
    }
    if (links.whatsappGroupUrl) row.appendChild(linkButton("Grupo de WhatsApp", links.whatsappGroupUrl));
    if (links.dropboxUrl) row.appendChild(linkButton("Documentación", links.dropboxUrl));
    if (canEditLinks()) {
      var edit = document.createElement("button");
      edit.type = "button"; edit.className = "admin-btn admin-btn--ghost admin-btn--xs"; edit.textContent = links.whatsappGroupUrl || links.dropboxUrl ? "Editar enlaces" : "+ Enlaces";
      edit.addEventListener("click", function () { form.hidden = !form.hidden; });
      row.appendChild(edit);
    }
    box.appendChild(row);
    var logBox = document.createElement("div"); logBox.className = "mg-comms__log"; logBox.hidden = true;
    box.appendChild(logBox);
    function askLog(tpl) {
      if (!opts.contact) return;
      logBox.hidden = false;
      logBox.innerHTML = '<span>¿Enviaste el mensaje?</span>';
      var yes = document.createElement("button"); yes.type = "button"; yes.className = "admin-btn admin-btn--xs"; yes.textContent = "Registrar seguimiento";
      var no = document.createElement("button"); no.type = "button"; no.className = "admin-btn admin-btn--ghost admin-btn--xs"; no.textContent = "No";
      no.addEventListener("click", function () { logBox.hidden = true; });
      yes.addEventListener("click", function () {
        yes.disabled = true;
        api("/api/admin/crm?r=whatsapp", { method: "POST", body: JSON.stringify({ contactId: opts.contact.id, templateId: tpl ? tpl.id : null }) }).then(function (r) {
          logBox.hidden = true;
          if (!r.ok) { toast("No se pudo registrar el seguimiento.", "error"); return; }
          toast("Seguimiento por WhatsApp registrado.");
          if (typeof opts.onLogged === "function") opts.onLogged(r.data.entry);
          else if (currentContact && currentContact.id === opts.contact.id) openContact(opts.contact.id);
        });
      });
      logBox.appendChild(yes); logBox.appendChild(no);
    }
    var form = document.createElement("form");
    form.className = "mg-comms__form"; form.hidden = true;
    form.innerHTML =
      '<div class="admin-field"><label>Grupo de WhatsApp</label><input type="url" name="whatsappGroupUrl" placeholder="https://chat.whatsapp.com/…" maxlength="500"></div>' +
      '<div class="admin-field"><label>Carpeta de Dropbox</label><input type="url" name="dropboxUrl" placeholder="https://www.dropbox.com/…" maxlength="500"></div>' +
      '<p class="admin-hint" style="margin:0;">Los permisos de la carpeta no cambian: solo quien ya tiene acceso en Dropbox podrá abrirla. Estos enlaces no se muestran en el portal del cliente.</p>' +
      '<div class="mg-comms__form-actions"><button type="submit" class="admin-btn admin-btn--xs">Guardar enlaces</button><span class="admin-error-text" hidden></span></div>';
    form.elements.whatsappGroupUrl.value = links.whatsappGroupUrl || "";
    form.elements.dropboxUrl.value = links.dropboxUrl || "";
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var err = form.querySelector(".admin-error-text"); err.hidden = true;
      opts.save({ whatsappGroupUrl: form.elements.whatsappGroupUrl.value.trim(), dropboxUrl: form.elements.dropboxUrl.value.trim() }).then(function (r) {
        if (!r.ok) { err.textContent = LINK_ERRORS[r.data && r.data.error] || "No se pudieron guardar los enlaces."; err.hidden = false; return; }
        toast("Enlaces guardados.");
        opts.links = r.data.links;
        renderComms(box, opts);
      });
    });
    if (canEditLinks()) box.appendChild(form);
  }
  function renderProjectComms(box, clientId) {
    box.innerHTML = "";
    if (!canEditLinks()) return;
    api("/api/admin/integrations?r=links&type=project&id=" + encodeURIComponent(clientId)).then(function (res) {
      if (!res.ok) return;
      renderComms(box, {
        links: res.data.links,
        save: function (fields) { return api("/api/admin/integrations?r=links", { method: "PATCH", body: JSON.stringify(Object.assign({ type: "project", id: clientId }, fields)) }); },
      });
    });
  }

  /* ------------------------------ Clients ------------------------------- */
  // Directory of client businesses and their portal accounts; the same
  // records Proyectos manages (no second client database).
  var clientDirectory = [];
  function renderClientDirectory() {
    var q = document.getElementById("clientdir-search").value.trim().toLowerCase();
    var rows = clientDirectory.filter(function (c) {
      return !q || [c.businessName, c.clientId].concat(c.accounts || []).join(" ").toLowerCase().indexOf(q) !== -1;
    });
    var tbody = document.getElementById("clientdir-tbody");
    tbody.innerHTML = "";
    document.getElementById("clientdir-count").textContent = clientDirectory.length ? "(" + clientDirectory.length + ")" : "";
    document.getElementById("clientdir-empty").hidden = rows.length > 0;
    var showFin = Boolean(clientFinance);
    Array.prototype.forEach.call(document.querySelectorAll("[data-fin-col]"), function (th) { th.hidden = !showFin; });
    rows.forEach(function (c) {
      var tr = document.createElement("tr");
      tr.className = "admin-row-click";
      var accounts = (c.accounts || []).length ? (c.accounts || []).map(escapeHtml).join(", ") : '<span class="admin-hint">Sin cuenta</span>';
      var f = showFin ? clientFinance[c.clientId] : null;
      var delivered = c.status === "delivered";
      var html =
        "<td><strong>" + escapeHtml(c.businessName || c.clientId) + "</strong>" + (f && f.clientNumber ? ' <span class="fin-clientno">#' + escapeHtml(f.clientNumber) + "</span>" : "") +
        '<br><small class="admin-hint">' + escapeHtml(c.clientId) + (c.fromCrm ? " · CRM" : "") + "</small></td>" +
        '<td><span class="admin-pill fin-pill fin-pill--' + (delivered ? "archivado" : "pagado") + '">' + (delivered ? "Entregado" : "Activo") + "</span></td>" +
        "<td>" + accounts + "</td>" +
        "<td>" + escapeHtml(PROJECT_STATUS_LABELS[c.status] || "En curso") + '<br><small class="admin-hint">' + escapeHtml(PHASE_LABELS[c.phase] || "") + "</small></td>";
      if (showFin) {
        if (f && f.contractUsdCents !== null) {
          html += '<td class="fin-num">' + escapeHtml(usd(f.contractUsdCents)) + "</td>" +
            '<td class="fin-num">' + escapeHtml(usd(f.collectedUsdCents)) + '<div class="fin-progress fin-progress--mini"><i style="width:' + Math.min(100, f.paidPct) + '%"></i></div></td>' +
            '<td class="fin-num">' + escapeHtml(usd(f.balanceUsdCents)) + '<br><small class="admin-hint">' + escapeHtml(f.balanceUsdCents ? conditionShort(f) : "Saldado") + "</small></td>";
        } else {
          html += '<td colspan="3"><span class="admin-hint">Sin venta vinculada</span></td>';
        }
      }
      tr.innerHTML = html;
      tr.addEventListener("click", function () { openClientProfile(c, f); });
      tbody.appendChild(tr);
    });
  }
  var clientFinance = null;
  var PROJECT_STATUS_LABELS = { in_progress: "En curso", paused: "En pausa", delivered: "Entregado" };
  function loadClientDirectory() {
    var fa = currentUser.finance && (currentUser.finance.ver || currentUser.finance.ingresos);
    Promise.all([
      api("/api/admin/clients"),
      fa ? api("/api/admin/finance?r=clients") : Promise.resolve(null),
    ]).then(function (out) {
      var res = out[0];
      if (!res.ok) return;
      clientDirectory = res.data.clients || [];
      clientFinance = out[1] && out[1].ok ? out[1].data.clients : null;
      renderClientDirectory();
    });
  }

  /* ------------------- Client financial profile ------------------- */
  var CLIENT_PAY_STATUS = { pendiente: "Pendiente de pago", parcial: "Pagado parcialmente", pagado: "Pagado", sin_valor: "Sin valor contratado" };
  var CONDITION_LABELS = { contra_entrega: "Contra entrega", fecha: "En fecha acordada", otra: "Otra condición" };
  ACTIVITY_LABELS.terms_updated = "Condiciones comerciales actualizadas";
  function pct2(n) { return (Math.round((Number(n) || 0) * 100) / 100).toFixed(2).replace(".", ",") + "%"; }
  function conditionShort(f) {
    if (f.overdue) return "Vencido";
    if (f.condition === "fecha") return "Vence " + fmtDay(f.conditionDate);
    if (f.condition === "otra") return "Otra condición";
    return "Contra entrega";
  }
  function conditionLong(p) {
    if (p.condition === "fecha") return "En fecha acordada: " + fmtDay(p.conditionDate) + (p.overdue ? " (vencido)" : "");
    if (p.condition === "otra") return p.conditionNote || "Otra condición";
    return "Contra entrega del proyecto";
  }
  function finFacts(rows) {
    return '<dl class="cfin-facts">' + rows.map(function (r) {
      return "<div" + (r[2] ? ' class="' + r[2] + '"' : "") + "><dt>" + escapeHtml(r[0]) + "</dt><dd>" + r[1] + "</dd></div>";
    }).join("") + "</dl>";
  }
  function ensureFinMeta() {
    return finMeta ? Promise.resolve(finMeta) : finLoadMeta().then(function () { return finMeta; });
  }

  // Renders the financial summary of one deal into el.
  function renderClientFin(el, oppId, onChange) {
    el.innerHTML = '<p class="admin-empty">Cargando…</p>';
    Promise.all([api("/api/admin/finance?r=client&oppId=" + encodeURIComponent(oppId)), ensureFinMeta()]).then(function (out) {
      var res = out[0];
      if (!res.ok) { el.innerHTML = '<p class="admin-error-text">No se pudo cargar el resumen financiero.</p>'; return; }
      var p = res.data.profile;
      var canPay = finMeta && finMeta.permissions.ingresos;
      var t = p.terms;
      var known = p.contractKnown;
      var h = "";
      h += '<div class="cfin-head">' +
        '<div class="cfin-fig"><span>Valor contratado <em class="fin-tag fin-tag--contract">Contratado</em></span><b>' + (known ? escapeHtml(usd(p.contractUsdCents)) : "Sin valor") + "</b></div>" +
        '<div class="cfin-fig"><span>Total cobrado <em class="fin-tag fin-tag--real">Real</em></span><b class="is-pos">' + escapeHtml(usd(p.collectedUsdCents)) + "</b></div>" +
        '<div class="cfin-fig"><span>Saldo pendiente <em class="fin-tag">Por cobrar</em></span><b>' + escapeHtml(usd(p.balanceUsdCents)) + "</b></div>" +
        "</div>";
      if (known) {
        h += '<div class="cfin-progress"><div class="fin-progress fin-progress--lg" role="img" aria-label="' + pct2(p.paidPct) + ' pagado"><i style="width:' + Math.min(100, p.paidPct) + '%"></i></div>' +
          '<div class="cfin-progress__labels"><span><b>' + pct2(p.paidPct) + "</b> pagado</span><span><b>" + pct2(p.outstandingPct) + "</b> pendiente</span></div></div>";
      }
      h += '<div class="cfin-status"><span class="admin-pill fin-pill fin-pill--' + (p.status === "pagado" ? "pagado" : p.overdue ? "vencido" : "pendiente") + '">' + escapeHtml(CLIENT_PAY_STATUS[p.status] || p.status) + "</span>" +
        (p.balanceUsdCents > 0 ? '<span class="admin-hint">' + escapeHtml(p.overdue ? "Saldo vencido según la fecha acordada." : "Saldo " + conditionLong(p).charAt(0).toLowerCase() + conditionLong(p).slice(1) + ". No está vencido.") + "</span>" : "") +
        "</div>";
      if (t) {
        h += finFacts([
          ["Servicio", escapeHtml(t.service || "—")],
          ["Precio original", escapeHtml(usd(t.priceCents))],
          ["Descuento", t.discountCents ? escapeHtml("−" + usd(t.discountCents) + " (" + pct2(t.discountPct) + ")") : "Sin descuento"],
          ["Valor final contratado", "<b>" + escapeHtml(usd(t.finalCents)) + "</b>", "is-strong"],
          ["Anticipo acordado", t.downPaymentCents ? escapeHtml(usd(t.downPaymentCents)) : "Sin anticipo"],
          ["Anticipo recibido", escapeHtml(usd(p.downPaymentReceivedUsdCents))],
          ["Total de pagos recibidos", escapeHtml(usd(p.collectedUsdCents))],
          ["Saldo pendiente", escapeHtml(usd(p.balanceUsdCents))],
          ["Pago restante", escapeHtml(conditionLong(p))],
          ["Estado del pago", escapeHtml(CLIENT_PAY_STATUS[p.status] || p.status)],
        ]);
      } else {
        h += '<p class="fin-warn">Esta venta aún no tiene condiciones comerciales (precio, descuento, anticipo). ' + (canPay ? "Defínelas para ver el desglose completo." : "") + "</p>";
      }
      if (p.undatedPayments) h += '<p class="admin-hint">' + p.undatedPayments + (p.undatedPayments === 1 ? " pago tiene" : " pagos tienen") + " fecha por confirmar.</p>";
      if (canPay) {
        h += '<div class="admin-btn-row cfin-btns">' +
          (p.stage !== "perdido" ? '<button type="button" class="admin-btn" data-cfin="pay">Registrar pago</button>' : "") +
          '<button type="button" class="admin-btn admin-btn--ghost" data-cfin="terms">' + (t ? "Editar condiciones" : "Definir condiciones") + "</button></div>";
      }
      h += '<h4 class="cfin-h">Historial de pagos</h4>';
      if (!(p.payments || []).length) h += '<p class="admin-empty">Aún no hay pagos registrados.</p>';
      else {
        h += '<div class="admin-table-wrap"><table class="admin-table cfin-table"><thead><tr><th>Fecha</th><th>Tipo</th><th>Método</th><th class="fin-num">Monto</th><th></th></tr></thead><tbody>' +
          p.payments.map(function (x, i) {
            return '<tr class="' + (x.archived ? "is-archived" : "admin-row-click") + '" data-pay-idx="' + i + '">' +
              "<td>" + (x.date ? escapeHtml(fmtDay(x.date) + " " + x.date.slice(0, 4)) : '<span class="admin-hint">Por confirmar</span>') + "</td>" +
              "<td>" + escapeHtml(PAY_TYPES[x.type] || x.type) + "</td>" +
              "<td>" + escapeHtml(PAY_METHODS[x.method] || x.method) + "</td>" +
              '<td class="fin-num' + (x.type === "reembolso" ? " is-neg" : "") + '">' + escapeHtml((x.type === "reembolso" ? "−" : "") + usd(x.amountUsdCents)) + "</td>" +
              "<td>" + (x.archived ? '<span class="admin-pill fin-pill fin-pill--archivado">Anulado</span>' : "") + "</td></tr>";
          }).join("") + "</tbody></table></div>";
      }
      el.innerHTML = h;
      var refresh = function () { renderClientFin(el, oppId, onChange); if (onChange) onChange(); };
      var payBtn = el.querySelector('[data-cfin="pay"]');
      if (payBtn) payBtn.addEventListener("click", function () { openPayment(null, oppId, refresh, p); });
      var termBtn = el.querySelector('[data-cfin="terms"]');
      if (termBtn) termBtn.addEventListener("click", function () { openTerms(p, refresh); });
      Array.prototype.forEach.call(el.querySelectorAll("[data-pay-idx]"), function (tr) {
        tr.addEventListener("click", function () {
          var x = p.payments[Number(tr.getAttribute("data-pay-idx"))];
          openPayment(Object.assign({ client: p.client, history: [] }, x), null, refresh, p);
        });
      });
    });
  }

  var cprofModal = document.getElementById("cprof-modal-backdrop");
  var cprofCurrent = null;
  function openClientProfile(c, f) {
    cprofCurrent = { client: c, fin: f };
    document.getElementById("cprof-title").textContent = (c.businessName || c.clientId) + (f && f.clientNumber ? " · #" + f.clientNumber : "");
    document.getElementById("cprof-sub").textContent = [c.status === "delivered" ? "Cliente · proyecto entregado" : "Cliente activo", "Proyecto " + (PROJECT_STATUS_LABELS[c.status] || "En curso").toLowerCase(), (c.accounts || []).length + " cuenta(s) del portal"].join(" · ");
    document.getElementById("cprof-open-opp").hidden = !(f && f.oppId);
    var box = document.getElementById("cprof-fin");
    var fa = currentUser.finance && (currentUser.finance.ver || currentUser.finance.ingresos);
    if (!fa) box.innerHTML = '<p class="admin-hint">El resumen financiero solo es visible con acceso a Finanzas.</p>';
    else if (!f) box.innerHTML = '<p class="admin-hint">Este cliente aún no tiene una venta ganada vinculada. Vincúlala desde la oportunidad (onboarding) para ver su resumen financiero.</p>';
    else renderClientFin(box, f.oppId, loadClientDirectory);
    renderProjectComms(document.getElementById("cprof-comms"), c.clientId);
    show(cprofModal);
  }
  document.getElementById("cprof-open-project").addEventListener("click", function () {
    if (!cprofCurrent) return;
    hide(cprofModal);
    showPage("projects");
    openProject(cprofCurrent.client.clientId);
  });
  document.getElementById("cprof-open-opp").addEventListener("click", function () {
    if (!cprofCurrent || !cprofCurrent.fin) return;
    hide(cprofModal);
    openOpp(cprofCurrent.fin.oppId);
  });

  /* Commercial terms */
  var ftermModal = document.getElementById("fterm-modal-backdrop");
  var ftermCtx = null;
  function termInputCents(id) {
    var v = document.getElementById(id).value.trim().replace(/[,\s]/g, "");
    if (!v) return 0;
    return /^\d+(\.\d{1,2})?$/.test(v) ? Math.round(Number(v) * 100) : NaN;
  }
  function termsPreview() {
    var type = document.getElementById("fterm-dtype").value;
    document.getElementById("fterm-discount-label").textContent = type === "porcentaje" ? "Porcentaje de descuento" : "Monto del descuento";
    var cond = document.getElementById("fterm-condition").value;
    document.getElementById("fterm-date-wrap").hidden = cond !== "fecha";
    document.getElementById("fterm-note-wrap").hidden = cond !== "otra";
    var dRaw = document.getElementById("fterm-discount").value.trim().replace(",", ".");
    var r = window.MGFinanceCalc.commercialTerms({
      priceCents: termInputCents("fterm-price"),
      discountType: type,
      discountCents: type === "monto" ? termInputCents("fterm-discount") : 0,
      discountPct: type === "porcentaje" ? Number(dRaw || 0) : 0,
      downPaymentCents: termInputCents("fterm-down"),
    });
    var box = document.getElementById("fterm-preview");
    if (r.error) {
      box.innerHTML = '<p class="fin-warn">' + escapeHtml({ invalid_price: "Escribe el precio del servicio.", invalid_discount: "El descuento debe estar entre 0 y el precio.", invalid_down_payment: "El anticipo no puede ser mayor que el valor final." }[r.error] || "Revisa los montos.") + "</p>";
      return;
    }
    box.innerHTML = finFacts([
      ["Descuento", r.discountCents ? escapeHtml(usd(r.discountCents) + " · " + pct2(r.discountPct)) : "Sin descuento"],
      ["Valor final contratado", "<b>" + escapeHtml(usd(r.finalCents)) + "</b>", "is-strong"],
      ["Saldo después del anticipo", escapeHtml(usd(r.finalCents - r.downPaymentCents))],
    ]);
  }
  ["fterm-price", "fterm-discount", "fterm-down"].forEach(function (id) { document.getElementById(id).addEventListener("input", termsPreview); });
  ["fterm-dtype", "fterm-condition"].forEach(function (id) { document.getElementById(id).addEventListener("change", termsPreview); });
  function openTerms(p, after) {
    ftermCtx = { profile: p, after: after };
    var t = p.terms;
    var d = (finMeta && finMeta.commercialDefaults) || { service: "MARTIN GROW SYSTEM®", priceCents: 250000, condition: "contra_entrega" };
    hide(document.getElementById("fterm-error"));
    document.getElementById("fterm-title").textContent = "Condiciones comerciales · " + (p.client || p.title);
    document.getElementById("fterm-service").value = t ? t.service : d.service;
    document.getElementById("fterm-number").value = t && t.clientNumber ? t.clientNumber : "";
    document.getElementById("fterm-price").value = centsToInput(t ? t.priceCents : (p.contractUsdCents && p.contractUsdCents !== d.priceCents ? p.contractUsdCents : d.priceCents));
    document.getElementById("fterm-dtype").value = t ? t.discountType : "monto";
    document.getElementById("fterm-discount").value = t ? (t.discountType === "porcentaje" ? String(t.discountPct) : (t.discountCents ? centsToInput(t.discountCents) : "")) : "";
    document.getElementById("fterm-down").value = t && t.downPaymentCents ? centsToInput(t.downPaymentCents) : "";
    document.getElementById("fterm-condition").value = t ? t.condition : d.condition;
    document.getElementById("fterm-date").value = t && t.conditionDate ? t.conditionDate : "";
    document.getElementById("fterm-note").value = t && t.conditionNote ? t.conditionNote : "";
    termsPreview();
    show(ftermModal);
  }
  document.getElementById("fterm-form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var err = document.getElementById("fterm-error");
    hide(err);
    var p = ftermCtx.profile;
    var type = document.getElementById("fterm-dtype").value;
    var body = {
      oppId: p.oppId,
      version: p.version,
      service: document.getElementById("fterm-service").value,
      clientNumber: document.getElementById("fterm-number").value.trim(),
      price: document.getElementById("fterm-price").value.trim(),
      discountType: type,
      downPayment: document.getElementById("fterm-down").value.trim(),
      condition: document.getElementById("fterm-condition").value,
      conditionDate: document.getElementById("fterm-date").value,
      conditionNote: document.getElementById("fterm-note").value,
    };
    if (type === "porcentaje") body.discountPct = document.getElementById("fterm-discount").value.trim().replace(",", ".");
    else body.discount = document.getElementById("fterm-discount").value.trim();
    var btn = document.getElementById("fterm-save");
    btn.disabled = true;
    api("/api/admin/finance?r=terms", { method: "PATCH", body: JSON.stringify(body) }).then(function (res) {
      btn.disabled = false;
      if (!res.ok) {
        var e = res.data && res.data.error;
        err.textContent = e === "below_collected" ? "El valor final no puede ser menor que lo ya cobrado (" + usd(res.data.collectedUsdCents) + ")." : finErr(res);
        show(err);
        return;
      }
      hide(ftermModal);
      toast("Condiciones guardadas.", "success");
      if (ftermCtx.after) ftermCtx.after();
    });
  });
  document.getElementById("clientdir-search").addEventListener("input", renderClientDirectory);

  checkSession();
})();
