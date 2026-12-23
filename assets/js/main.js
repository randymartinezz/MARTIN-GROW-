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
/*  Corporate sales WhatsApp — every [data-wa-link] opens the official */
/*  wa.me Click-to-Chat with the greeting prefilled (the visitor can   */
/*  edit it before sending). The number comes from the page's         */
/*  <meta name="mg:sales-whatsapp"> and, when set, from the server's   */
/*  MG_SALES_WHATSAPP via /api/config. Clicks are counted with only    */
/*  the button's context, never the visitor's data.                    */
/* ================================================================== */
(function salesWhatsApp() {
  "use strict";
  var GREETING = "Hola, equipo de MARTIN GROW®. Me gustaría conocer más sobre sus servicios de transformación digital.";
  var links = document.querySelectorAll("[data-wa-link]");
  if (!links.length) return;

  function digits(v) {
    var d = String(v || "").replace(/\D/g, "");
    return d.length >= 8 && d.length <= 15 ? d : "";
  }
  function apply(number) {
    if (!number) return;
    var href = "https://wa.me/" + number + "?text=" + encodeURIComponent(GREETING);
    for (var i = 0; i < links.length; i++) links[i].setAttribute("href", href);
  }

  var meta = document.querySelector('meta[name="mg:sales-whatsapp"]');
  apply(digits(meta && meta.getAttribute("content")));

  if (window.fetch) {
    var load = function () {
      fetch("/api/config", { headers: { Accept: "application/json" } })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (cfg) { apply(digits(cfg && cfg.salesWhatsapp && cfg.salesWhatsapp.number)); })
        .catch(function () {});
    };
    if ("requestIdleCallback" in window) window.requestIdleCallback(load, { timeout: 3000 });
    else setTimeout(load, 1500);
  }

  var track = window.MG && window.MG.track ? window.MG.track : function () {};
  for (var j = 0; j < links.length; j++) {
    links[j].addEventListener("click", function (e) {
      track("whatsapp_click", { context: e.currentTarget.getAttribute("data-wa-link") || "link" });
    });
  }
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
  var scheduleLoadingEl = modal.querySelector("[data-schedule-loading]");
  var calendlyContainerEl = modal.querySelector("[data-calendly-container]");
  var scheduleFallbackEl = modal.querySelector("[data-schedule-fallback]");
  var scheduleFallbackTextEl = modal.querySelector("[data-schedule-fallback-text]");
  var scheduleOpenTabEl = modal.querySelector("[data-schedule-open-tab]");

  var PROGRESS_STEPS = [
    "q-name", "q-email", "q-phone", "q-company", "q-industry",
    "q-stage", "q-objectives", "q-timeline", "q-site", "consent", "schedule",
  ];
  var CALENDLY_WIDGET_SRC = "https://assets.calendly.com/assets/external/widget.js";
  var WHATSAPP_CONSENT_VERSION = "whatsapp-consent-v1";

  var state = { leadId: null, scheduleInitialized: false, scheduleHeightConfirmed: false };
  var fields = {
    name: "", email: "", phone: "", company: "",
    industry: "", stage: "", objectives: [], timeline: "", instagram: "", website: "",
    hp: "",
    whatsappConsent: false, whatsappConsentedAt: "", whatsappConsentVersion: "",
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
  }
  function closeModal() {
    modal.hidden = true;
    document.body.style.overflow = "";
    if (lastTrigger && lastTrigger.focus) lastTrigger.focus();
  }
  function resetFlow() {
    state = { leadId: null, scheduleInitialized: false, scheduleHeightConfirmed: false };
    fields = {
      name: "", email: "", phone: "", company: "",
      industry: "", stage: "", objectives: [], timeline: "", instagram: "", website: "",
      hp: "",
      whatsappConsent: false, whatsappConsentedAt: "", whatsappConsentVersion: "",
    };
    Array.prototype.forEach.call(modal.querySelectorAll(".booking-input"), function (el) {
      el.value = "";
    });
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
    var closeTrigger = e.target.closest("[data-booking-close]");
    if (closeTrigger) {
      e.preventDefault();
      closeModal();
      if (closeTrigger.hasAttribute("data-return-home")) {
        var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        window.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
      }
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
    var focusable =
      active.querySelector("input, textarea") ||
      active.querySelector(".booking-choice") ||
      active.querySelector("button");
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

  // Choice groups double as single-select (industry, stage, timeline) or,
  // when data-multi is set, a capped multi-select (objectives, up to 3) —
  // each stores its value(s) on `fields` under its own data-field-group key.
  Array.prototype.forEach.call(modal.querySelectorAll(".booking-choices[data-field-group]"), function (group) {
    var key = group.getAttribute("data-field-group");
    var maxMulti = parseInt(group.getAttribute("data-multi") || "0", 10);
    if (maxMulti > 0) {
      fields[key] = [];
      Array.prototype.forEach.call(group.querySelectorAll(".booking-choice"), function (btn) {
        btn.addEventListener("click", function () {
          var val = btn.getAttribute("data-value");
          var idx = fields[key].indexOf(val);
          if (idx !== -1) {
            fields[key].splice(idx, 1);
            btn.setAttribute("aria-pressed", "false");
          } else {
            if (fields[key].length >= maxMulti) return;
            fields[key].push(val);
            btn.setAttribute("aria-pressed", "true");
          }
        });
      });
    } else {
      Array.prototype.forEach.call(group.querySelectorAll(".booking-choice"), function (btn) {
        btn.addEventListener("click", function () {
          Array.prototype.forEach.call(group.querySelectorAll(".booking-choice"), function (b) {
            b.setAttribute("aria-pressed", b === btn ? "true" : "false");
          });
          fields[key] = btn.getAttribute("data-value");
        });
      });
    }
  });

  function validateStep(key) {
    var err = modal.querySelector('[data-step-error="' + key + '"]');
    function fail(msg) {
      if (err) { err.textContent = msg; err.hidden = false; }
      return false;
    }
    function pass() {
      if (err) err.hidden = true;
      return true;
    }
    if (key === "q-name") {
      var name = valueOf("booking-name");
      fields.hp = valueOf("booking-hp");
      if (!name) return fail("Agrega tu nombre completo.");
      fields.name = name;
      return pass();
    }
    if (key === "q-email") {
      var email = valueOf("booking-email");
      if (!isValidEmail(email)) return fail("Ingresa un correo electrónico válido.");
      fields.email = email;
      return pass();
    }
    if (key === "q-phone") {
      var phone = valueOf("booking-phone");
      if (phone.replace(/[^\d]/g, "").length < 7) return fail("Ingresa un número de WhatsApp válido, con código de país.");
      fields.phone = phone;
      return pass();
    }
    if (key === "q-company") {
      var company = valueOf("booking-company");
      if (!company) return fail("Agrega el nombre de tu negocio.");
      fields.company = company;
      return pass();
    }
    if (key === "q-industry") {
      if (!fields.industry) return fail("Selecciona el sector de tu negocio.");
      return pass();
    }
    if (key === "q-stage") {
      if (!fields.stage) return fail("Selecciona la etapa de tu negocio.");
      return pass();
    }
    if (key === "q-objectives") {
      if (!fields.objectives || !fields.objectives.length) return fail("Selecciona al menos una opción.");
      return pass();
    }
    if (key === "q-timeline") {
      if (!fields.timeline) return fail("Selecciona cuándo te gustaría comenzar.");
      return pass();
    }
    if (key === "q-site") {
      var igRaw = valueOf("booking-instagram")
        .replace(/^@/, "")
        .replace(/^https?:\/\//i, "")
        .replace(/^(www\.)?instagram\.com\//i, "")
        .replace(/\/+$/, "")
        .trim();
      if (igRaw && !/^[A-Za-z0-9._]{1,30}$/.test(igRaw)) {
        return fail("Ese usuario de Instagram no parece válido.");
      }
      fields.instagram = igRaw ? "https://instagram.com/" + igRaw : "";

      var webRaw = valueOf("booking-website");
      if (webRaw) {
        var normalizedWeb = /^https?:\/\//i.test(webRaw) ? webRaw : "https://" + webRaw;
        if (!/^https?:\/\/[^\s.]+\.[^\s]{2,}$/i.test(normalizedWeb)) {
          return fail("Ingresa un sitio web válido, por ejemplo https://tunegocio.com");
        }
        fields.website = normalizedWeb;
      } else {
        fields.website = "";
      }
      return pass();
    }
    return true;
  }

  Array.prototype.forEach.call(modal.querySelectorAll("[data-step-next]"), function (btn) {
    btn.addEventListener("click", function () {
      var currentStep = btn.closest("[data-step]");
      var currentKey = currentStep ? currentStep.getAttribute("data-step") : null;
      if (currentKey && !validateStep(currentKey)) return;
      var nextKey = btn.getAttribute("data-step-next");
      if (currentKey === "q-site") {
        track("lead_qualified", {
          industry: fields.industry,
          stage: fields.stage,
          timeline: fields.timeline,
          objectives: fields.objectives.join(","),
        });
      }
      showPanel(nextKey);
    });
  });

  // Keyboard navigation — Enter on a single-line text field advances the
  // same as clicking that step's "Continuar" button.
  modal.addEventListener("keydown", function (e) {
    if (e.key !== "Enter" || e.target.tagName !== "INPUT") return;
    var activeStep = e.target.closest("[data-step].is-active");
    var nextBtn = activeStep && activeStep.querySelector("[data-step-next]");
    if (nextBtn) {
      e.preventDefault();
      nextBtn.click();
    }
  });

  /* ------------------------- WhatsApp consent ------------------------ */
  // initCalendly() is chained after submitApplication() resolves (not
  // fired in parallel) so state.leadId is set before the widget is
  // created — the widget's utm_content is set at creation time only,
  // and the Calendly webhook (api/calendly-webhook.js) needs it to
  // correlate a confirmed booking back to this lead. Storage failures
  // still resolve (not reject), so scheduling is never blocked by it.
  function proceedToSchedule() {
    showPanel("schedule");
    submitApplication().then(initCalendly, initCalendly);
  }
  var consentAcceptBtn = modal.querySelector("[data-consent-accept]");
  var consentDeclineBtn = modal.querySelector("[data-consent-decline]");
  function recordConsent(accepted) {
    fields.whatsappConsent = accepted;
    fields.whatsappConsentedAt = new Date().toISOString();
    fields.whatsappConsentVersion = WHATSAPP_CONSENT_VERSION;
    track("whatsapp_consent", { consent: accepted });
    proceedToSchedule();
  }
  if (consentAcceptBtn) consentAcceptBtn.addEventListener("click", function () { recordConsent(true); });
  if (consentDeclineBtn) consentDeclineBtn.addEventListener("click", function () { recordConsent(false); });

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
      industry: fields.industry,
      stage: fields.stage,
      objectives: fields.objectives,
      timeline: fields.timeline,
      instagram: fields.instagram,
      website: fields.website,
      source: "martingrow.com",
      hp: fields.hp || "",
      whatsappConsent: fields.whatsappConsent === true,
      whatsappConsentedAt: fields.whatsappConsentedAt || "",
      whatsappConsentVersion: fields.whatsappConsentVersion || "",
    };
    track("lead_submitted", { industry: fields.industry, stage: fields.stage, timeline: fields.timeline });
    // Resolves (never rejects) regardless of outcome — storage/email
    // are best-effort and must never block the visitor from reaching
    // Calendly, nor the caller's chained initCalendly() from running.
    return postJSON("/api/lead", payload)
      .then(function (res) {
        if (res && res.id) state.leadId = res.id;
      })
      .catch(function () {});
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

  // Appends the embed-customization params Calendly's docs support
  // (hiding the event-type details panel, matching the site's neutral
  // palette) without disturbing anything already in the URL/query.
  function withEmbedParams(url) {
    var params = [
      "hide_event_type_details=1",
      "background_color=f6f1e7",
      "text_color=241d13",
      "primary_color=c9b183",
    ];
    var sep = url.indexOf("?") === -1 ? "?" : "&";
    return url + sep + params.join("&");
  }

  // Calendly's own page, for the "open in a new tab" fallback. Carries the
  // same lead id and prefill as the embed, so a booking made there is still
  // matched to this application.
  function directCalendlyUrl(url) {
    var params = {
      name: fields.name,
      email: fields.email,
      utm_source: "martingrow_site",
      utm_campaign: "booking_modal",
      utm_content: state.leadId || "",
    };
    var query = Object.keys(params)
      .filter(function (k) { return params[k]; })
      .map(function (k) { return k + "=" + encodeURIComponent(params[k]); })
      .join("&");
    return url + (url.indexOf("?") === -1 ? "?" : "&") + query;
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
              url: withEmbedParams(calendlyUrl),
              parentElement: calendlyContainerEl,
              prefill: { name: fields.name, email: fields.email },
              // utmContent carries this lead's id into Calendly's
              // invitee.created webhook payload (payload.tracking.
              // utm_content) — api/calendly-webhook.js reads it back to
              // know which lead a confirmed booking belongs to. Omitted
              // when storage failed/isn't configured and leadId is null.
              utm: Object.assign(
                { utmSource: "martingrow_site", utmCampaign: "booking_modal" },
                state.leadId ? { utmContent: state.leadId } : {}
              ),
            });
            // Watchdog — if Calendly never reports a usable height (the
            // resize listener below depends on its postMessage payload
            // format, which has changed before), don't leave visitors
            // staring at a calendar clipped down to a blank sliver.
            window.setTimeout(function () {
              if (!state.scheduleHeightConfirmed) {
                showScheduleFallback("No pudimos mostrar el calendario correctamente.", directCalendlyUrl(calendlyUrl));
              }
            }, 8000);
          })
          .catch(function () {
            showScheduleFallback("No pudimos cargar el calendario en este momento.", directCalendlyUrl(calendlyUrl));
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
      // Root cause of the invisible-calendar bug: Calendly's current
      // widget sends payload.height already suffixed with "px" (e.g.
      // "602px"), not a bare number. Appending "px" to that produced an
      // invalid CSS value ("602pxpx"), which browsers silently reject —
      // so the iframe never grew past its default ~150px intrinsic
      // height, clipping the whole calendar grid and time slots below
      // the header out of view. parseFloat handles that string, a bare
      // number, or a plain numeric string alike.
      var h = parseFloat(e.data.payload && e.data.payload.height);
      var iframe = calendlyContainerEl.querySelector("iframe");
      if (h && iframe) {
        iframe.style.height = h + "px";
        state.scheduleHeightConfirmed = true;
      }
      return;
    }

    if (e.data.event === "calendly.event_scheduled") {
      var payload = e.data.payload || {};
      var eventUri = payload.event && payload.event.uri;
      var inviteeUri = payload.invitee && payload.invitee.uri;
      track("booking_confirmed", { industry: fields.industry, stage: fields.stage });
      postJSON("/api/lead", {
        id: state.leadId,
        calendlyConfirmed: true,
        calendlyEventUri: eventUri || "",
        calendlyInviteeUri: inviteeUri || "",
      }).catch(function () {});
      showSuccess();
    }
  });

  // Copy lives in the static markup (index.html) — this just surfaces it.
  function showSuccess() {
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
/*  BSL video — poster/player for the permanent inline "watch how it   */
/*  works" section. Plays on tap, or automatically (muted) once 60%    */
/*  of it is visible, pausing again when it scrolls out of view.       */
/* ================================================================== */
(function bslVideo() {
  "use strict";
  var track = window.MG && window.MG.track ? window.MG.track : function () {};

  var VISIBILITY_THRESHOLD = 0.6;
  var prefersReducedMotion = Boolean(
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
  var saveData = Boolean(navigator.connection && navigator.connection.saveData);
  var allowAutoplay = !prefersReducedMotion && !saveData && "IntersectionObserver" in window;

  var MUTE_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9v6h4l5 5V4L7 9H3z"/><line x1="16" y1="9" x2="22" y2="15"/><line x1="22" y1="9" x2="16" y2="15"/></svg>';
  var UNMUTE_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9v6h4l5 5V4L7 9H3z"/><path d="M16 9a4 4 0 010 6"/><path d="M19 7a7.5 7.5 0 010 10"/></svg>';

  function pauseOthers(activeEl) {
    Array.prototype.forEach.call(document.querySelectorAll("[data-video-el]"), function (v) {
      if (v !== activeEl && !v.paused) v.pause();
    });
  }

  Array.prototype.forEach.call(document.querySelectorAll("[data-video-player]"), function (player) {
    var playBtn = player.querySelector("[data-video-play]");
    var videoEl = player.querySelector("[data-video-el]");
    var muteBtn = player.querySelector("[data-video-mute]");
    if (!playBtn || !videoEl) return;

    var userPaused = false;
    var pausingFromObserver = false;
    var soundPreferenceSet = false; // true once the visitor touches the mute toggle

    function reveal() {
      player.setAttribute("data-playing", "true");
      videoEl.hidden = false;
      playBtn.hidden = true;
    }

    function attemptAutoplay() {
      if (!allowAutoplay || userPaused) return;
      if (!soundPreferenceSet) videoEl.muted = true;
      var playResult = videoEl.play();
      if (playResult && typeof playResult.then === "function") {
        playResult.then(reveal).catch(function () {
          // Autoplay blocked by the browser — leave the poster + play
          // button in place so the visitor can start it manually.
        });
      } else {
        reveal();
      }
    }

    playBtn.addEventListener("click", function () {
      pauseOthers(videoEl);
      reveal();
      userPaused = false;
      videoEl.play().catch(function () {});
      track("video_play", { context: "inline" });
    });

    videoEl.addEventListener("ended", function () {
      track("video_complete", { context: "inline" });
    });

    videoEl.addEventListener("play", function () {
      userPaused = false;
    });
    videoEl.addEventListener("pause", function () {
      if (pausingFromObserver) {
        pausingFromObserver = false;
        return;
      }
      userPaused = true;
    });

    if (muteBtn) {
      var updateMuteButton = function () {
        var muted = videoEl.muted;
        muteBtn.setAttribute("aria-label", muted ? "Activar sonido" : "Silenciar");
        muteBtn.setAttribute("data-muted", muted ? "true" : "false");
        muteBtn.innerHTML = muted ? MUTE_ICON : UNMUTE_ICON;
      };
      updateMuteButton();
      muteBtn.addEventListener("click", function () {
        soundPreferenceSet = true;
        videoEl.muted = !videoEl.muted;
        updateMuteButton();
      });
      videoEl.addEventListener("volumechange", updateMuteButton);
    }

    // Auto-hide the native playback controls (play/pause, ±10s skip,
    // scrubber) 1.5s after playback starts or the last interaction, and
    // bring them back on hover/tap — browsers expose no API to retime
    // their own internal hide timer, so this toggles the standard
    // `controls` attribute itself rather than touching UA-internal UI.
    // The custom mute button above is a separate overlay and is never
    // hidden, so sound stays reachable regardless of this state.
    if (videoEl.controls) {
      var CONTROLS_HIDE_DELAY = 1500;
      var controlsHideTimer = null;

      var scheduleControlsHide = function () {
        if (controlsHideTimer) clearTimeout(controlsHideTimer);
        controlsHideTimer = setTimeout(function () {
          if (!videoEl.paused) videoEl.controls = false;
        }, CONTROLS_HIDE_DELAY);
      };
      var showControls = function () {
        videoEl.controls = true;
        if (!videoEl.paused) {
          scheduleControlsHide();
        } else if (controlsHideTimer) {
          clearTimeout(controlsHideTimer);
          controlsHideTimer = null;
        }
      };

      videoEl.addEventListener("play", showControls);
      videoEl.addEventListener("pause", function () {
        if (controlsHideTimer) {
          clearTimeout(controlsHideTimer);
          controlsHideTimer = null;
        }
        videoEl.controls = true;
      });

      ["mousemove", "touchstart", "touchmove", "click", "keydown"].forEach(function (evt) {
        player.addEventListener(
          evt,
          function () {
            if (videoEl.hidden) return;
            showControls();
          },
          { passive: true }
        );
      });
    }

    if (allowAutoplay) {
      var observer = new IntersectionObserver(
        function (entries) {
          entries.forEach(function (entry) {
            if (entry.isIntersecting && entry.intersectionRatio >= VISIBILITY_THRESHOLD) {
              if (videoEl.paused) attemptAutoplay();
            } else if (!videoEl.paused) {
              pausingFromObserver = true;
              videoEl.pause();
            }
          });
        },
        { threshold: [0, VISIBILITY_THRESHOLD] }
      );
      observer.observe(player);
      window.addEventListener("pagehide", function () {
        observer.disconnect();
      });
    }
  });
})();
