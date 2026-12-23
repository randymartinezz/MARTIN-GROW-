/* ====================================================================
   Reflexión de lunes y viernes — a small floating message in the CRM.

   About 3 minutes after the person starts using the panel, and only when
   they are not in the middle of something, it asks the server for the
   day's text and shows it over the current page. It is not a
   notification and shares nothing with the notification center or Web
   Push. The server decides the day and the once-a-day limit
   (api/admin/reflection.js); this file only decides the moment.

   The window is not modal: the page underneath keeps working, focus is
   never taken, and closing it leaves everything as it was.

   In Preview, /admin/?reflexion=ver shows a sample a few seconds after
   entering, any day, without using up the day's reflection.
   ==================================================================== */
(function (root) {
  "use strict";

  var WAIT_MS = 3 * 60 * 1000;  // use of the panel before showing it
  var QUIET_MS = 5 * 1000;      // no clicks, keys or scrolling right before
  var TYPING_MS = 20 * 1000;    // no typing right before
  var TICK_MS = 1000;
  var RETRY_MS = 60 * 1000;     // after a failed request
  var WRONG_DAY_MS = 10 * 60 * 1000;
  var FADE_MS = 450;

  // Calendar day and eligibility in America/Santo_Domingo.
  function dayOf(ms) {
    var p = {};
    new Intl.DateTimeFormat("en-US", { timeZone: "America/Santo_Domingo", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(new Date(ms)).forEach(function (x) { p[x.type] = x.value; });
    return { date: p.year + "-" + p.month + "-" + p.day, eligible: p.weekday === "Mon" || p.weekday === "Fri" };
  }

  if (typeof module === "object" && module.exports) { module.exports = { dayOf: dayOf }; return; }

  var user = null;
  var sample = false;
  var today = null;        // dayOf() of the last tick
  var started = false;     // the person is using the panel today
  var used = 0;            // ms of use counted today
  var lastTick = 0;
  var lastAction = 0;
  var lastTyping = 0;
  var draft = null;        // text box with unsent text
  var asking = false;
  var retryAt = 0;
  var pending = null;      // text received, waiting for a quiet moment
  var card = null;
  var backTo = null;       // where the focus was before entering the card

  function read(storage, key) { try { return root[storage].getItem(key); } catch (e) { return null; } }
  function write(storage, key, value) { try { root[storage].setItem(key, value); } catch (e) {} }
  function seenKey() { return "mg-reflection:" + user; }
  function usedKey() { return "mg-reflection-used:" + user; }

  function editable(el) {
    if (!el || el === document.body || !el.getClientRects().length) return false;
    if (el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
    return el.tagName === "INPUT" && !/^(button|submit|reset|checkbox|radio|range)$/.test(el.type);
  }

  // Anything the reflection must not interrupt.
  function busy(now) {
    if (document.hidden || !document.hasFocus()) return true; // other tab, other app or a file picker
    if (now - lastAction < QUIET_MS || now - lastTyping < TYPING_MS) return true;
    if (editable(document.activeElement)) return true;
    if (draft && draft.isConnected && draft.value && draft.getClientRects().length) return true;
    if (document.querySelector(".admin-modal-backdrop:not([hidden]), body.mg-drawer-open, #user-menu:not([hidden]), .mg-toast")) return true;
    return document.getElementById("view-dashboard").hidden;
  }

  function tick() {
    var now = Date.now();
    var elapsed = Math.min(Math.max(now - lastTick, 0), 2 * TICK_MS);
    lastTick = now;
    var day = dayOf(now);
    if (card) {
      if (day.date !== today.date) close(); // never left on screen past its day
      return;
    }
    if (day.date !== today.date) {
      // A panel left open overnight starts counting with the first action.
      started = false;
      used = 0;
      pending = null;
      retryAt = 0;
      today = day;
    }
    if (!sample && !pending && (!day.eligible || read("localStorage", seenKey()) === day.date)) return;
    if (!started || document.hidden) return;
    used += elapsed;
    write("sessionStorage", usedKey(), day.date + "|" + used);
    if (used < (sample ? QUIET_MS : WAIT_MS) || busy(now)) return;
    if (pending) { open(pending); pending = null; return; }
    if (!asking && now >= retryAt) ask(day.date);
  }

  function ask(date) {
    asking = true;
    fetch("/api/admin/reflection", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sample ? { sample: true } : {}),
    }).then(function (r) {
      if (!r.ok) throw new Error(String(r.status));
      return r.json();
    }).then(function (d) {
      asking = false;
      if (d.show || d.seen) { if (!sample) write("localStorage", seenKey(), d.date); }
      else retryAt = Date.now() + WRONG_DAY_MS; // this device's clock is off
      sample = false;
      if (!d.show || dayOf(Date.now()).date !== date) return;
      // The person may have started something while the text was loading.
      if (busy(Date.now())) pending = d;
      else open(d);
    }).catch(function () {
      asking = false;
      retryAt = Date.now() + RETRY_MS;
    });
  }

  function open(d) {
    backTo = null;
    card = document.createElement("section");
    card.className = "mg-reflection";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "false");
    card.setAttribute("aria-labelledby", "mg-reflection-title");
    card.setAttribute("aria-describedby", "mg-reflection-text");
    card.innerHTML =
      '<button type="button" class="mg-reflection__close" aria-label="Cerrar reflexión">' +
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>' +
      '<div class="mg-reflection__body" role="status"><p class="mg-reflection__title" id="mg-reflection-title"></p><p class="mg-reflection__text" id="mg-reflection-text"></p></div>';
    card.querySelector("button").addEventListener("click", close);
    card.addEventListener("focusin", function (e) {
      if (e.relatedTarget && !this.contains(e.relatedTarget)) backTo = e.relatedTarget;
    });
    document.body.appendChild(card);
    var c = card;
    requestAnimationFrame(function () {
      c.querySelector("#mg-reflection-title").textContent = d.name ? d.name + ", recuerda algo:" : "Recuerda algo:";
      c.querySelector("#mg-reflection-text").textContent = d.text;
      requestAnimationFrame(function () { c.classList.add("is-in"); });
    });
  }

  function close() {
    if (!card) return;
    var c = card;
    card = null;
    if (c.contains(document.activeElement) && backTo && backTo.isConnected) backTo.focus({ preventScroll: true });
    c.classList.remove("is-in");
    c.setAttribute("inert", "");
    setTimeout(function () { c.remove(); }, FADE_MS);
  }

  function init(currentUser) {
    if (user) return; // once per page load; signing out reloads the page
    user = currentUser.username;
    sample = /[?&]reflexion=ver(&|$)/.test(root.location.search);
    today = dayOf(Date.now());
    var saved = (read("sessionStorage", usedKey()) || "").split("|");
    if (saved[0] === today.date) used = Number(saved[1]) || 0;
    started = true;
    lastTick = lastAction = Date.now();

    var passive = { capture: true, passive: true };
    ["pointerdown", "pointermove", "keydown", "wheel", "touchmove", "dragover"].forEach(function (type) {
      document.addEventListener(type, function () { lastAction = Date.now(); started = true; }, passive);
    });
    document.addEventListener("scroll", function () { lastAction = Date.now(); }, passive);
    document.addEventListener("input", function (e) {
      lastTyping = Date.now();
      if (e.target.tagName === "TEXTAREA") draft = e.target;
    }, passive);
    document.addEventListener("keydown", function (e) {
      // A dialog opened on top keeps its own Escape.
      if (!card || document.querySelector(".admin-modal-backdrop:not([hidden])")) return;
      if (e.key === "Escape") close();
      else if (e.key === "Tab" && !e.shiftKey && document.activeElement === document.body) {
        // With nothing focused, the first Tab goes to the X.
        e.preventDefault();
        card.querySelector("button").focus({ preventScroll: true });
      }
    }, true);
    setInterval(tick, TICK_MS);
  }

  root.MGReflection = { init: init };
})(typeof self !== "undefined" ? self : this);
