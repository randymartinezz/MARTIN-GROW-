/* ==================================================================
   MARTIN GROW — main.js
   Vanilla replacements for the former React interactivity:
   header scroll state, mobile menu, FAQ accordion, reveal-on-scroll.
   ================================================================== */
(function () {
  "use strict";

  /* ------------------- Header theme (dark over hero) -------------- */
  var header = document.getElementById("site-header");
  var hero = document.getElementById("top");

  function updateHeader() {
    if (!header) return;
    // Nav stays identical (logo + background) at every scroll position.
    header.setAttribute("data-nav-theme", "dark");
  }

  if (header) {
    updateHeader();
    window.addEventListener("scroll", updateHeader, { passive: true });
    window.addEventListener("resize", updateHeader);
    // The hero's height can shift once the background image loads.
    window.addEventListener("load", updateHeader);
  }

  /* ------------------------- Hero slideshow ----------------------- */
  // Cinematic crossfade between the hero background photos. Opacity-only
  // (GPU-friendly). The incoming image fades in on top of the current one,
  // which is only hidden after the fade completes — so there is never a
  // dip to the base colour and never a hard cut.
  (function heroSlideshow() {
    var slides = Array.prototype.slice.call(
      document.querySelectorAll(".hero__slide")
    );
    if (slides.length < 2) return;
    if (
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return; // hold the first frame
    }

    var FADE_MS = 2600; // matches the CSS opacity transition
    var HOLD_MS = 10000; // ~7.4s fully visible, then a 2.6s crossfade
    var current = 0;

    window.setInterval(function () {
      var incoming = (current + 1) % slides.length;
      var outgoing = current;
      // Bring the incoming image to the top and fade it in.
      slides[incoming].style.zIndex = "2";
      slides[incoming].classList.add("is-active");
      // Once it is fully opaque, hide the previous one beneath it.
      window.setTimeout(function () {
        slides[outgoing].classList.remove("is-active");
        slides[outgoing].style.zIndex = "0";
        slides[incoming].style.zIndex = "1";
      }, FADE_MS + 120);
      current = incoming;
    }, HOLD_MS);
  })();

  /* ----------------------------- Accordion ------------------------ */
  var triggers = document.querySelectorAll(".accordion__trigger");
  triggers.forEach(function (btn) {
    btn.addEventListener("click", function () {
      var panelId = btn.getAttribute("aria-controls");
      var panel = document.getElementById(panelId);
      if (!panel) return;
      var isOpen = btn.getAttribute("aria-expanded") === "true";
      btn.setAttribute("aria-expanded", isOpen ? "false" : "true");
      panel.hidden = isOpen;
    });
  });

  /* -------------------------- Reveal on scroll -------------------- */
  // Scroll-geometry based (not IntersectionObserver) so reveals are
  // reliable everywhere a static file is opened, and never leave content
  // stuck invisible. Each element reveals once when it enters the viewport.
  var revealEls = Array.prototype.slice.call(
    document.querySelectorAll(".reveal")
  );
  var reduceMotion =
    window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function revealAll() {
    revealEls.forEach(function (el) {
      el.setAttribute("data-visible", "true");
    });
    revealEls = [];
  }

  if (reduceMotion) {
    revealAll();
  } else {
    var ticking = false;
    var checkReveals = function () {
      ticking = false;
      var vh = window.innerHeight || document.documentElement.clientHeight;
      for (var i = revealEls.length - 1; i >= 0; i--) {
        var el = revealEls[i];
        var r = el.getBoundingClientRect();
        // Reveal a touch before fully in view (mirrors the old -8% margin).
        if (r.top < vh * 0.92 && r.bottom > 0) {
          el.setAttribute("data-visible", "true");
          revealEls.splice(i, 1);
        }
      }
    };
    var onScroll = function () {
      if (!ticking) {
        ticking = true;
        window.requestAnimationFrame(checkReveals);
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    window.addEventListener("load", checkReveals);
    // Failsafe: never let content remain hidden.
    window.setTimeout(function () {
      if (revealEls.length) checkReveals();
    }, 1200);
    checkReveals(); // initial in-view pass
  }

})();

/* ================================================================== */
/*  Lightweight analytics — no PII in any event payload. Pushes to    */
/*  window.dataLayer so a provider (GA4/GTM) can be wired in later    */
/*  without touching this file again; with none configured it's a     */
/*  harmless no-op array.                                             */
/* ================================================================== */
(function analytics() {
  "use strict";
  window.MG = window.MG || {};
  window.MG.track = function track(event, data) {
    try {
      window.dataLayer = window.dataLayer || [];
      window.dataLayer.push(Object.assign({ event: event, timestamp: Date.now() }, data || {}));
    } catch (e) {}
  };
  document.addEventListener("click", function (e) {
    var cta = e.target.closest("[data-cta]");
    if (cta) {
      window.MG.track("cta_click", {
        cta: cta.getAttribute("data-cta"),
        label: (cta.textContent || "").trim().slice(0, 60),
      });
    }
  });
})();

/* ================================================================== */
/*  Booking modal — a multi-step qualification form (contact →        */
/*  business → goals) followed by calendar → time → confirm.          */
/*  Tries POST /api/book + /api/lead (real Calendar + CRM, once       */
/*  configured server-side); any failure or missing endpoint falls    */
/*  back to the original pre-filled-email flow so the site keeps      */
/*  working today regardless of backend configuration.                */
/* ================================================================== */
(function bookingModal() {
  "use strict";
  var track = window.MG && window.MG.track ? window.MG.track : function () {};

  var modal = document.getElementById("booking-modal");
  if (!modal) return;

  var dialog = modal.querySelector(".booking-modal__dialog");
  var panels = Array.prototype.slice.call(modal.querySelectorAll("[data-step]"));

  var DURATION_MIN = 30;
  var MAX_MONTHS_AHEAD = 3;
  var SLOTS = [
    { label: "9:00 AM" },
    { label: "10:00 AM" },
    { label: "11:00 AM" },
    { label: "1:00 PM" },
    { label: "2:00 PM" },
    { label: "3:00 PM" },
    { label: "4:00 PM" },
  ];
  var MONTHS = [
    "enero", "febrero", "marzo", "abril", "mayo", "junio",
    "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
  ];
  var WEEKDAYS = ["L", "M", "X", "J", "V", "S", "D"];
  var WEEKDAYS_LONG = [
    "domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado",
  ];

  var calMonth = modal.querySelector("[data-cal-month]");
  var calGrid = modal.querySelector("[data-cal-grid]");
  var calWeekdays = modal.querySelector("[data-cal-weekdays]");
  var calPrev = modal.querySelector("[data-cal-prev]");
  var calNext = modal.querySelector("[data-cal-next]");
  var slotsEl = modal.querySelector("[data-slots]");
  var selectedDateLabel = modal.querySelector("[data-selected-date]");
  var contactError = modal.querySelector("[data-contact-error]");
  var confirmBtn = modal.querySelector("[data-confirm]");
  var confirmBtnDefaultText = confirmBtn ? confirmBtn.textContent : "";
  var progressEl = modal.querySelector("[data-booking-progress]");
  var progressText = modal.querySelector("[data-progress-text]");
  var progressFill = modal.querySelector("[data-progress-fill]");
  var reviewEl = modal.querySelector("[data-booking-review]");
  var successTextEl = modal.querySelector("[data-success-text]");

  var PROGRESS_STEPS = ["contact", "business", "goals", "date", "time", "confirm"];

  var now = new Date();
  var curY = now.getFullYear();
  var curM = now.getMonth();
  var today0 = new Date(curY, curM, now.getDate());

  var state = { viewY: curY, viewM: curM, date: null, slot: null };
  var fields = {
    name: "", email: "", phone: "", company: "",
    site: "", about: "", teamSize: "",
    objective: "", timeline: "", hp: "",
  };
  var lastTrigger = null;

  function sameDay(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }
  function capitalize(s) {
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  function fmtLong(d) {
    return WEEKDAYS_LONG[d.getDay()] + " " + d.getDate() + " de " + MONTHS[d.getMonth()];
  }

  /* ------------------------------ open/close --------------------- */
  function openModal(trigger) {
    lastTrigger = trigger || null;
    modal.hidden = false;
    document.body.style.overflow = "hidden";
    resetFlow();
    showPanel("welcome");
    track("booking_modal_open", {});
    document.dispatchEvent(new CustomEvent("mg:booking-open"));
  }
  function closeModal() {
    modal.hidden = true;
    document.body.style.overflow = "";
    if (lastTrigger && lastTrigger.focus) lastTrigger.focus();
    document.dispatchEvent(new CustomEvent("mg:booking-close"));
  }
  window.MG = window.MG || {};
  window.MG.isBookingOpen = function () {
    return !modal.hidden;
  };
  function resetFlow() {
    state = { viewY: curY, viewM: curM, date: null, slot: null, idempotencyKey: null };
    fields = {
      name: "", email: "", phone: "", company: "",
      site: "", about: "", teamSize: "",
      objective: "", timeline: "", hp: "",
      consent: false, consentedAt: "",
    };
    Array.prototype.forEach.call(modal.querySelectorAll(".booking-input"), function (el) {
      el.value = "";
    });
    var consentInput = document.getElementById("booking-consent");
    if (consentInput) consentInput.checked = false;
    Array.prototype.forEach.call(modal.querySelectorAll(".booking-choice"), function (el) {
      el.removeAttribute("aria-pressed");
    });
    Array.prototype.forEach.call(modal.querySelectorAll(".sched__error"), function (el) {
      el.hidden = true;
      el.textContent = "";
    });
    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.textContent = confirmBtnDefaultText;
    }
    renderCal();
  }

  function genId() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return Date.now() + "-" + Math.random().toString(36).slice(2);
  }

  document.addEventListener("click", function (e) {
    var trigger = e.target.closest('a[href="#book"], [data-booking-open]');
    if (trigger) {
      e.preventDefault();
      openModal(trigger);
      return;
    }
    if (e.target.closest("[data-booking-close]")) {
      e.preventDefault();
      closeModal();
    }
  });

  window.addEventListener("keydown", function (e) {
    if (modal.hidden) return;
    if (e.key === "Escape") {
      closeModal();
    } else if (e.key === "Tab") {
      trapFocus(e);
    }
  });

  /* -------------------------------- panels ------------------------ */
  function showPanel(key) {
    panels.forEach(function (p) {
      p.classList.toggle("is-active", p.getAttribute("data-step") === key);
    });
    updateProgress(key);
    track("booking_step_view", { step: key });
    var active = modal.querySelector('[data-step="' + key + '"]');
    if (!active) return;
    // Prefer the day cell / slot / field over the calendar's own prev-month
    // chevron, which would otherwise win as the first <button> in the DOM.
    var focusable =
      active.querySelector("input, textarea") ||
      active.querySelector(".sched__day:not([disabled])") ||
      active.querySelector(".sched__slot") ||
      active.querySelector("button:not(.sched__nav)");
    if (focusable) window.setTimeout(function () { focusable.focus(); }, 80);
  }

  function updateProgress(key) {
    if (!progressEl) return;
    var idx = PROGRESS_STEPS.indexOf(key);
    if (idx === -1) {
      progressEl.setAttribute("data-visible", "false");
      return;
    }
    progressEl.setAttribute("data-visible", "true");
    if (progressText) progressText.textContent = "Paso " + (idx + 1) + " de " + PROGRESS_STEPS.length;
    if (progressFill) progressFill.style.width = Math.round(((idx + 1) / PROGRESS_STEPS.length) * 100) + "%";
  }

  Array.prototype.forEach.call(modal.querySelectorAll("[data-step-back]"), function (btn) {
    btn.addEventListener("click", function () {
      showPanel(btn.getAttribute("data-step-back"));
    });
  });

  /* ------------------------- qualification steps ------------------ */
  function valueOf(id) {
    var el = document.getElementById(id);
    return el ? el.value.trim() : "";
  }
  function isValidEmail(v) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
  }

  // Single-select choice groups (team size, objective, timeline) — each
  // stores its value on `fields` under its own data-field-group key.
  Array.prototype.forEach.call(modal.querySelectorAll(".booking-choices[data-field-group]"), function (group) {
    var key = group.getAttribute("data-field-group");
    Array.prototype.forEach.call(group.querySelectorAll(".booking-choice"), function (btn) {
      btn.addEventListener("click", function () {
        Array.prototype.forEach.call(group.querySelectorAll(".booking-choice"), function (b) {
          b.setAttribute("aria-pressed", b === btn ? "true" : "false");
        });
        fields[key] = btn.getAttribute("data-value");
      });
    });
  });

  function validateStep(key) {
    if (key === "contact") {
      var name = valueOf("booking-name");
      var email = valueOf("booking-email");
      var phone = valueOf("booking-phone");
      var consentInput = document.getElementById("booking-consent");
      var consentChecked = consentInput ? consentInput.checked : false;
      var err = modal.querySelector('[data-step-error="contact"]');
      var msg = "";
      if (!name) msg = "Agrega tu nombre completo.";
      else if (!isValidEmail(email)) msg = "Ingresa un correo electrónico válido.";
      else if (phone.replace(/[^\d]/g, "").length < 7) msg = "Ingresa un número de WhatsApp válido.";
      else if (!consentChecked) msg = "Debes aceptar el uso de tus datos para continuar.";
      if (msg) {
        if (err) { err.textContent = msg; err.hidden = false; }
        return false;
      }
      if (err) err.hidden = true;
      fields.name = name;
      fields.email = email;
      fields.phone = phone;
      fields.company = valueOf("booking-company");
      fields.hp = valueOf("booking-hp");
      if (!fields.consent) fields.consentedAt = new Date().toISOString();
      fields.consent = true;
      return true;
    }
    if (key === "business") {
      fields.site = valueOf("booking-site");
      fields.about = valueOf("booking-about");
      return true;
    }
    if (key === "goals") {
      var gErr = modal.querySelector('[data-step-error="goals"]');
      if (!fields.objective) {
        if (gErr) { gErr.textContent = "Selecciona qué te gustaría mejorar."; gErr.hidden = false; }
        return false;
      }
      if (gErr) gErr.hidden = true;
      return true;
    }
    return true;
  }

  Array.prototype.forEach.call(modal.querySelectorAll("[data-step-next]"), function (btn) {
    btn.addEventListener("click", function () {
      var currentStep = btn.closest("[data-step]");
      var currentKey = currentStep ? currentStep.getAttribute("data-step") : null;
      if (currentKey && !validateStep(currentKey)) return;
      if (currentKey === "goals") {
        track("lead_qualified", { objective: fields.objective, timeline: fields.timeline, teamSize: fields.teamSize });
      }
      showPanel(btn.getAttribute("data-step-next"));
    });
  });

  /* ------------------------------ calendar ------------------------ */
  function monthsFromCur() {
    return (state.viewY - curY) * 12 + (state.viewM - curM);
  }
  function shiftMonth(delta) {
    var target = monthsFromCur() + delta;
    if (target < 0 || target > MAX_MONTHS_AHEAD) return;
    var d = new Date(state.viewY, state.viewM + delta, 1);
    state.viewY = d.getFullYear();
    state.viewM = d.getMonth();
    renderCal();
  }
  if (calPrev) calPrev.addEventListener("click", function () { shiftMonth(-1); });
  if (calNext) calNext.addEventListener("click", function () { shiftMonth(1); });

  function renderCal() {
    if (!calGrid) return;
    if (calWeekdays && !calWeekdays.children.length) {
      calWeekdays.innerHTML = WEEKDAYS.map(function (d) { return "<span>" + d + "</span>"; }).join("");
    }
    if (calMonth) calMonth.textContent = capitalize(MONTHS[state.viewM]) + " " + state.viewY;
    if (calPrev) calPrev.disabled = monthsFromCur() <= 0;
    if (calNext) calNext.disabled = monthsFromCur() >= MAX_MONTHS_AHEAD;
    calGrid.innerHTML = "";
    var first = new Date(state.viewY, state.viewM, 1);
    var startDow = (first.getDay() + 6) % 7; // Monday = 0
    var daysInMonth = new Date(state.viewY, state.viewM + 1, 0).getDate();
    var i;
    for (i = 0; i < startDow; i++) {
      var blank = document.createElement("span");
      blank.className = "sched__day sched__day--empty";
      calGrid.appendChild(blank);
    }
    for (var day = 1; day <= daysInMonth; day++) {
      var dObj = new Date(state.viewY, state.viewM, day);
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sched__day";
      btn.textContent = String(day);
      var isPast = dObj < today0;
      var isWeekend = dObj.getDay() === 0 || dObj.getDay() === 6;
      if (isPast || isWeekend) {
        btn.disabled = true;
      } else {
        btn.setAttribute("aria-label", fmtLong(dObj));
        (function (d) {
          btn.addEventListener("click", function () { selectDate(d); });
        })(dObj);
      }
      if (state.date && sameDay(state.date, dObj)) btn.setAttribute("aria-pressed", "true");
      calGrid.appendChild(btn);
    }
  }

  function pad2(n) {
    return n < 10 ? "0" + n : "" + n;
  }
  function isoDate(d) {
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function selectDate(dObj) {
    state.date = dObj;
    state.slot = null;
    renderCal();
    if (selectedDateLabel) selectedDateLabel.textContent = fmtLong(dObj);
    renderSlots(SLOTS, false); // suggested slots immediately, no empty flash
    fetchRealAvailability(dObj);
    window.setTimeout(function () { showPanel("time"); }, 220);
  }

  /* ------------------------------- slots --------------------------- */
  // Renders either the static suggested times (isReal: false — today's
  // only option, since there is no live Calendar connection yet) or real
  // freebusy-derived slots from /api/availability once that's configured.
  // Never presents the suggested list as verified availability — see the
  // honest-disclaimer text this toggles via data-slots-error.
  function renderSlots(list, isReal) {
    if (!slotsEl) return;
    slotsEl.innerHTML = "";
    list.forEach(function (s) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "sched__slot";
      b.textContent = s.label;
      b.addEventListener("click", function () { selectSlot(s); });
      slotsEl.appendChild(b);
    });
    var slotsErr = modal.querySelector("[data-slots-error]");
    if (slotsErr) {
      if (isReal) {
        slotsErr.hidden = true;
      } else {
        slotsErr.textContent = "Horarios sugeridos — confirmaremos la disponibilidad exacta por WhatsApp.";
        slotsErr.hidden = false;
      }
    }
  }

  function fetchRealAvailability(dObj) {
    if (!window.fetch) return;
    fetch("/api/availability?date=" + isoDate(dObj), { headers: { Accept: "application/json" } })
      .then(function (r) {
        if (!r.ok) throw new Error("not_configured");
        return r.json();
      })
      .then(function (data) {
        // Only apply if the user hasn't since moved to a different date.
        if (data && Array.isArray(data.slots) && data.slots.length && state.date && sameDay(state.date, dObj)) {
          renderSlots(data.slots, true);
        }
      })
      .catch(function () {
        /* /api/availability isn't configured yet — stay on the suggested
           fallback slots already rendered by selectDate(). */
      });
  }

  function selectSlot(s) {
    state.slot = s;
    // A fresh key per (date, slot) choice: a double-click or network retry
    // of the SAME chosen slot is deduped server-side; picking a different
    // slot is correctly treated as a new attempt, not a cached replay.
    state.idempotencyKey = genId();
    Array.prototype.forEach.call(slotsEl.querySelectorAll(".sched__slot"), function (b) {
      b.setAttribute("aria-pressed", b.textContent === s.label ? "true" : "false");
    });
    window.setTimeout(function () {
      renderReview();
      showPanel("confirm");
    }, 220);
  }

  /* ------------------------------ review/confirm -------------------- */
  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function humanSchedule() {
    return state.date && state.slot ? fmtLong(state.date) + " a las " + state.slot.label : "";
  }
  function renderReview() {
    if (!reviewEl) return;
    var rows = [
      ["Nombre", fields.name],
      ["WhatsApp", fields.phone],
      ["Empresa", fields.company || "—"],
      ["Horario solicitado", humanSchedule()],
    ];
    reviewEl.innerHTML = rows
      .map(function (r) {
        return "<div><dt>" + escapeHtml(r[0]) + "</dt><dd>" + escapeHtml(r[1]) + "</dd></div>";
      })
      .join("");
  }

  if (confirmBtn) confirmBtn.addEventListener("click", confirmBooking);

  function postJSON(url, data) {
    if (!window.fetch) return Promise.reject(new Error("fetch_unavailable"));
    var hasAbort = typeof AbortController !== "undefined";
    var controller = hasAbort ? new AbortController() : null;
    var timer = hasAbort ? window.setTimeout(function () { controller.abort(); }, 8000) : null;
    return fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
      signal: hasAbort ? controller.signal : undefined,
    }).then(function (r) {
      if (timer) window.clearTimeout(timer);
      return r
        .json()
        .catch(function () { return {}; })
        .then(function (body) {
          if (!r.ok) return Object.assign({ confirmed: false }, body);
          return body;
        });
    }, function (err) {
      if (timer) window.clearTimeout(timer);
      throw err;
    });
  }

  function confirmBooking() {
    var human = humanSchedule();
    if (!state.idempotencyKey) state.idempotencyKey = genId();
    var payload = {
      name: fields.name,
      email: fields.email,
      phone: fields.phone,
      company: fields.company,
      site: fields.site,
      about: fields.about,
      teamSize: fields.teamSize,
      objective: fields.objective,
      timeline: fields.timeline,
      date: state.date ? isoDate(state.date) : "",
      slot: state.slot ? state.slot.label : "",
      humanSchedule: human,
      durationMinutes: DURATION_MIN,
      source: "martingrow.com",
      hp: fields.hp || "",
      consent: fields.consent === true,
      consentedAt: fields.consentedAt || "",
      idempotencyKey: state.idempotencyKey,
    };
    if (confirmBtn) {
      confirmBtn.disabled = true;
      confirmBtn.textContent = "Confirmando…";
    }
    track("booking_requested", { objective: fields.objective, timeline: fields.timeline });

    postJSON("/api/book", payload)
      .then(function (res) {
        if (res && res.confirmed) {
          showSuccess(res);
          track("booking_confirmed", { objective: fields.objective });
          postJSON("/api/lead", payload).catch(function () {});
          return;
        }
        if (res && res.reason === "slot_taken") {
          handleSlotTaken();
          track("booking_slot_taken", {});
          return;
        }
        showError((res && res.reason) || "not_configured");
        track("booking_failed", { reason: (res && res.reason) || "not_configured" });
        postJSON("/api/lead", payload).catch(function () {});
      })
      .catch(function () {
        showError("network_error");
        track("booking_failed", { reason: "network_error" });
        postJSON("/api/lead", payload).catch(function () {});
      });
  }

  // Never auto-redirects or fabricates success — the visitor sees an
  // honest error and chooses, themselves, whether to reach out on
  // WhatsApp instead. Confirming is re-enabled so "Intentar de nuevo"
  // (back to the confirm step) can submit again with the same data.
  function showError(reason) {
    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.textContent = confirmBtnDefaultText;
    }
    var errTextEl = modal.querySelector("[data-error-text]");
    var waLink = modal.querySelector("[data-error-whatsapp]");
    var messages = {
      consent_required: "Debes aceptar el uso de tus datos para poder agendar tu cita.",
      rate_limited: "Recibimos demasiadas solicitudes seguidas. Espera unos minutos e intenta de nuevo, o escríbenos directamente.",
      not_configured: "Nuestro calendario en línea no está disponible en este momento.",
      network_error: "No pudimos conectar con nuestro servidor. Revisa tu conexión e intenta de nuevo.",
    };
    var msg = messages[reason] || "Hubo un problema al procesar tu solicitud.";
    if (errTextEl) {
      errTextEl.textContent = msg + " Por favor contáctanos directamente para coordinar tu horario.";
    }
    if (waLink) {
      var text =
        "Hola, vengo desde martingrow.com. Intenté agendar una llamada" +
        (humanSchedule() ? " para " + humanSchedule() : "") +
        " pero no pude completarla en el sitio.\nMi nombre es: " + (fields.name || "") +
        "\nEmpresa: " + (fields.company || "—");
      waLink.href = "https://wa.me/18293481068?text=" + encodeURIComponent(text);
    }
    showPanel("error");
  }

  // The chosen slot was taken by someone else between selecting it and
  // confirming — send the visitor back to pick a different time rather
  // than a dead-end error, and refresh the list so it reflects reality.
  function handleSlotTaken() {
    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.textContent = confirmBtnDefaultText;
    }
    var slotsErr = modal.querySelector("[data-slots-error]");
    if (slotsErr) {
      slotsErr.textContent = "Ese horario ya no está disponible — elige otro.";
      slotsErr.hidden = false;
    }
    if (state.date) fetchRealAvailability(state.date);
    showPanel("time");
  }

  function showSuccess(res) {
    if (successTextEl) {
      successTextEl.innerHTML =
        "Tu sesión estratégica quedó agendada con éxito." +
        (res && res.meetLink
          ? '<br /><br />Enlace de la videollamada: <a href="' + res.meetLink + '" target="_blank" rel="noopener noreferrer">' + res.meetLink + "</a>"
          : "<br /><br />Te enviaremos los detalles por WhatsApp y correo.");
    }
    showPanel("success");
  }

  /* Open directly into the flow for a shareable "#book"/"#apply" link —
     the inline <head> script sets this flag before stripping the hash
     (stripping it is also what keeps a refresh landing on the Hero). */
  if (window.__mgOpenBookingOnLoad) {
    window.setTimeout(function () { openModal(null); }, 50);
  }

  /* ----------------------------- focus trap ---------------------- */
  function trapFocus(e) {
    var nodes = dialog.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    );
    var list = Array.prototype.filter.call(nodes, function (el) {
      return !el.hidden && el.offsetParent !== null;
    });
    if (!list.length) return;
    var first = list[0];
    var last = list[list.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  renderCal();
})();

