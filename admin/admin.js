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
        currentUser = res.data;
        hide(viewLogin);
        enterDashboard();
      });
  });

  document.getElementById("logout-btn").addEventListener("click", function () {
    api("/api/admin/logout", { method: "POST" }).then(function () {
      window.location.reload();
    });
  });

  /* ----------------------------- Dashboard shell ----------------------- */
  function enterDashboard() {
    document.getElementById("current-user-username").textContent = currentUser.username;
    document.getElementById("current-user-role").textContent = currentUser.role === "owner" ? "Owner" : "Manager";
    if (currentUser.role === "owner") {
      show(document.getElementById("nav-users-btn"));
    }
    show(viewDashboard);
    loadMetrics();
    loadLeads();
  }

  var tabButtons = Array.prototype.slice.call(document.querySelectorAll("[data-view-tab]"));
  tabButtons.forEach(function (btn) {
    btn.addEventListener("click", function () {
      var tab = btn.getAttribute("data-view-tab");
      tabButtons.forEach(function (b) { b.classList.toggle("is-active", b === btn); });
      hide(document.getElementById("view-leads"));
      hide(document.getElementById("view-calendar"));
      hide(document.getElementById("view-users"));
      show(document.getElementById("view-" + tab));
      if (tab === "users") loadUsers();
      if (tab === "calendar") initCalendarTab();
    });
  });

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
          '<div class="admin-user-row__meta">' + escapeHtml(u.username) +
          '<small>' + (u.role === "owner" ? "Owner" : "Manager") + (u.disabled ? " · Deshabilitado" : "") + "</small></div>";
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
    api("/api/admin/users", { method: "POST", body: JSON.stringify({ username: username, password: password }) })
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
  var passwordModal = document.getElementById("password-modal-backdrop");
  var changePasswordForm = document.getElementById("change-password-form");
  var changePasswordError = document.getElementById("change-password-error");
  var changePasswordSuccess = document.getElementById("change-password-success");

  document.getElementById("change-password-btn").addEventListener("click", function () {
    changePasswordForm.reset();
    hide(changePasswordError);
    hide(changePasswordSuccess);
    show(passwordModal);
  });
  document.getElementById("password-modal-close").addEventListener("click", function () { hide(passwordModal); });
  passwordModal.addEventListener("click", function (e) {
    if (e.target === passwordModal) hide(passwordModal);
  });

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
      if (ev.leadId) {
        openLead(ev.leadId);
      } else {
        openMeetingDetail(ev);
      }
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
    show(meetingModal);
  }
  document.getElementById("meeting-modal-close").addEventListener("click", function () { hide(meetingModal); });
  meetingModal.addEventListener("click", function (e) {
    if (e.target === meetingModal) hide(meetingModal);
  });

  checkSession();
})();
