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
  var MILESTONE_LABELS = {
    upcoming: "Próximo",
    in_progress: "En progreso",
    awaiting_approval: "Pendiente de aprobación",
    done: "Completado",
  };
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
    return Math.round((Date.parse(iso + "T00:00:00Z") - Date.parse(p.startDate + "T00:00:00Z")) / 86400000);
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
    var statusEl = document.getElementById("project-status");
    statusEl.textContent = STATUS_LABELS[p.status] || "En curso";
    statusEl.className = "client-pill client-pill--status-" + (p.status || "in_progress");

    var deadline = "Entrega: " + fmtDate(p.deliveryDate, true);
    if (m.calendarState === "active" && m.calendarDay === 0) {
      deadline += " · hoy es el inicio del proyecto";
    } else if (m.calendarState === "active" && m.totalDays) {
      // Count today as a working day: on Day 1 of 14 there are 14 days
      // left including today; on the delivery day, 1.
      var left = m.totalDays - m.calendarDay + 1;
      deadline += m.calendarDay === m.totalDays ? " · hoy es el día de entrega" : " · " + left + " días restantes, incluido hoy";
    } else if (m.calendarState === "not_started") {
      deadline += " · inicia el " + fmtDate(p.startDate, false);
    }
    setText("deadline-label", deadline);

    if (m.calendarDay === 0 && m.calendarState === "active") {
      setText("metric-day", "Inicio");
    } else if (m.calendarDay != null && m.totalDays) {
      document.getElementById("metric-day").innerHTML = m.calendarDay + '<small>/' + m.totalDays + "</small>";
    } else {
      setText("metric-day", "—");
    }
    setText("metric-workdays", String(m.documentedWorkdays || 0));
    document.getElementById("metric-milestones").innerHTML = (m.milestonesDone || 0) + "<small>/" + (m.milestonesTotal || 0) + "</small>";
    var pct = Math.max(0, Math.min(100, Number(m.verifiedProgressPercent) || 0));
    setText("metric-milestones-hint", pct + "% verificado");
    document.getElementById("progress-bar").style.width = pct + "%";
    document.getElementById("progress-bar-wrap").setAttribute("aria-label", "Progreso verificado: " + pct + "%");

    renderApprovals(p.pendingApprovals || []);
    renderTimeline(p, m);
    setText("current-activity", p.currentActivity || "Sin actividad registrada.");
    setText("next-steps", p.nextSteps || "Sin próximos pasos registrados.");
    renderPhases(p, m);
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

  function renderTimeline(p, m) {
    var el = document.getElementById("timeline");
    var phasesEl = document.getElementById("timeline-phases");
    var kickoff = document.getElementById("kickoff-btn");
    var total = m.totalDays;
    if (!total || total < 1 || !p.startDate) {
      el.innerHTML = '<p class="client-empty">Fechas del proyecto por definir.</p>';
      phasesEl.innerHTML = "";
      kickoff.hidden = true;
      return;
    }
    timelineState.p = p;
    timelineState.m = m;
    setText("timeline-total", String(total));
    var documented = {};
    (m.documentedDates || []).forEach(function (d) { documented[d] = true; });

    kickoff.hidden = false;
    kickoff.textContent = "Inicio · " + fmtDate(p.startDate, false);
    kickoff.classList.toggle("is-documented", !!documented[0]);

    var cells = [];
    for (var d = 1; d <= total; d++) {
      var iso = addDays(p.startDate, d);
      var state = dayState(m, d);
      var cls = "client-day is-" + state;
      if (documented[d]) cls += " is-documented";
      if (d === total) cls += " is-delivery";
      var label =
        "Día " + d + ", " + weekday(iso) + " " + fmtDate(iso, false) +
        (state === "today" ? ", hoy" : state === "future" ? ", programado" : ", transcurrido") +
        (documented[d] ? ", jornada documentada" : "") +
        (d === total ? ", entrega" : "");
      cells.push(
        '<button type="button" class="' + cls + '" data-day="' + d + '" aria-pressed="false" aria-label="' + escapeHtml(label) + '">' +
        '<span class="client-day__label">Día</span>' +
        '<span class="client-day__num">' + pad2(d) + "</span>" +
        '<span class="client-day__date">' + (d === total ? "Entrega" : weekday(iso) + " " + Number(iso.slice(8, 10))) + "</span>" +
        '<span class="client-day__dot" aria-hidden="true"></span>' +
        "</button>"
      );
    }
    el.innerHTML = cells.join("");

    phasesEl.innerHTML = (p.phases || [])
      .map(function (ph, i) {
        var range = ph.startDay != null && ph.endDay != null
          ? (ph.startDay === 0 ? "Inicio–" + pad2(ph.endDay) : pad2(ph.startDay) + "–" + pad2(ph.endDay))
          : "";
        return (
          '<div class="client-cphase' + (ph.key === p.phase ? " is-current" : "") + '" data-phase="' + escapeHtml(ph.key) + '">' +
          '<span class="client-cphase__num">' + (i + 1) + "</span>" +
          '<span class="client-cphase__name">' + escapeHtml(ph.label) + "</span>" +
          (range ? '<span class="client-cphase__range">' + range + "</span>" : "") +
          "</div>"
        );
      })
      .join('<span class="client-cphase__arrow" aria-hidden="true">→</span>');

    var initial = timelineState.selected;
    if (initial == null || initial > total) {
      initial = m.calendarState === "active" ? m.calendarDay : m.calendarState === "past_deadline" ? total : 0;
    }
    selectDay(initial, false);
  }

  function selectDay(d, focus) {
    timelineState.selected = d;
    var buttons = document.querySelectorAll("#timeline .client-day");
    Array.prototype.forEach.call(buttons, function (b) {
      var on = Number(b.getAttribute("data-day")) === d;
      b.classList.toggle("is-selected", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
    var kickoff = document.getElementById("kickoff-btn");
    kickoff.classList.toggle("is-selected", d === 0);
    kickoff.setAttribute("aria-pressed", d === 0 ? "true" : "false");
    var ph = phaseForDay(timelineState.p, d);
    Array.prototype.forEach.call(document.querySelectorAll("#timeline-phases .client-cphase"), function (c) {
      c.classList.toggle("is-selected", !!ph && c.getAttribute("data-phase") === ph.key);
    });
    renderDayPanel(d);
    if (focus) document.getElementById("day-panel").focus({ preventScroll: true });
  }

  document.getElementById("timeline").addEventListener("click", function (e) {
    var btn = e.target.closest(".client-day");
    if (btn) selectDay(Number(btn.getAttribute("data-day")), false);
  });
  document.getElementById("kickoff-btn").addEventListener("click", function () {
    selectDay(0, false);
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

  function renderDayPanel(d) {
    var p = timelineState.p;
    var m = timelineState.m;
    var el = document.getElementById("day-panel");
    if (!p || !m) return;
    var iso = addDays(p.startDate, d);
    var state = d === 0 && m.calendarState !== "not_started" ? (m.calendarDay === 0 ? "today" : "past") : dayState(m, d);
    var ph = phaseForDay(p, d);

    var stateLabel = state === "today" ? "Hoy" : state === "future" ? "Programado" : "Transcurrido";
    var title = d === 0 ? "Inicio del proyecto" : "Día " + pad2(d) + (d === m.totalDays ? " · Entrega" : "");

    var updates = (p.dailyUpdates || []).filter(function (u) { return u.date === iso; }).map(function (u) {
      return "<li><strong>" + escapeHtml(u.title || u.summary) + "</strong>" + (u.title && u.summary ? "<span>" + escapeHtml(u.summary) + "</span>" : "") + "</li>";
    });
    var completed = (p.milestones || []).filter(function (ms) { return ms.status === "done" && ms.completedAt === iso; }).map(function (ms) {
      return "<li><strong>" + escapeHtml(ms.title) + "</strong><span>Hito aprobado y verificado</span></li>";
    });
    var approvals = (p.pendingApprovals || []).filter(function (a) {
      return (state === "today" && a.status === "pending") || a.requestedAt === iso || a.decidedAt === iso;
    }).map(function (a) {
      var what = a.status === "pending"
        ? (a.requestedAt === iso ? "Aprobación solicitada" : "Pendiente de tu aprobación")
        : a.decidedAt === iso ? (a.status === "approved" ? "Aprobada" : "Rechazada") : "Aprobación solicitada";
      return "<li><strong>" + escapeHtml(a.title) + "</strong><span>" + what + "</span></li>";
    });

    var body = "";
    if (state === "future") {
      var plan = (p.dailyPlan || [])[d];
      body =
        '<div class="client-daypanel__group is-scheduled">' +
        '<div class="client-daypanel__label">Trabajo programado</div>' +
        (plan ? '<p class="client-daypanel__plan">' + escapeHtml(plan) + "</p>" : '<p class="client-empty">Sin plan detallado para este día.</p>') +
        '<p class="client-daypanel__note">Planificado, no completado. Solo se marca como hecho cuando está aprobado y verificado.</p>' +
        "</div>";
    } else {
      body += panelList("Actividad verificada", updates);
      body += panelList("Hitos completados", completed, "is-done");
      if (state === "today" && p.currentActivity) {
        body += '<div class="client-daypanel__group"><div class="client-daypanel__label">Trabajo en curso</div><p class="client-daypanel__plan">' + escapeHtml(p.currentActivity) + "</p></div>";
      }
      body += panelList("Aprobaciones", approvals, "is-approval");
      if (!updates.length && !completed.length && !approvals.length && !(state === "today" && p.currentActivity)) {
        body = '<p class="client-empty client-daypanel__empty">' +
          (state === "today" ? "Aún no hay actividad publicada hoy." : "No hay actividad documentada para este día.") +
          "</p>";
      }
      if (state === "today" && (p.dailyPlan || [])[d]) {
        body += '<div class="client-daypanel__group is-scheduled"><div class="client-daypanel__label">Programado para hoy</div><p class="client-daypanel__plan">' + escapeHtml(p.dailyPlan[d]) + "</p></div>";
      }
    }

    el.innerHTML =
      '<div class="client-daypanel__inner">' +
      '<div class="client-daypanel__head">' +
      "<div>" +
      '<div class="client-daypanel__title">' + title + "</div>" +
      '<div class="client-daypanel__sub">' + weekday(iso) + " " + fmtDate(iso, true) + (ph ? " · " + escapeHtml(ph.label) : "") + "</div>" +
      "</div>" +
      '<span class="client-pill client-pill--day-' + state + '">' + stateLabel + "</span>" +
      "</div>" +
      body +
      "</div>";
  }

  function milestoneHtml(ms) {
    var cls = "client-list-item is-" + ms.status;
    var mark = ms.status === "done" ? "✓" : ms.status === "awaiting_approval" ? "!" : ms.status === "in_progress" ? "•" : "";
    return (
      '<div class="' + cls + '">' +
      '<div class="client-list-item__check" aria-hidden="true">' + mark + "</div>" +
      '<div class="client-list-item__body"><div class="client-list-item__title">' + escapeHtml(ms.title) + "</div>" +
      (ms.note ? '<div class="client-list-item__sub">' + escapeHtml(ms.note) + "</div>" : "") +
      (ms.status !== "upcoming"
        ? '<span class="client-pill client-pill--inline client-pill--' + escapeHtml(ms.status) + '">' + (MILESTONE_LABELS[ms.status] || escapeHtml(ms.status)) + "</span>"
        : "") +
      "</div>" +
      "</div>"
    );
  }

  function renderPhases(p, m) {
    var el = document.getElementById("phase-list");
    var phases = p.phases || [];
    var currentIndex = -1;
    phases.forEach(function (ph, i) { if (ph.key === p.phase) currentIndex = i; });
    el.innerHTML = phases
      .map(function (ph, i) {
        var items = (p.milestones || []).filter(function (ms) { return ms.phase === ph.key; });
        var done = items.filter(function (ms) { return ms.status === "done"; }).length;
        var cls = "client-phase";
        var state = "Próxima";
        if (i === currentIndex) {
          cls += " is-current";
          state = "Fase actual";
        } else if (i < currentIndex) {
          cls += " is-past";
          state = "Anterior";
        }
        var range = "";
        if (ph.startDay != null && ph.endDay != null && p.startDate) {
          range = "Días " + ph.startDay + "–" + ph.endDay + " · " + fmtDate(addDays(p.startDate, ph.startDay), false) + " – " + fmtDate(addDays(p.startDate, ph.endDay), false);
        }
        return (
          '<div class="' + cls + '">' +
          '<div class="client-phase__head">' +
          '<div><div class="client-phase__num">Fase ' + (i + 1) + " · " + state + "</div>" +
          '<div class="client-phase__name">' + escapeHtml(ph.label) + "</div>" +
          (range ? '<div class="client-phase__range">' + range + "</div>" : "") +
          "</div>" +
          '<div class="client-phase__count">' + done + "/" + items.length + "</div>" +
          "</div>" +
          (items.length ? '<div class="client-list">' + items.map(milestoneHtml).join("") + "</div>" : "") +
          "</div>"
        );
      })
      .join("");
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
