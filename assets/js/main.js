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

    // Slides 2-5 are fetched once the page has loaded, well before their
    // first turn, so they never compete with the first paint.
    var loadSlides = function () {
      slides.forEach(function (s) {
        var src = s.getAttribute("data-bg");
        if (src) s.style.backgroundImage = "url('" + src + "')";
      });
    };
    if (document.readyState === "complete") loadSlides();
    else window.addEventListener("load", loadSlides);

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
/*  Floating video. Closed while the visitor is still on the Hero;    */
/*  the first scroll down opens it above the WhatsApp button, playing */
/*  muted. Sound and full screen are the visitor's choice, and the X  */
/*  closes it for the rest of the visit to the page.                  */
/* ================================================================== */
(function floatingVideo() {
  "use strict";
  var box = document.getElementById("video-float");
  if (!box) return;
  var track = window.MG && window.MG.track ? window.MG.track : function () {};
  var video = box.querySelector("[data-video-el]");
  var playBtn = box.querySelector("[data-video-play]");
  var muteBtn = box.querySelector("[data-video-mute]");
  var fullBtn = box.querySelector("[data-video-full]");
  var frame = box.querySelector(".video-float__frame");
  var modal = document.getElementById("booking-modal");
  var reduce = Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  var saveData = Boolean(navigator.connection && navigator.connection.saveData);
  var opened = false;

  function icon(body) {
    return '<svg viewBox="0 0 24 24" aria-hidden="true">' + body + "</svg>";
  }
  var PLAY = icon('<polygon points="8 5 19 12 8 19"/>');
  var PAUSE = icon('<line x1="9" y1="5.5" x2="9" y2="18.5"/><line x1="15" y1="5.5" x2="15" y2="18.5"/>');
  var MUTED = icon('<path d="M3 9v6h4l5 5V4L7 9H3z"/><line x1="16" y1="9" x2="22" y2="15"/><line x1="22" y1="9" x2="16" y2="15"/>');
  var SOUND = icon('<path d="M3 9v6h4l5 5V4L7 9H3z"/><path d="M16 9a4 4 0 010 6"/><path d="M19 7a7.5 7.5 0 010 10"/>');
  fullBtn.innerHTML = icon('<polyline points="4 9 4 4 9 4"/><polyline points="20 9 20 4 15 4"/><polyline points="4 15 4 20 9 20"/><polyline points="20 15 20 20 15 20"/>');

  function paint() {
    playBtn.innerHTML = video.paused ? PLAY : PAUSE;
    playBtn.setAttribute("aria-label", video.paused ? "Reproducir" : "Pausar");
    muteBtn.innerHTML = video.muted ? MUTED : SOUND;
    muteBtn.setAttribute("aria-label", video.muted ? "Activar sonido" : "Silenciar");
  }
  function play() {
    var p = video.play();
    // Refused (for example iPhone low power mode): the poster and the
    // play button stay, and one tap starts it.
    if (p && p.catch) p.catch(paint);
  }
  function toggle() {
    if (video.paused) {
      play();
      track("video_play", { context: "float" });
    } else {
      video.pause();
    }
  }
  ["play", "pause", "ended", "volumechange"].forEach(function (type) {
    video.addEventListener(type, paint);
  });
  video.addEventListener("ended", function () { track("video_complete", { context: "float" }); });
  video.addEventListener("loadedmetadata", function () {
    if (video.videoWidth && video.videoHeight) frame.style.aspectRatio = video.videoWidth + " / " + video.videoHeight;
  });
  // No file, no window: an empty box would only be in the way.
  video.addEventListener("error", function () { box.hidden = true; });

  playBtn.addEventListener("click", toggle);
  video.addEventListener("click", toggle);
  muteBtn.addEventListener("click", function () {
    video.muted = !video.muted;
    if (!video.muted && video.paused) play();
    track("video_sound", { on: !video.muted });
  });
  fullBtn.addEventListener("click", function () {
    var enter = video.requestFullscreen || video.webkitRequestFullscreen || video.webkitEnterFullscreen;
    if (!enter) return;
    try {
      var p = enter.call(video);
      if (p && p.catch) p.catch(function () {});
    } catch (e) { /* iPhone before the file has loaded: the next tap works. */ }
    track("video_fullscreen", {});
  });
  // Full screen shows the browser's own controls (seek bar, exit).
  ["fullscreenchange", "webkitfullscreenchange"].forEach(function (type) {
    document.addEventListener(type, function () {
      video.controls = (document.fullscreenElement || document.webkitFullscreenElement) === video;
    });
  });

  function close() {
    video.pause();
    box.classList.remove("is-in");
    box.hidden = true;
    track("video_close", {});
  }
  box.querySelector("[data-video-close]").addEventListener("click", close);
  box.addEventListener("keydown", function (e) { if (e.key === "Escape") close(); });

  function open() {
    if (opened) return;
    opened = true;
    window.removeEventListener("scroll", onScroll);
    video.poster = video.getAttribute("data-poster");
    video.muted = true;
    box.hidden = false;
    paint();
    // Two frames so the entrance transition has a starting point.
    window.requestAnimationFrame(function () {
      window.requestAnimationFrame(function () { box.classList.add("is-in"); });
    });
    if (!reduce && !saveData) play();
    track("video_open", { context: "float" });
  }
  // The short wait ignores a scroll position the browser restores on
  // reload, which the script in <head> sends straight back to the top.
  function onScroll() {
    if (window.scrollY > 24) window.setTimeout(function () { if (window.scrollY > 24) open(); }, 120);
  }
  window.addEventListener("scroll", onScroll, { passive: true });

  // The booking form comes first: no video sound behind it.
  if (modal && "MutationObserver" in window) {
    var resume = false;
    new MutationObserver(function () {
      if (!modal.hidden) {
        resume = !video.paused;
        video.pause();
      } else if (resume && !box.hidden) {
        resume = false;
        play();
      }
    }).observe(modal, { attributes: true, attributeFilter: ["hidden"] });
  }
})();