/* ================================================================== */
/*  BSL video — tap-to-play poster/player, shared by the permanent    */
/*  inline chapter section and the delayed floating modal, plus the   */
/*  modal's own open/close/once-per-session timing.                   */
/* ================================================================== */
(function bslVideo() {
  "use strict";
  var track = window.MG && window.MG.track ? window.MG.track : function () {};

  /* ---- tap-to-play wiring for every .bsl-video on the page ---- */
  // No autoplay anywhere: the poster + explicit play button is itself
  // how this respects prefers-reduced-motion, so no extra branching
  // is needed for that media query here.
  function pauseOthers(activeEl) {
    Array.prototype.forEach.call(document.querySelectorAll("[data-video-el]"), function (v) {
      if (v !== activeEl && !v.paused) v.pause();
    });
  }
  Array.prototype.forEach.call(document.querySelectorAll("[data-video-player]"), function (player) {
    var playBtn = player.querySelector("[data-video-play]");
    var videoEl = player.querySelector("[data-video-el]");
    if (!playBtn || !videoEl) return;
    var context = player.closest("#video-modal") ? "modal" : "inline";
    playBtn.addEventListener("click", function () {
      pauseOthers(videoEl);
      player.setAttribute("data-playing", "true");
      videoEl.hidden = false;
      playBtn.hidden = true;
      videoEl.play().catch(function () {});
      track("video_play", { context: context });
    });
    videoEl.addEventListener("ended", function () {
      track("video_complete", { context: context });
    });
  });

  /* ---- delayed floating modal ---- */
  var videoModal = document.getElementById("video-modal");
  if (!videoModal) return;
  var modalVideoEl = videoModal.querySelector("[data-video-el]");

  function openVideoModal() {
    if (window.MG && window.MG.isBookingOpen && window.MG.isBookingOpen()) return;
    videoModal.hidden = false;
    track("video_modal_open", {});
  }
  function closeVideoModal() {
    videoModal.hidden = true;
    if (modalVideoEl) modalVideoEl.pause();
  }
  Array.prototype.forEach.call(videoModal.querySelectorAll("[data-video-modal-close]"), function (el) {
    el.addEventListener("click", closeVideoModal);
  });
  window.addEventListener("keydown", function (e) {
    if (!videoModal.hidden && e.key === "Escape") closeVideoModal();
  });
  // Suppressed during an active booking/application flow — close it
  // immediately if that flow opens while this modal happens to be up.
  document.addEventListener("mg:booking-open", closeVideoModal);

  // Once per browser session, ~10s after load, unless the booking flow
  // is already open (checked again at fire time, not just at schedule
  // time, since the user may open it during the wait).
  var SHOWN_KEY = "mg_bsl_modal_shown";
  try {
    if (!sessionStorage.getItem(SHOWN_KEY)) {
      window.setTimeout(function () {
        if (sessionStorage.getItem(SHOWN_KEY)) return;
        sessionStorage.setItem(SHOWN_KEY, "1");
        openVideoModal();
      }, 10000);
    }
  } catch (e) {
    // sessionStorage unavailable (private browsing) — skip rather than
    // risk showing the modal on every single page view instead.
  }
})();
