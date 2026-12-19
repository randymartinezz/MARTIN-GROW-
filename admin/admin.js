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
    return fetch(path, options).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        return { ok: r.ok, status: r.status, data: data };
      });
    });
  }

  function show(el) { if (el) el.hidden = false; }
  function hide(el) { if (el) el.hidden = true; }

  /* ------------------------------- Auth ------------------------------- */
  function checkSession() {
    api("/api/admin/me").then(function (res) {
      hide(viewLoading);
      if (res.ok) {
        hide(viewLogin);
        currentUser = res.data;
        enterDashboard();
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
    tasks: "Seguimientos", clients: "Clientes", projects: "Proyectos", settings: "Configuración",
  };
  var SETTINGS_TABS = ["profile", "team", "company", "integrations", "notifications", "security"];
  var currentPage = null;
  var sidebar = document.getElementById("mg-sidebar");
  var scrim = document.getElementById("mg-scrim");
  var menuOpenBtn = document.getElementById("mg-menu-open");
  var userMenu = document.getElementById("user-menu");
  var userMenuBtn = document.getElementById("user-menu-btn");

  function allowed(el) {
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
  }
  menuOpenBtn.addEventListener("click", function () { setDrawer(true); });
  scrim.addEventListener("click", function () { setDrawer(false); });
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
    document.title = "MARTIN GROW® — " + (PAGE_LABELS[page] || "Panel");
    if (page === "overview" || page === "calendar") placeCalendar(page);
    if (page === "overview") {
      loadOverview();
      if (currentUser.role !== "sales") loadMetrics();
    }
    if (page === "leads") loadLeads();
    if (page === "contacts") loadContacts();
    if (page === "pipeline") loadPipeline();
    if (page === "tasks") loadTasks();
    if (page === "projects") loadClients();
    if (page === "clients") loadClientDirectory();
    if (page === "settings") showSettings(sub);
    var hash = "#/" + page + (page === "settings" ? "/" + currentSettingsTab : "");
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

  function enterDashboard() {
    renderCurrentUser();
    Array.prototype.slice.call(document.querySelectorAll("[data-roles]")).forEach(function (el) {
      el.hidden = !allowed(el);
    });
    show(viewDashboard);
    if (currentUser.role === "sales") {
      // Sales reps work only in the CRM (their own deals and contacts);
      // lead metrics and the calendar stay with owner/manager, and the
      // server enforces the same split.
      hide(document.getElementById("lead-metrics"));
      hide(document.getElementById("view-calendar"));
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
        "<td><span class=\"admin-pill admin-pill--" + (lead.bookingStatus === "confirmed" ? "confirmed" : "pending") + "\">" +
          (lead.bookingStatus === "confirmed" ? "Agendado" : "Sin agendar") + "</span></td>" +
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
    owner_changed: "Responsable cambiado",
    contact_updated: "Datos del contacto actualizados",
    sales_status: "Estado de venta cambiado",
    lead_notes_edited: "Notas internas del prospecto editadas",
    booking_confirmed: "Cita confirmada en Calendly",
    duplicate_dismissed: "Marcado como persona distinta",
  };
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
      if (a.type === "sales_status") text += ": " + (SALES_LABELS[d.from] || d.from) + " → " + (SALES_LABELS[d.to] || d.to);
      if (a.type === "contact_updated" && d.fields) text += " (" + d.fields.map(function (f) { return FIELD_LABELS[f] || f; }).join(", ") + ")";
      li.innerHTML = escapeHtml(text) +
        (a.type === "note" ? '<div class="admin-crm-note">' + escapeHtml(d.text || "") + "</div>" : "") +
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
        : "Sin cita";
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
  var OPP_FIELD_LABELS = { title: "título", value: "valor", currency: "moneda", expectedCloseDate: "cierre esperado", lastContactAt: "último contacto", nextFollowUpAt: "próximo seguimiento", lostReason: "motivo de pérdida" };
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
    if (a.type === "stage_changed") text += ": " + (STAGE_LABELS[d.from] || d.from) + " → " + (STAGE_LABELS[d.to] || d.to);
    if (a.type === "opp_owner_changed" || a.type === "owner_changed") text += ": " + (d.from || "sin asignar") + " → " + (d.to || "sin asignar");
    if (a.type === "opp_updated" && d.fields) text += " (" + d.fields.map(function (f) { return OPP_FIELD_LABELS[f] || f; }).join(", ") + ")";
    if (a.type === "opp_created" && d.title) text += ": " + d.title;
    return text;
  }

  /* Overview on the main dashboard */
  function loadOverview() {
    api("/api/admin/crm?r=overview").then(function (res) {
      if (!res.ok) { hide(document.getElementById("crm-overview")); return; }
      var s = res.data.summary;
      document.getElementById("crm-overview-scope").textContent = res.data.scope === "mine" ? "(mis oportunidades)" : "";
      document.getElementById("crm-kpi-active").textContent = s.activeLeads;
      document.getElementById("crm-kpi-open").textContent = s.openOpportunities;
      document.getElementById("crm-kpi-won").textContent = s.won;
      document.getElementById("crm-kpi-lost").textContent = s.lost;
      document.getElementById("crm-kpi-followups").textContent = s.overdueFollowUps;
      document.getElementById("crm-kpi-tasks").textContent = res.data.tasks ? res.data.tasks.overdue : "—";
      var max = 1;
      STAGES.forEach(function (st) { max = Math.max(max, s.stages[st].count); });
      var bar = document.getElementById("crm-stage-summary");
      bar.innerHTML = "";
      STAGES.forEach(function (st) {
        var b = s.stages[st];
        var row = document.createElement("div");
        row.className = "admin-crm-stagebar__row admin-crm-stagebar__row--" + st;
        var meta = b.count + (b.valued ? " · " + totalsText(b.totals) + (b.valued < b.count ? " (" + b.valued + " con valor)" : "") : "");
        row.innerHTML = "<span>" + STAGE_LABELS[st] + '</span><span class="admin-crm-stagebar__track"><span class="admin-crm-stagebar__fill" style="width:' +
          Math.round((b.count / max) * 100) + '%"></span></span><span class="admin-crm-stagebar__meta">' + escapeHtml(meta) + "</span>";
        bar.appendChild(row);
      });
      var ol = document.getElementById("crm-recent-activity");
      ol.innerHTML = "";
      (res.data.activity || []).forEach(function (a) {
        var li = document.createElement("li");
        li.innerHTML = "<strong>" + escapeHtml(a.contactName || "Contacto") + "</strong> · " + escapeHtml(activityText(a)) +
          "<small>" + escapeHtml(fmtDateTime(a.at)) + " · " + escapeHtml(a.by || "sistema") + "</small>";
        li.style.cursor = "pointer";
        li.addEventListener("click", function () { openContact(a.contactId); });
        ol.appendChild(li);
      });
      if (!(res.data.activity || []).length) ol.innerHTML = "<li>Sin actividad todavía.</li>";
    });
  }

  /* Board */
  function loadPipeline() {
    ensureOwners();
    api("/api/admin/crm?r=pipeline").then(function (res) {
      if (!res.ok) return;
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
    var visible = allOpps.filter(function (o) {
      if (owner === "__me" && o.owner !== currentUser.username) return false;
      if (owner === "__none" && o.owner) return false;
      if (q) {
        var c = o.contact || {};
        var hay = [o.title, c.name, c.company, c.email, o.owner].join(" ").toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
    pipelineBoard.innerHTML = "";
    STAGES.forEach(function (st) {
      if (onlyStage && st !== onlyStage) return;
      var items = visible.filter(function (o) { return o.stage === st; });
      var totals = {};
      items.forEach(function (o) { if (typeof o.value === "number") totals[o.currency] = (totals[o.currency] || 0) + o.value; });
      var col = document.createElement("div");
      col.className = "admin-kanban__col";
      col.dataset.stage = st;
      col.innerHTML = '<div class="admin-kanban__head"><span class="admin-kanban__title">' + STAGE_LABELS[st] +
        '</span><span class="admin-kanban__meta">' + items.length + (Object.keys(totals).length ? " · " + escapeHtml(totalsText(totals)) : "") + "</span></div>";
      items.forEach(function (o) { col.appendChild(oppCard(o)); });
      col.addEventListener("dragover", function (e) { e.preventDefault(); col.classList.add("is-drop"); });
      col.addEventListener("dragleave", function () { col.classList.remove("is-drop"); });
      col.addEventListener("drop", function (e) {
        e.preventDefault();
        col.classList.remove("is-drop");
        var id = e.dataTransfer.getData("text/plain");
        var opp = allOpps.find(function (x) { return x.id === id; });
        if (opp && opp.stage !== st) changeStage(opp, st);
      });
      pipelineBoard.appendChild(col);
    });
    document.getElementById("pipeline-empty").hidden = visible.length > 0;
  }

  function oppCard(o) {
    var c = o.contact || {};
    var card = document.createElement("div");
    card.className = "admin-kanban__card";
    card.draggable = true;
    card.innerHTML =
      '<div class="admin-kanban__name">' + escapeHtml(c.name || o.title) + "</div>" +
      '<div class="admin-kanban__sub">' + escapeHtml(c.company || o.title || "") + "</div>" +
      '<div class="admin-kanban__row"><span>' + escapeHtml(money(o.value, o.currency) || "Sin valor") + "</span><span>" + escapeHtml(o.owner || "Sin asignar") + "</span></div>" +
      (o.nextFollowUpAt ? '<div class="admin-kanban__row"><span class="' + dueClass(o.nextFollowUpAt).trim() + '">Seguimiento: ' + escapeHtml(fmtDay(o.nextFollowUpAt)) + "</span></div>" : "");
    var sel = document.createElement("select");
    sel.setAttribute("aria-label", "Cambiar etapa");
    sel.innerHTML = STAGES.map(function (s) { return '<option value="' + s + '">' + STAGE_LABELS[s] + "</option>"; }).join("");
    sel.value = o.stage;
    sel.addEventListener("click", function (e) { e.stopPropagation(); });
    sel.addEventListener("change", function () { changeStage(o, sel.value); });
    card.appendChild(sel);
    card.addEventListener("dragstart", function (e) {
      e.dataTransfer.setData("text/plain", o.id);
      card.classList.add("is-dragging");
    });
    card.addEventListener("dragend", function () { card.classList.remove("is-dragging"); });
    card.addEventListener("click", function () { openOpp(o.id); });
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
    api("/api/admin/crm?r=opp", { method: "PATCH", body: JSON.stringify(Object.assign({ id: o.id, version: o.version }, fields)) }).then(function (res) {
      if (!res.ok) window.alert(oppErrorText(res.data && res.data.error));
      loadPipeline();
      loadOverview();
    });
  }

  pipelineSearch.addEventListener("input", renderPipeline);
  pipelineOwner.addEventListener("change", renderPipeline);
  pipelineStageMobile.addEventListener("change", renderPipeline);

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
        }
        usersList.appendChild(row);
      });
    });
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

    api("/api/admin/calendar?start=" + encodeURIComponent(win.start.toISOString()) + "&end=" + encodeURIComponent(win.end.toISOString()))
      .then(function (res) {
        calGridEvents = res.ok ? (res.data.events || []) : [];
        if (calMode === "month") renderMonthGrid(win);
        else renderWeekView(win);
      });
  }

  function loadUpcoming() {
    var start = new Date();
    var end = addDays(start, 120);
    api("/api/admin/calendar?start=" + encodeURIComponent(start.toISOString()) + "&end=" + encodeURIComponent(end.toISOString()))
      .then(function (res) {
        if (!res.ok) return;
        calUpcomingEvents = (res.data.events || [])
          .filter(function (ev) { return ev.status === "active"; })
          .sort(function (a, b) { return new Date(a.startTime) - new Date(b.startTime); })
          .slice(0, 25);
        if (!calShowingDayKey) renderUpcomingList(calUpcomingEvents, "Próximas reuniones");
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
    var byDay = eventsByDay(calGridEvents);
    var today = dateKey(new Date());
    var cursor = new Date(win.start);
    while (cursor < win.end) {
      (function (day) {
        var k = dateKey(day);
        var dayEvents = byDay[k] || [];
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
          var dots = document.createElement("div");
          dots.className = "admin-calendar-day__dots";
          dayEvents.slice(0, 5).forEach(function (ev) {
            var dot = document.createElement("span");
            dot.className = "admin-calendar-dot" + (ev.status === "canceled" ? " is-canceled" : "");
            dots.appendChild(dot);
          });
          cell.appendChild(dots);
        }
        cell.addEventListener("click", function () { showDayMeetings(k, dayEvents, day); });
        grid.appendChild(cell);
      })(new Date(cursor));
      cursor = addDays(cursor, 1);
    }
  }

  function renderWeekView(win) {
    var wrap = document.getElementById("cal-week-view");
    wrap.innerHTML = "";
    var byDay = eventsByDay(calGridEvents);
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

  function showDayMeetings(k, dayEvents, day) {
    calShowingDayKey = k;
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
        renderMonthGrid(calendarWindow());
        renderUpcomingList(calUpcomingEvents, "Próximas reuniones");
      });
      list.appendChild(resetBtn);
    }
    events.forEach(function (ev) { list.appendChild(meetingRow(ev)); });
    emptyEl.hidden = events.length > 0;
  }

  function meetingRow(ev) {
    var row = document.createElement("div");
    row.className = "admin-meeting-row";
    var time = document.createElement("div");
    time.className = "admin-meeting-row__time";
    time.textContent = fmtTime(ev.startTime);
    row.appendChild(time);

    var main = document.createElement("div");
    main.className = "admin-meeting-row__main";
    var name = document.createElement("div");
    name.className = "admin-meeting-row__name";
    name.textContent = ev.company || ev.inviteeName || ev.eventName || "Reunión";
    main.appendChild(name);
    var sub = document.createElement("div");
    sub.className = "admin-meeting-row__sub";
    sub.textContent = ev.inviteeName || "";
    main.appendChild(sub);
    if (ev.meetUrl) {
      var meet = document.createElement("div");
      meet.className = "admin-meeting-row__meet";
      meet.textContent = "Google Meet ↗";
      main.appendChild(meet);
    }
    row.appendChild(main);

    var pill = document.createElement("span");
    pill.className = "admin-pill admin-pill--" + (ev.status === "canceled" ? "canceled" : "active");
    pill.textContent = ev.status === "canceled" ? "Cancelada" : "Confirmada";
    row.appendChild(pill);

    row.addEventListener("click", function () {
      openMeetingDetail(ev);
    });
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
    if (ev.leadId) {
      var lb = document.createElement("button");
      lb.type = "button"; lb.className = "admin-btn admin-btn--ghost admin-btn--xs"; lb.textContent = "Abrir prospecto";
      lb.addEventListener("click", function () { hide(meetingModal); openLead(ev.leadId); });
      actions.appendChild(lb);
    }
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
      statusRow("Calendly: reuniones", !!i.calendlyApi, "Lee las reuniones para el Calendario y los perfiles de contacto.") +
      statusRow("Calendly: confirmación de citas", !!i.calendlyWebhook, "Marca la cita como confirmada cuando alguien reserva.") +
      statusRow("Google Calendar", !!i.calendlyApi, "Disponibilidad gestionada a través de Calendly; el panel no se conecta directamente.") +
      statusRow("Email de avisos", !!i.leadEmail, "Envía un aviso al equipo por cada nueva solicitud.");
  }
  function renderNotifications() {
    var i = currentUser.integrations || {};
    var staff = currentUser.role !== "sales";
    document.getElementById("notifications-list").innerHTML =
      (staff ? statusRow("Nueva solicitud del formulario", !!i.leadEmail, "Email al buzón del equipo configurado en Vercel.") : "") +
      statusRow("Seguimientos vencidos", true, "Se muestran en Resumen y en Seguimientos (dentro del panel, sin email).") +
      statusRow("Próximo contacto vencido", true, "Se muestra en Resumen a partir de las fechas del Pipeline.");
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
    rows.forEach(function (c) {
      var tr = document.createElement("tr");
      tr.className = "admin-row-click";
      var accounts = (c.accounts || []).length ? (c.accounts || []).map(escapeHtml).join(", ") : '<span class="admin-hint">Sin cuenta</span>';
      tr.innerHTML =
        "<td><strong>" + escapeHtml(c.businessName || c.clientId) + '</strong><br><small class="admin-hint">' + escapeHtml(c.clientId) + "</small></td>" +
        "<td>" + accounts + "</td>" +
        "<td>" + (c.fromCrm ? '<span class="admin-crm-tag" style="margin:0;">CRM</span>' : "Manual") + "</td>" +
        "<td>" + escapeHtml(PHASE_LABELS[c.phase] || "—") + "</td>" +
        "<td>" + escapeHtml([c.startDate, c.deliveryDate].filter(Boolean).join(" → ") || "—") + "</td>";
      tr.addEventListener("click", function () {
        showPage("projects");
        openProject(c.clientId);
      });
      tbody.appendChild(tr);
    });
  }
  function loadClientDirectory() {
    api("/api/admin/clients").then(function (res) {
      if (!res.ok) return;
      clientDirectory = res.data.clients || [];
      renderClientDirectory();
    });
  }
  document.getElementById("clientdir-search").addEventListener("input", renderClientDirectory);

  checkSession();
})();