/* ================================================================== */
/*  Card groups. On phones each [data-carousel] scrolls sideways with  */
/*  native CSS scroll-snap; this only adds position dots and previous/ */
/*  next buttons, and makes the list reachable by keyboard while it    */
/*  actually scrolls. Without JavaScript the swipe still works.        */
/* ================================================================== */
(function carousels() {
  "use strict";
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function arrow(points) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="' + points + '"/></svg>';
  }

  Array.prototype.forEach.call(document.querySelectorAll("[data-carousel]"), function (list) {
    var cards = Array.prototype.slice.call(list.children);
    var name = list.getAttribute("aria-label") || "";
    var nav = document.createElement("div");
    nav.className = "carousel-nav";
    nav.hidden = true;
    nav.innerHTML =
      '<span class="carousel-nav__dots" aria-hidden="true">' + cards.map(function () { return "<i></i>"; }).join("") + "</span>" +
      '<span class="carousel-nav__btns"><button type="button">' + arrow("15 18 9 12 15 6") + '</button><button type="button">' + arrow("9 18 15 12 9 6") + "</button></span>";
    list.insertAdjacentElement("afterend", nav);
    var dots = nav.querySelectorAll("i");
    var buttons = nav.querySelectorAll("button");
    buttons[0].setAttribute("aria-label", "Anterior: " + name);
    buttons[1].setAttribute("aria-label", "Siguiente: " + name);

    var index = 0;
    var aim = -1; // where the buttons are heading, so quick taps add up
    var ticking = false;
    function step() { return cards.length > 1 ? cards[1].offsetLeft - cards[0].offsetLeft : 0; }
    function update() {
      ticking = false;
      var max = list.scrollWidth - list.clientWidth;
      var scrolls = max > 4;
      nav.hidden = !scrolls;
      if (scrolls) list.setAttribute("tabindex", "0");
      else list.removeAttribute("tabindex");
      if (!scrolls) return;
      // At the end of the track the last card is current, even though a
      // wider screen cannot bring it all the way to the left edge.
      index = list.scrollLeft >= max - 4 ? cards.length - 1 : Math.min(cards.length - 1, Math.round(list.scrollLeft / step()));
      for (var i = 0; i < dots.length; i++) dots[i].className = i === index ? "is-on" : "";
      if (index === aim) aim = -1;
      buttons[0].setAttribute("aria-disabled", String(index === 0));
      buttons[1].setAttribute("aria-disabled", String(index === cards.length - 1));
    }
    function go(delta) {
      aim = Math.max(0, Math.min(cards.length - 1, (aim < 0 ? index : aim) + delta));
      list.scrollTo({ left: aim * step(), behavior: reduce ? "auto" : "smooth" });
    }
    buttons[0].addEventListener("click", function () { go(-1); });
    buttons[1].addEventListener("click", function () { go(1); });
    function schedule() {
      if (!ticking) { ticking = true; window.requestAnimationFrame(update); }
    }
    list.addEventListener("scroll", schedule, { passive: true });
    list.addEventListener("touchstart", function () { aim = -1; }, { passive: true });
    window.addEventListener("resize", schedule);
    update();
  });
})();

