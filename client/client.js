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
    if (m.calendarState === "active" && m.daysRemaining != null) {
      deadline += m.daysRemaining === 0 ? " · hoy" : " · faltan " + m.daysRemaining + (m.daysRemaining === 1 ? " día" : " días");
    } else if (m.calendarState === "not_started") {
      deadline += " · inicia el " + fmtDate(p.startDate, false);
    }
    setText("deadline-label", deadline);

    if (m.calendarDay != null && m.totalDays) {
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

  function renderTimeline(p, m) {
    var el = document.getElementById("timeline");
    var phasesEl = document.getElementById("timeline-phases");
    var total = m.totalDays;
    if (!total || total < 1) {
      el.innerHTML = '<p class="client-empty">Fechas del proyecto por definir.</p>';
      phasesEl.innerHTML = "";
      return;
    }
    setText("timeline-total", String(total));
    var documented = {};
    (m.documentedDates || []).forEach(function (d) { documented[d] = true; });
    var cells = [];
    for (var d = 0; d <= total; d++) {
      var cls = "client-day";
      var today = m.calendarState === "active" && d === m.calendarDay;
      if (m.calendarState === "past_deadline" || (m.calendarState === "active" && d < m.calendarDay)) cls += " is-elapsed";
      if (today) cls += " is-today";
      if (documented[d]) cls += " is-documented";
      if (d === total) cls += " is-delivery";
      var iso = addDays(p.startDate, d);
      var label = "Día " + d + " · " + fmtDate(iso, false) + (today ? " · hoy" : "") + (documented[d] ? " · jornada documentada" : "") + (d === total ? " · entrega" : "");
      cells.push(
        '<div class="' + cls + '" title="' + escapeHtml(label) + '" aria-label="' + escapeHtml(label) + '">' +
        '<span class="client-day__bar"></span>' +
        '<span class="client-day__num">' + (d === total ? "★" : d) + "</span>" +
        "</div>"
      );
    }
    el.style.setProperty("--days", String(total + 1));
    el.innerHTML = cells.join("");

    var phases = p.phases || [];
    var hasRanges = phases.every(function (ph) { return ph.startDay != null && ph.endDay != null; });
    if (!hasRanges) {
      phasesEl.innerHTML = "";
      return;
    }
    phasesEl.style.setProperty("--days", String(total + 1));
    phasesEl.innerHTML = phases
      .map(function (ph) {
        var cls = "client-tphase";
        if (ph.key === p.phase) cls += " is-current";
        return (
          '<div class="' + cls + '" style="grid-column:' + (ph.startDay + 1) + " / " + (ph.endDay + 2) + '">' +
          escapeHtml(ph.label) +
          "</div>"
        );
      })
      .join("");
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
