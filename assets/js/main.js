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
/*  business → goals) followed by an embedded Calendly scheduler.     */
/*  Calendly is the source of truth for availability, event creation  */
/*  and Google Calendar sync (see CONFIGURATION.md). POST /api/lead   */
/*  always captures the application regardless of whether the visitor */
/*  goes on to complete scheduling.                                   */
/* ================================================================== */
(function bookingModal() {
  "use strict";
  var track = window.MG && window.MG.track ? window.MG.track : function () {};

  var modal = document.getElementById("booking-modal");
  if (!modal) return;

  var dialog = modal.querySelector(".booking-modal__dialog");
  var panels = Array.prototype.slice.call(modal.querySelectorAll("[data-step]"));

  var progressEl = modal.querySelector("[data-booking-progress]");
  var progressText = modal.querySelector("[data-progress-text]");
  var progressFill = modal.querySelector("[data-progress-fill]");
  var successTextEl = modal.querySelector("[data-success-text]");
  var scheduleLoadingEl = modal.querySelector("[data-schedule-loading]");
  var calendlyContainerEl = modal.querySelector("[data-calendly-container]");
  var scheduleFallbackEl = modal.querySelector("[data-schedule-fallback]");
  var scheduleFallbackTextEl = modal.querySelector("[data-schedule-fallback-text]");
  var scheduleOpenTabEl = modal.querySelector("[data-schedule-open-tab]");

  var PROGRESS_STEPS = ["contact", "business", "goals", "schedule"];
  var CALENDLY_WIDGET_SRC = "https://assets.calendly.com/assets/external/widget.js";

  var state = { leadId: null, scheduleInitialized: false };
  var fields = {
    name: "", email: "", phone: "", company: "",
    site: "", about: "", teamSize: "",
    objective: "", timeline: "", hp: "",
  };
  var lastTrigger = null;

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
    state = { leadId: null, scheduleInitialized: false };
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
    if (calendlyContainerEl) {
      calendlyContainerEl.hidden = true;
      calendlyContainerEl.innerHTML = "";
    }
    if (scheduleLoadingEl) scheduleLoadingEl.hidden = false;
    if (scheduleFallbackEl) scheduleFallbackEl.hidden = true;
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
    var focusable = active.querySelector("input, textarea") || active.querySelector("button");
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
      var nextKey = btn.getAttribute("data-step-next");
      if (currentKey === "goals") {
        track("lead_qualified", { objective: fields.objective, timeline: fields.timeline, teamSize: fields.teamSize });
      }
      showPanel(nextKey);
      if (nextKey === "schedule") {
        submitApplication();
        initCalendly();
      }
    });
  });

  /* ------------------------- lead submission ------------------------ */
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
      return r.json().catch(function () { return {}; });
    }, function (err) {
      if (timer) window.clearTimeout(timer);
      throw err;
    });
  }

  // Submits the application the moment the visitor reaches scheduling —
  // this is the authoritative lead record regardless of whether they go
  // on to actually book a time in Calendly. The returned id (when the
  // secure store is configured) lets the later Calendly-confirmed update
  // amend THIS record instead of creating a duplicate one.
  function submitApplication() {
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
      source: "martingrow.com",
      hp: fields.hp || "",
      consent: fields.consent === true,
      consentedAt: fields.consentedAt || "",
    };
    track("lead_submitted", { objective: fields.objective, timeline: fields.timeline });
    postJSON("/api/lead", payload)
      .then(function (res) {
        if (res && res.id) state.leadId = res.id;
      })
      .catch(function () {
        /* Lead storage/notification is best-effort — never blocks the
           visitor from scheduling via Calendly. */
      });
  }

  /* ------------------------------ Calendly --------------------------- */
  var calendlyScriptPromise = null;
  function loadCalendlyScript() {
    if (window.Calendly) return Promise.resolve();
    if (calendlyScriptPromise) return calendlyScriptPromise;
    calendlyScriptPromise = new Promise(function (resolve, reject) {
      var existing = document.querySelector('script[src="' + CALENDLY_WIDGET_SRC + '"]');
      if (existing) {
        existing.addEventListener("load", function () { resolve(); });
        existing.addEventListener("error", function () { reject(new Error("calendly_script_error")); });
        return;
      }
      var script = document.createElement("script");
      script.src = CALENDLY_WIDGET_SRC;
      script.async = true;
      script.onload = function () { resolve(); };
      script.onerror = function () { reject(new Error("calendly_script_error")); };
      document.head.appendChild(script);
    });
    return calendlyScriptPromise;
  }

  // Honest fallback — never redirects automatically. directUrl (when
  // known) lets the visitor open Calendly themselves in a new tab;
  // WhatsApp is always offered alongside it.
  function showScheduleFallback(message, directUrl) {
    if (scheduleLoadingEl) scheduleLoadingEl.hidden = true;
    if (calendlyContainerEl) calendlyContainerEl.hidden = true;
    if (scheduleFallbackTextEl) scheduleFallbackTextEl.textContent = message;
    if (scheduleOpenTabEl) {
      if (directUrl) {
        scheduleOpenTabEl.href = directUrl;
        scheduleOpenTabEl.hidden = false;
      } else {
        scheduleOpenTabEl.hidden = true;
      }
    }
    if (scheduleFallbackEl) scheduleFallbackEl.hidden = false;
  }

  function initCalendly() {
    if (state.scheduleInitialized) return;
    state.scheduleInitialized = true;

    if (!window.fetch) {
      showScheduleFallback("Nuestra agenda en línea no está disponible en este momento.", null);
      return;
    }

    fetch("/api/config", { headers: { Accept: "application/json" } })
      .then(function (r) { return r.json(); })
      .then(function (cfg) {
        var calendlyUrl = cfg && cfg.calendlyUrl;
        if (!calendlyUrl) {
          showScheduleFallback(
            "Nuestra agenda en línea está siendo configurada. Contáctanos directamente para coordinar tu horario.",
            null
          );
          return;
        }
        loadCalendlyScript()
          .then(function () {
            if (!window.Calendly || !calendlyContainerEl) throw new Error("calendly_unavailable");
            if (scheduleLoadingEl) scheduleLoadingEl.hidden = true;
            calendlyContainerEl.hidden = false;
            window.Calendly.initInlineWidget({
              url: calendlyUrl,
              parentElement: calendlyContainerEl,
              prefill: { name: fields.name, email: fields.email },
              utm: { utmSource: "martingrow_site", utmCampaign: "booking_modal" },
            });
          })
          .catch(function () {
            showScheduleFallback("No pudimos cargar el calendario en este momento.", calendlyUrl);
          });
      })
      .catch(function () {
        showScheduleFallback("No pudimos cargar el calendario en este momento.", null);
      });
  }

  // Calendly's inline embed posts window messages for lifecycle events.
  // calendly.event_scheduled is the ONLY one treated as a real booking —
  // viewing the widget, picking a date, etc. never fabricate a success
  // state, consistent with this flow's no-fake-confirmation requirement.
  // Note: this is a client-side signal, not a server-verified one — see
  // CONFIGURATION.md for why (Calendly webhooks need a paid plan).
  window.addEventListener("message", function (e) {
    if (e.origin !== "https://calendly.com") return;
    if (!e.data || typeof e.data.event !== "string" || e.data.event.indexOf("calendly.") !== 0) return;

    if (e.data.event === "calendly.page_height" && calendlyContainerEl) {
      var h = e.data.payload && e.data.payload.height;
      var iframe = calendlyContainerEl.querySelector("iframe");
      if (h && iframe) iframe.style.height = h + "px";
      return;
    }

    if (e.data.event === "calendly.event_scheduled") {
      var payload = e.data.payload || {};
      var eventUri = payload.event && payload.event.uri;
      var inviteeUri = payload.invitee && payload.invitee.uri;
      track("booking_confirmed", { objective: fields.objective });
      postJSON("/api/lead", {
        id: state.leadId,
        consent: true,
        calendlyConfirmed: true,
        calendlyEventUri: eventUri || "",
        calendlyInviteeUri: inviteeUri || "",
      }).catch(function () {});
      showSuccess();
    }
  });

  function showSuccess() {
    if (successTextEl) {
      successTextEl.innerHTML =
        "Tu sesión estratégica quedó agendada con éxito." +
        "<br /><br />Recibirás la confirmación y el enlace de Google Meet por correo electrónico.";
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

  function isBookingOpen() {
    return Boolean(window.MG && window.MG.isBookingOpen && window.MG.isBookingOpen());
  }
  function openVideoModal() {
    if (isBookingOpen()) return;
    videoModal.hidden = false;
    document.body.style.overflow = "hidden";
    track("video_modal_open", {});
  }
  function closeVideoModal() {
    videoModal.hidden = true;
    if (modalVideoEl) modalVideoEl.pause();
    // Don't clear the lock if the booking modal is the one holding it —
    // this fires on mg:booking-open too (see below), right as that
    // modal sets its own overflow:hidden.
    if (!isBookingOpen()) document.body.style.overflow = "";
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

  // Once per browser session, 8s after load, unless the booking/
  // application flow is already open (checked again at fire time, not
  // just at schedule time, since the user may open it during the wait).
  var SHOWN_KEY = "mg_bsl_modal_shown";
  try {
    if (!sessionStorage.getItem(SHOWN_KEY)) {
      window.setTimeout(function () {
        if (sessionStorage.getItem(SHOWN_KEY)) return;
        sessionStorage.setItem(SHOWN_KEY, "1");
        if (isBookingOpen()) return;
        openVideoModal();
      }, 8000);
    }
  } catch (e) {
    // sessionStorage unavailable (private browsing) — skip rather than
    // risk showing the modal on every single page view instead.
  }
})();