/* Footer background clip: downloaded and played only while it is on
   screen, and never when the visitor asked for less motion. */
(function ambientVideo() {
  "use strict";
  var video = document.querySelector("[data-ambient-video]");
  if (!video || !("IntersectionObserver" in window)) return;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  new IntersectionObserver(function (entries) {
    if (entries[entries.length - 1].isIntersecting) {
      var p = video.play();
      if (p && p.catch) p.catch(function () {});
    } else {
      video.pause();
    }
  }, { rootMargin: "200px" }).observe(video);
})();

/* ------------------------------------------------------------------ */
/*  One mascot, one trip down the page. It sits on a hero card; the    */
/*  first scroll makes it jump, open a parachute and float on screen,  */
/*  lower as the page goes down, until it lands on the closing panel.  */
/*  It never climbs back: scrolling up only leaves it hovering, and    */
/*  after landing it stays below until the page is reloaded.           */
/*  Without JavaScript, or with reduced motion, both simply stand.     */
/* ------------------------------------------------------------------ */
(function mascotTrip() {
  "use strict";
  var seat = document.querySelector(".hero-sit");
  var spot = document.querySelector(".mascot");
  if (!seat || !spot) return;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  var dir = "assets/images/site/";
  var fly = document.createElement("div");
  fly.className = "mascot-fly";
  fly.hidden = true;
  fly.setAttribute("aria-hidden", "true");
  fly.innerHTML =
    '<div class="mascot-fly__sway"><div class="mascot-fly__chute">' +
    '<svg viewBox="-60 -67 220 160"><path d="M-53-58 16 88M-33-51 16 88M10-47 16 88M153-58 84 88M133-51 84 88M90-47 84 88"/></svg>' +
    '<img src="' + dir + 'mascot-chute.webp" alt="" width="480" height="298" /></div>' +
    '<div class="mascot-fly__body"><img src="' + dir + 'mascot.webp" alt="" width="381" height="640" /></div></div>';
  document.body.appendChild(fly);
  spot.classList.add("is-away");
  var sway = fly.firstChild;
  var chute = sway.firstChild;
  var body = sway.lastChild;

  var state = "seat"; // seat, fly, land, fold
  var since = 0; // when the current state began
  var last = 0;
  var best = 0; // furthest progress, 0 to 1
  var pos = null; // eased x, y (figure's top left) and scale
  var from = null; // offset from the landing spot when landing began
  var hidden = false; // took off before the seated pose was reached

  function clamp(n) { return Math.max(0, Math.min(1, n)); }
  function mix(a, b, t) { return a + (b - a) * t; }
  function smooth(t) { t = clamp(t); return t * t * (3 - 2 * t); }

  function seatAt(width) {
    var r = seat.getBoundingClientRect();
    return { x: r.left, y: r.top, s: r.width / width };
  }

  /* Where the parachute should be for the furthest scroll reached. */
  function route(r) {
    var vw = document.documentElement.clientWidth;
    var vh = window.innerHeight;
    var top = window.scrollY;
    var max = document.documentElement.scrollHeight - vh;
    // Touchdown: the spot is a little below the middle of the screen.
    var end = Math.max(1, Math.min(max - 2, r.bottom + top - vh * 0.62));
    best = Math.max(best, clamp(top / end));
    var wide = vw >= 1024;
    var s = mix(0.7, 1, best);
    var x = vw * (wide ? 0.9 + 0.03 * Math.sin(best * 8) : 0.78 - 0.07 * Math.sin(best * 9)) - (r.width * s) / 2;
    var y = vh * mix(wide ? 0.3 : 0.39, 0.42, best);
    var home = smooth((best - 0.7) / 0.3);
    return { x: mix(x, r.left, home), y: mix(y, r.top + top - end, home), s: s };
  }

  function draw(p, tilt, open, turn) {
    fly.style.transform = "translate3d(" + p.x.toFixed(2) + "px," + p.y.toFixed(2) + "px,0) scale(" + p.s.toFixed(4) + ")";
    sway.style.transform = "rotate(" + tilt.toFixed(2) + "deg)";
    chute.style.transform = "scale(" + open.toFixed(3) + ")";
    body.style.transform = turn === 1 ? "" : "scaleX(" + turn.toFixed(3) + ")";
  }

  function frame(now) {
    var dt = Math.min(64, now - last);
    last = now;
    var t = now - since;
    var r = spot.getBoundingClientRect();
    var tilt = 5 * Math.sin(now / 750);

    if (state === "fly") {
      var aim = route(r);
      var k = 1 - Math.exp(-dt / 170);
      pos.x = mix(pos.x, aim.x, k);
      pos.y = mix(pos.y, aim.y, k);
      pos.s = mix(pos.s, aim.s, k);
      // Leaving the card: a hop, half a turn, then the parachute opens.
      var out = smooth(t / 950);
      var start = seatAt(r.width);
      var hop = Math.sin(Math.PI * clamp(t / 700)) * r.width * 0.55;
      var q = clamp((t - 280) / 420);
      var open = q <= 0 ? 0 : 1 + 2.4 * Math.pow(q - 1, 3) + 1.4 * Math.pow(q - 1, 2);
      // The half turn never goes edge-on, which would show a flat picture.
      var turn = -Math.cos(Math.PI * smooth((t - 120) / 260));
      turn = (turn < 0 ? -1 : 1) * Math.max(0.4, Math.abs(turn));
      draw({ x: mix(start.x, pos.x, out), y: mix(start.y, pos.y, out) - hop, s: mix(start.s, pos.s, out) },
        tilt * out, Math.max(0, open), turn);
      if (hidden) fly.style.opacity = clamp(t / 250);
      if (best >= 1 && t > 1000) {
        state = "land";
        since = now;
        from = { x: pos.x - r.left, y: pos.y - r.top, s: pos.s };
      }
    } else if (state === "land") {
      var e = smooth(t / 800);
      draw({ x: r.left + from.x * (1 - e), y: r.top + from.y * (1 - e), s: mix(from.s, 1, e) }, tilt * (1 - e), 1, 1);
      if (t >= 800) {
        state = "fold";
        since = now;
        body.hidden = true;
        spot.classList.remove("is-away");
        spot.classList.add("is-landed");
      }
    } else {
      // Down: the empty parachute sinks behind it and fades.
      var f = smooth(t / 650);
      draw({ x: r.left, y: r.top, s: 1 }, 0, 1, 1);
      chute.style.transform = "translate(" + 14 * f + "%," + 58 * f + "%) rotate(" + 16 * f + "deg) scale(" + (1 - 0.25 * f) + "," + (1 - 0.75 * f) + ")";
      fly.style.opacity = 1 - f;
      if (t >= 650) { fly.remove(); return; }
    }
    window.requestAnimationFrame(frame);
  }

  function takeOff() {
    if (state !== "seat") return;
    window.removeEventListener("scroll", onScroll);
    fly.hidden = false;
    pos = seatAt(spot.getBoundingClientRect().width);
    var figure = seat.querySelector(".hero-sit__figure");
    hidden = Boolean(figure.getAnimations && figure.getAnimations().length);
    seat.classList.add("is-gone"); // invisible, but its place is still measured
    state = "fly";
    since = last = performance.now();
    window.requestAnimationFrame(frame);
  }
  // As with the video, ignore a position the browser restores on reload.
  function onScroll() {
    if (window.scrollY > 24) window.setTimeout(function () { if (window.scrollY > 24) takeOff(); }, 120);
  }
  window.addEventListener("scroll", onScroll, { passive: true });
})();
