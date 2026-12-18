(function () {
  "use strict";

  var viewLoading = document.getElementById("view-loading");
  var viewLogin = document.getElementById("view-login");
  var viewDashboard = document.getElementById("view-dashboard");

  var PHASES = [
    { key: "discover", label: "Discover" },
    { key: "build", label: "Build" },
    { key: "connect", label: "Connect" },
    { key: "refine_launch", label: "Refine & Launch" },
  ];

  var APPROVAL_LABELS = { pending: "Pendiente", approved: "Aprobada", rejected: "Rechazada" };

  var RING_RADIUS = 52;
  var RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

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
  function enterDashboard() {
    show(viewDashboard);
    loadProject();
  }

  function loadProject() {
    api("/api/client/project").then(function (res) {
      if (!res.ok || !res.data || !res.data.project) return;
      renderProject(res.data.project);
    });
  }

  function daysBetween(aIso, bIso) {
    var a = new Date(aIso + "T00:00:00Z");
    var b = new Date(bIso + "T00:00:00Z");
    if (isNaN(a) || isNaN(b)) return null;
    return Math.round((b - a) / 86400000);
  }

  function renderProject(p) {
    document.getElementById("business-name").textContent = p.businessName || "—";

    var totalDays = daysBetween(p.startDate, p.deliveryDate);
    var elapsedDays = daysBetween(p.startDate, new Date().toISOString().slice(0, 10));
    if (totalDays != null && totalDays > 0 && elapsedDays != null) {
      var currentDay = Math.min(Math.max(elapsedDays + 1, 1), totalDays);
      document.getElementById("day-label").textContent = "Día " + currentDay + " de " + totalDays;
      var elapsedPct = Math.min(100, Math.max(0, (currentDay / totalDays) * 100));
      document.getElementById("elapsed-fill").style.width = elapsedPct + "%";
    } else {
      document.getElementById("day-label").textContent = "—";
    }

    var pct = Math.max(0, Math.min(100, Number(p.verifiedProgressPercent) || 0));
    document.getElementById("progress-pct").textContent = pct + "%";
    var circle = document.getElementById("progress-ring-circle");
    circle.style.strokeDasharray = RING_CIRCUMFERENCE.toFixed(1);
    circle.style.strokeDashoffset = (RING_CIRCUMFERENCE * (1 - pct / 100)).toFixed(1);

    renderPhases(p.phase);
    renderMilestones(p.milestones || []);
    document.getElementById("current-activity").textContent = p.currentActivity || "Sin actividad registrada.";
    document.getElementById("next-steps").textContent = p.nextSteps || "Sin próximos pasos registrados.";
    renderApprovals(p.pendingApprovals || []);
    renderUpdates(p.dailyUpdates || []);
  }

  function renderPhases(currentPhase) {
    var currentIndex = PHASES.reduce(function (acc, ph, i) {
      return ph.key === currentPhase ? i : acc;
    }, -1);
    var html = PHASES.map(function (ph, i) {
      var cls = "client-phase";
      if (i < currentIndex) cls += " is-done";
      if (i === currentIndex) cls += " is-current";
      return (
        '<div class="' + cls + '">' +
        '<div class="client-phase__num">Fase ' + (i + 1) + "</div>" +
        '<div class="client-phase__name">' + escapeHtml(ph.label) + "</div>" +
        "</div>"
      );
    }).join("");
    document.getElementById("phase-stepper").innerHTML = html;
  }

  function renderMilestones(milestones) {
    var el = document.getElementById("milestones-list");
    if (!milestones.length) {
      el.innerHTML = '<p class="client-empty">Aún no hay hitos registrados.</p>';
      return;
    }
    el.innerHTML = milestones.map(function (m) {
      var cls = "client-list-item";
      var mark = "";
      if (m.status === "done") {
        cls += " is-done";
        mark = "✓";
      } else if (m.status === "in_progress") {
        cls += " is-current";
        mark = "•";
      }
      return (
        '<div class="' + cls + '">' +
        '<div class="client-list-item__check">' + mark + "</div>" +
        "<div><div class=\"client-list-item__title\">" + escapeHtml(m.title) + "</div></div>" +
        "</div>"
      );
    }).join("");
  }

  function renderApprovals(approvals) {
    var card = document.getElementById("approvals-card");
    var el = document.getElementById("approvals-list");
    var pending = approvals.filter(function (a) {
      return a.status === "pending";
    });
    if (!approvals.length) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    el.innerHTML = approvals.map(function (a) {
      return (
        '<div class="client-list-item">' +
        "<div><div class=\"client-list-item__title\">" + escapeHtml(a.title) + "</div>" +
        (a.description ? '<div class="client-list-item__sub">' + escapeHtml(a.description) + "</div>" : "") +
        "</div>" +
        '<span class="client-pill client-pill--' + escapeHtml(a.status) + '">' + (APPROVAL_LABELS[a.status] || a.status) + "</span>" +
        "</div>"
      );
    }).join("");
  }

  function renderUpdates(updates) {
    var el = document.getElementById("updates-list");
    if (!updates.length) {
      el.innerHTML = '<p class="client-empty">Aún no hay actualizaciones.</p>';
      return;
    }
    el.innerHTML = updates.map(function (u) {
      return (
        '<div class="client-update">' +
        '<div class="client-update__date">' + escapeHtml(u.date) + "</div>" +
        '<div class="client-update__summary">' + escapeHtml(u.summary) + "</div>" +
        "</div>"
      );
    }).join("");
  }

  checkSession();
})();
