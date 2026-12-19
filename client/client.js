(function () {
  "use strict";

  var viewLoading = document.getElementById("view-loading");
  var viewLogin = document.getElementById("view-login");
  var viewDashboard = document.getElementById("view-dashboard");

  function api(path, options) {
    options = options || {};
    options.headers = Object.assign({ "Content-Type": "application/json" }, options.headers || {});
    options.credentials = "same-origin";
    return fetch(path, options).then(function (r) {
      return r
        .json()
        .catch(function () {
          return {};
        })
        .then(function (data) {
          return { ok: r.ok, status: r.status, data: data };
        });
    });
  }

  function show(el) {
    if (el) el.hidden = false;
  }
  function hide(el) {
    if (el) el.hidden = true;
  }
  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  /* ------------------------------- Auth ------------------------------- */
  function checkSession() {
    api("/api/client/me").then(function (res) {
      hide(viewLoading);
      if (res.ok) {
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
    api("/api/client/login", { method: "POST", body: JSON.stringify({ username: username, password: password }) }).then(function (res) {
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
      enterDashboard();
    });
  });

  document.getElementById("logout-btn").addEventListener("click", function () {
    api("/api/client/logout", { method: "POST" }).then(function () {
      window.location.reload();
    });
  });

  /* ----------------------------- Dashboard ------------------------- */
  var STATUS_LABELS = { in_progress: "En curso", paused: "En pausa", delivered: "Entregado" };
  var MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

  function enterDashboard() {
    show(viewDashboard);
    loadProject();
  }

  function loadProject() {
    var errEl = document.getElementById("project-error");
    api("/api/client/project").then(function (res) {
      if (res.status === 401) {
        window.location.reload();
        return;
      }
      if (!res.ok || !res.data || !res.data.project) {
        errEl.textContent = "No pudimos cargar tu proyecto en este momento. Intenta de nuevo en unos minutos.";
        show(errEl);
        return;
      }
      hide(errEl);
      renderProject(res.data.project);
    });
  }

  function setText(id, text) {
    document.getElementById(id).textContent = text;
  }

  // Dates are calendar dates (YYYY-MM-DD) — format without a timezone
  // shift so "2027-01-01" never renders as Dec 31.
  function fmtDate(iso, withYear) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "—";
    var parts = iso.split("-");
    return Number(parts[2]) + " " + MONTHS[Number(parts[1]) - 1] + (withYear ? " " + parts[0] : "");
  }

  function addDays(iso, n) {
    var d = new Date(iso + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }

  function dayOf(p, iso) {
    if (!p.startDate || !iso) return null;
    var dates = (p.metrics && p.metrics.dayDates) || [];
    var n = -1;
    for (var i = 0; i < dates.length; i++) if (dates[i] && dates[i] <= iso) n = i;
    if (dates.length) return n;
    return Math.round((Date.parse(iso + "T00:00:00Z") - Date.parse(p.startDate + "T00:00:00Z")) / 86400000) + 1;
  }

  function renderProject(p) {
    var m = p.metrics || {};
    setText("business-name", p.businessName || "—");
    var logo = document.getElementById("client-logo");
    var title = document.getElementById("business-name");
    if (p.logoUrl) {
      logo.src = p.logoUrl;
      logo.alt = p.businessName || "";
      logo.hidden = false;
      // Name stays in the h1 for screen readers; the logo carries it visually.
      title.classList.add("client-visually-hidden");
    } else {
      logo.hidden = true;
      title.classList.remove("client-visually-hidden");
    }
    setText("project-name", p.projectName || "Proyecto");
    // "Trabajando" (with the breathing dot) only while the project is in
    // progress and inside its own calendar; otherwise a plain, static label.
    var statusEl = document.getElementById("project-status");
    var status = p.status || "in_progress";
    var working = status === "in_progress" && m.calendarState === "active";
    var statusText = working
      ? "Trabajando"
      : status === "in_progress" && m.calendarState === "not_started"
        ? "Por iniciar"
        : STATUS_LABELS[status] || "En curso";
    setText("project-status-text", statusText);
    statusEl.className = "client-status client-status--" + status + (working ? " is-working" : "");

    var pct = Math.max(0, Math.min(100, Number(m.verifiedProgressPercent) || 0));
    setText("progress-pct", pct + "%");
    document.getElementById("progress-bar").style.width = pct + "%";
    var wrap = document.getElementById("progress-bar-wrap");
    wrap.setAttribute("aria-valuenow", String(pct));
    wrap.setAttribute("aria-valuetext", pct + "% verificado");

    renderApprovals(p.pendingApprovals || []);
    renderTimeline(p, m);
    setText("current-activity", p.currentActivity || "Sin actividad registrada.");
    setText("next-steps", p.nextSteps || "Sin próximos pasos registrados.");
    renderCompleted(p.milestones || []);
    renderUpdates(p, p.dailyUpdates || []);
  }

  var WEEKDAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
  var timelineState = { p: null, m: null, selected: null };

  function pad2(n) {
    return (n < 10 ? "0" : "") + n;
  }

  function weekday(iso) {
    return WEEKDAYS[new Date(iso + "T00:00:00Z").getUTCDay()];
  }

  function phaseForDay(p, d) {
    var found = null;
    (p.phases || []).forEach(function (ph) {
      if (ph.startDay != null && ph.endDay != null && d >= ph.startDay && d <= ph.endDay) found = ph;
    });
    return found;
  }

  // "past" | "today" | "future", relative to the project's own calendar.
  function dayState(m, d) {
    if (m.calendarState === "past_deadline") return "past";
    if (m.calendarState === "not_started") return "future";
    if (m.calendarDay == null) return "future";
    if (d < m.calendarDay) return "past";
    if (d === m.calendarDay) return "today";
    return "future";
  }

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
    internal: "Operación interna",
    delivery: "Entrega",
  };

  function dayRecord(p, d) {
    var found = null;
    (p.days || []).forEach(function (x) { if (x.day === d) found = x; });
    return found;
  }

  function renderTimeline(p, m) {
    var el = document.getElementById("timeline");
    var phasesEl = document.getElementById("timeline-phases");
    var total = m.totalDays;
    if (!total || total < 1 || !p.startDate) {
      el.innerHTML = '<p class="client-empty">Fechas del proyecto por definir.</p>';
      phasesEl.innerHTML = "";
      return;
    }
    timelineState.p = p;
    timelineState.m = m;
    setText("timeline-total", String(total));
    // Board bindings from the API: currentDay, completedDays, documentedDays, launchDay.
    var launchDay = m.launchDay || total;
    var currentDay = m.currentDay != null ? m.currentDay : null;
    var completed = {};
    (m.completedDays || []).forEach(function (d) { completed[d] = true; });
    (m.documentedDays || m.documentedDates || []).forEach(function (d) { completed[d] = true; });

    var cells = [];
    for (var d = 1; d <= total; d++) {
      var iso = dateOfDay(p, m, d);
      var when = dayState(m, d);
      var rec = dayRecord(p, d);
      // Future days arrive from the server already locked (title only);
      // they open on their own date in the project's timezone.
      var locked = when === "future" || !!(rec && rec.locked);
      var isToday = currentDay === d;
      var isDone = !isToday && when === "past" && completed[d];
      var cls = "client-day";
      if (isToday) cls += " is-today";
      else if (isDone) cls += " is-complete";
      else if (when === "past") cls += " is-elapsed";
      if (isToday && completed[d]) cls += " is-documented";
      if (d === launchDay) cls += " is-launch";
      if (locked) cls += " is-locked";
      var label =
        "Día " + d + " de " + total + ", " + weekday(iso) + " " + fmtDate(iso, false) +
        (rec && rec.title ? ", " + rec.title : "") +
        (isToday ? ", hoy, en ejecución" : isDone ? ", completado" : when === "past" ? ", transcurrido" : ", bloqueado hasta su fecha") +
        (d === launchDay ? ", día de lanzamiento" : "");
      cells.push(
        '<button type="button" class="' + cls + '" data-day="' + d + '" aria-pressed="false"' + (locked ? ' aria-disabled="true" tabindex="-1"' : "") + ' aria-label="' + escapeHtml(label) + '" title="' + escapeHtml(label) + '">' +
        '<span class="client-day__bar" aria-hidden="true">' +
        (d === launchDay ? '<span class="client-day__star">★</span>' : "") +
        (locked ? LOCK_SVG : "") +
        "</span>" +
        '<span class="client-day__num" aria-hidden="true">' + d + "</span>" +
        "</button>"
      );
    }
    el.style.setProperty("--cols", String(Math.min(7, total)));
    el.innerHTML = cells.join("");

    // Phase labels sit in one row under both rows of days, sized by how many days each covers.
    var phases = p.phases || [];
    var hasRanges = phases.length && phases.every(function (ph) { return ph.startDay != null && ph.endDay != null; });
    if (!hasRanges) {
      phasesEl.innerHTML = "";
    } else {
      phasesEl.style.setProperty("--days", String(total));
      phasesEl.innerHTML = phases
        .map(function (ph) {
          var from = Math.max(1, ph.startDay);
          var to = Math.min(total, ph.endDay);
          if (to < from) return "";
          return (
            '<div class="client-tphase' + (ph.key === p.phase ? " is-current" : "") + '" data-phase="' + escapeHtml(ph.key) + '" style="grid-column:' + from + " / " + (to + 1) + '">' +
            escapeHtml(ph.label) +
            "</div>"
          );
        })
        .join("");
    }

    var initial = timelineState.selected;
    if (initial == null || initial < 1 || initial > total || isLockedDay(initial)) {
      initial = m.calendarState === "past_deadline" ? total : m.calendarState === "active" ? Math.max(1, m.calendarDay) : null;
    }
    if (initial == null || isLockedDay(initial)) {
      timelineState.selected = null;
      document.getElementById("day-panel").innerHTML =
        '<p class="client-empty client-daypanel__empty">Tu plan comienza el ' + escapeHtml(fmtDate(dateOfDay(p, m, 1), true)) + ". Cada día se abre en su fecha.</p>";
      return;
    }
    selectDay(initial);
  }

  var LOCK_SVG =
    '<svg class="client-day__lock" viewBox="0 0 12 14" width="9" height="10" aria-hidden="true" focusable="false">' +
    '<path d="M3.5 6V4.5a2.5 2.5 0 0 1 5 0V6" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>' +
    '<rect x="1.5" y="6" width="9" height="7" rx="1.6" fill="currentColor"/></svg>';

  function dateOfDay(p, m, d) {
    return (m && m.dayDates && m.dayDates[d]) || addDays(p.startDate, d - 1);
  }

  function isLockedDay(d) {
    var m = timelineState.m;
    var rec = dayRecord(timelineState.p, d);
    return dayState(m, d) === "future" || !!(rec && rec.locked);
  }

  function selectDay(d) {
    if (isLockedDay(d)) return;
    timelineState.selected = d;
    var buttons = document.querySelectorAll("#timeline .client-day");
    Array.prototype.forEach.call(buttons, function (b) {
      var on = Number(b.getAttribute("data-day")) === d;
      b.classList.toggle("is-selected", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
    renderDayPanel(d);
  }

  document.getElementById("timeline").addEventListener("click", function (e) {
    var btn = e.target.closest(".client-day");
    if (btn) selectDay(Number(btn.getAttribute("data-day")));
  });

  function panelList(title, items, cls) {
    if (!items.length) return "";
    return (
      '<div class="client-daypanel__group' + (cls ? " " + cls : "") + '">' +
      '<div class="client-daypanel__label">' + title + "</div>" +
      '<ul class="client-daypanel__list">' + items.join("") + "</ul>" +
      "</div>"
    );
  }

  function statusPill(status, extra) {
    return '<span class="client-pill client-pill--st client-pill--st-' + status + (extra ? " " + extra : "") + '">' + DAY_STATUS_LABELS[status] + "</span>";
  }

  function renderDayPanel(d) {
    var p = timelineState.p;
    var m = timelineState.m;
    var el = document.getElementById("day-panel");
    if (!p || !m) return;
    var iso = dateOfDay(p, m, d);
    var when = d === 0 ? (m.calendarState === "not_started" ? "future" : m.calendarDay === 0 ? "today" : "past") : dayState(m, d);
    var rec = dayRecord(p, d) || { title: "", summary: "", status: "scheduled", activities: [] };
    var ph = phaseForDay(p, d);

    var activities = (rec.activities || []).map(function (a) {
      return (
        '<li class="client-activity">' +
        '<div class="client-activity__top"><span class="client-activity__cat">' + escapeHtml(CATEGORY_LABELS[a.category] || a.category) + "</span>" +
        (when === "future" ? "" : statusPill(a.status, "client-pill--sm")) + "</div>" +
        '<div class="client-activity__text">' + escapeHtml(a.text) + "</div>" +
        "</li>"
      );
    });

    var approvals = (p.pendingApprovals || []).filter(function (a) {
      return (when === "today" && a.status === "pending") || a.requestedAt === iso || a.decidedAt === iso;
    }).map(function (a) {
      var what = a.status === "pending"
        ? (a.requestedAt === iso ? "Solicitada este día · pendiente" : "Pendiente de tu aprobación")
        : a.decidedAt === iso ? (a.status === "approved" ? "Aprobada este día" : "Rechazada este día") : "Solicitada este día";
      return "<li><strong>" + escapeHtml(a.title) + "</strong><span>" + what + "</span></li>";
    });
    var updates = (p.dailyUpdates || []).filter(function (u) { return u.date === iso; }).map(function (u) {
      return "<li><strong>" + escapeHtml(u.title || u.summary) + "</strong>" + (u.title && u.summary ? "<span>" + escapeHtml(u.summary) + "</span>" : "") + "</li>";
    });
    var completed = (p.milestones || []).filter(function (ms) { return ms.status === "done" && ms.completedAt === iso; }).map(function (ms) {
      return "<li><strong>" + escapeHtml(ms.title) + "</strong><span>Hito aprobado y verificado</span></li>";
    });

    var body = "";
    if (rec.title || rec.summary) {
      body += '<div class="client-daypanel__intro">' +
        (rec.title ? '<div class="client-daypanel__daytitle">' + escapeHtml(rec.title) + "</div>" : "") +
        (rec.summary ? '<p class="client-daypanel__plan">' + escapeHtml(rec.summary) + "</p>" : "") +
        "</div>";
    }
    if (activities.length) {
      body += '<div class="client-daypanel__group' + (when === "future" ? " is-scheduled" : "") + '">' +
        '<div class="client-daypanel__label">' + (when === "future" ? "Actividades programadas" : "Actividades del día") + "</div>" +
        '<ul class="client-activities">' + activities.join("") + "</ul>" +
        (when === "future" ? '<p class="client-daypanel__note">Planificado, no completado. Se marca como hecho solo cuando está aprobado y verificado.</p>' : "") +
        "</div>";
    }
    body += panelList("Aprobaciones", approvals, "is-approval");
    if (when !== "future") {
      body += panelList("Avance publicado", updates);
      body += panelList("Hitos completados", completed, "is-done");
    }
    if (!body) {
      body = p.roadmapReady === false
        ? '<p class="client-empty client-daypanel__empty">Tu hoja de ruta de 14 días está en preparación. Aparecerá aquí en cuanto la aprobemos.</p>'
        : '<p class="client-empty client-daypanel__empty">No hay actividad registrada para este día.</p>';
    }

    var title = d === 0 ? "Preparación" : "Día " + pad2(d) + (d === m.totalDays ? " · Entrega" : "");
    el.innerHTML =
      '<div class="client-daypanel__inner st-' + rec.status + '">' +
      '<div class="client-daypanel__head">' +
      "<div>" +
      '<div class="client-daypanel__title">' + title + (when === "today" ? ' <span class="client-daypanel__today">Hoy</span>' : "") + "</div>" +
      '<div class="client-daypanel__sub">' + weekday(iso) + " " + fmtDate(iso, true) + (ph ? " · " + escapeHtml(ph.label) : "") + "</div>" +
      "</div>" +
      statusPill(rec.status) +
      "</div>" +
      body +
      "</div>";
  }

  function renderCompleted(milestones) {
    var el = document.getElementById("completed-list");
    var done = milestones.filter(function (ms) { return ms.status === "done"; });
    if (!done.length) {
      el.innerHTML = '<p class="client-empty">Aún no hay hitos aprobados y verificados.</p>';
      return;
    }
    el.innerHTML = done
      .map(function (ms) {
        return (
          '<div class="client-list-item is-done">' +
          '<div class="client-list-item__check" aria-hidden="true">✓</div>' +
          '<div class="client-list-item__body"><div class="client-list-item__title">' + escapeHtml(ms.title) + "</div>" +
          (ms.completedAt ? '<div class="client-list-item__sub">Completado el ' + fmtDate(ms.completedAt, true) + "</div>" : "") +
          "</div></div>"
        );
      })
      .join("");
  }

  function renderApprovals(approvals) {
    var card = document.getElementById("approvals-card");
    var el = document.getElementById("approvals-list");
    var pending = approvals.filter(function (a) { return a.status === "pending"; });
    if (!pending.length) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    el.innerHTML = pending
      .map(function (a) {
        return (
          '<div class="client-list-item client-approval">' +
          '<div class="client-list-item__check" aria-hidden="true">!</div>' +
          '<div class="client-list-item__body"><div class="client-list-item__title">' + escapeHtml(a.title) + "</div>" +
          (a.description ? '<div class="client-list-item__sub">' + escapeHtml(a.description) + "</div>" : "") +
          (a.requestedAt ? '<div class="client-list-item__meta">Solicitado el ' + fmtDate(a.requestedAt, false) + "</div>" : "") +
          "</div>" +
          '<span class="client-pill client-pill--pending">Pendiente</span>' +
          "</div>"
        );
      })
      .join("");
  }

  function renderUpdates(p, updates) {
    var el = document.getElementById("updates-list");
    if (!updates.length) {
      el.innerHTML = '<p class="client-empty">Aún no hay actualizaciones.</p>';
      return;
    }
    var groups = [];
    var byDate = {};
    updates.forEach(function (u) {
      if (!byDate[u.date]) {
        byDate[u.date] = [];
        groups.push(u.date);
      }
      byDate[u.date].push(u);
    });
    el.innerHTML = groups
      .map(function (date) {
        var n = dayOf(p, date);
        return (
          '<div class="client-update-day">' +
          '<div class="client-update__date">' + (n != null && n >= 0 ? "Día " + n + " · " : "") + fmtDate(date, true) + "</div>" +
          byDate[date]
            .map(function (u) {
              return (
                '<div class="client-update">' +
                '<div class="client-update__title">' + escapeHtml(u.title || u.summary) + "</div>" +
                (u.title && u.summary ? '<div class="client-update__summary">' + escapeHtml(u.summary) + "</div>" : "") +
                "</div>"
              );
            })
            .join("") +
          "</div>"
        );
      })
      .join("");
  }

  checkSession();
})();
