/* ====================================================================
   La mascota en Resumen — the same character and entrance as the website's
   hero: it pulls itself up from behind a card, looks around, jumps and
   sits on the edge, and stays there with its small gestures. The entrance
   plays again every time Resumen is opened or reloaded. It appears on no
   other page.

   It takes no clicks or focus, and sits only where no text is covered; in a
   window without such a place it does not appear. The 3D code is the
   website's (assets/js/mascot-3d.js), downloaded once Resumen has its
   figures. Seated, it is drawn 30 times a second, and not at all while it is
   out of sight or behind a dialog. With reduced motion, data saving or no
   WebGL there is no mascot.
   ==================================================================== */
(function (root) {
  "use strict";

  var START_MS = 900;        // after the figures are on screen
  var SEATED_FRAME_MS = 1000 / 30;

  /* A place to sit. edges: top edges, in order of preference; taken: what
     must stay uncovered (text, buttons, other cards); m: the figure's width;
     ceiling: where the visible page begins. The rightmost free place wins, on the
     right half: the left one is where a card's text begins. */
  function pickSeat(edges, taken, m, ceiling) {
    function free(left, top, right, bottom) {
      return taken.every(function (r) { return r.right <= left || r.left >= right || r.bottom <= top || r.top >= bottom; });
    }
    for (var i = 0; i < edges.length; i++) {
      var e = edges[i], head = e.top - m * 1.45;
      if (head < ceiling) continue;
      for (var x = e.right - m * 0.85; x >= (e.left + e.right) / 2; x -= 2) {
        // The body above the edge, and the legs that hang over it.
        if (free(x - m * 0.62, head, x + m * 0.62, e.top - 1) && free(x - m * 0.36, e.top + 1, x + m * 0.36, e.top + m * 0.3)) return { index: i, x: x };
      }
    }
    return null;
  }

  if (typeof module === "object" && module.exports) { module.exports = { pickSeat: pickSeat }; return; }

  var here = false;          // Resumen is the open page
  var hero = null;
  var loading = null;
  var holder = null;
  var canvas = null;
  var inView = true;
  var timer = 0;
  var frameId = 0;
  var last = 0;

  var webgl = null;
  function able() {
    if (root.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
    if (navigator.connection && navigator.connection.saveData) return false;
    if (webgl === null) {
      try {
        var gl = document.createElement("canvas").getContext("webgl2");
        webgl = Boolean(gl);
        var lose = gl && gl.getExtension("WEBGL_lose_context");
        if (lose) lose.loseContext();
      } catch (e) { webgl = false; }
    }
    return webgl;
  }

  function box(el) { return el.getBoundingClientRect(); }
  function textBox(el) {
    var r = document.createRange();
    r.selectNodeContents(el);
    return r.getBoundingClientRect();
  }
  function all(sel, el) { return Array.prototype.slice.call((el || document).querySelectorAll(sel)); }

  function findSeat() {
    var m = (root.innerWidth <= 680 ? 2.6 : 2.9) * parseFloat(getComputedStyle(document.documentElement).fontSize);
    var page = document.querySelector('[data-page="overview"]');
    var period = page.querySelector(".mg-period");
    var cards = all(".mg-kpi", page);
    // The cards when there is room over them; on a phone, the period bar.
    var edges = [cards[1], cards[0], cards[2], cards[3], period].filter(Boolean);
    var boxes = edges.map(box);
    var texts = [document.getElementById("ov-greeting"), document.getElementById("ov-date")]
      .concat(all("button", period), all(".mg-kpi__label", page)).map(textBox);
    var bar = box(document.querySelector(".mg-mobilebar"));
    var top = root.scrollY;
    for (var i = 0; i < edges.length; i++) {
      // Everything but the card itself is in the way.
      var others = boxes.filter(function (b, k) { return k !== i; });
      var seat = pickSeat([boxes[i]], texts.concat(others), m, bar.height ? Math.min(bar.bottom, 90) - top : -top);
      if (seat) return { x: seat.x, y: boxes[i].top };
    }
    return null;
  }

  /* Puts the holder on its seat. false: there is nowhere to sit. */
  function place() {
    var seat = findSeat(), page = document.querySelector('[data-page="overview"]');
    if (!seat) { holder.remove(); return false; }
    // On the page, not in the card: the card clips what leaves it.
    var p = box(page);
    holder.style.left = (seat.x - p.left).toFixed(1) + "px";
    holder.style.top = (seat.y - p.top).toFixed(1) + "px";
    if (holder.parentNode !== page) page.appendChild(holder);
    hero.size(canvas.offsetWidth, Math.min(root.devicePixelRatio || 1, 2));
    return true;
  }

  function load() {
    if (loading) return loading;
    holder = document.createElement("span");
    holder.className = "mg-mascot";
    holder.setAttribute("aria-hidden", "true");
    canvas = document.createElement("canvas");
    holder.appendChild(canvas);
    canvas.addEventListener("webglcontextlost", function () { drop(); });
    loading = import("/assets/js/mascot-3d.js").then(function (mod) {
      return mod.Mascot.load(canvas, "/assets/models/");
    }).then(function (h) {
      hero = h;
      new IntersectionObserver(function (list) { inView = list[list.length - 1].isIntersecting; wake(); }, { rootMargin: "40px" }).observe(canvas);
    });
    loading.catch(drop); // the next visit to Resumen tries again
    return loading;
  }
  function drop() {
    if (holder) holder.remove();
    hero = loading = null;
  }

  function awake() {
    return here && hero && holder.isConnected && inView && !document.hidden &&
      !document.querySelector(".admin-modal-backdrop:not([hidden]), body.mg-drawer-open");
  }
  function frame(now) {
    frameId = 0;
    if (!awake()) return;
    var gap = now - last;
    if (hero.playing === "sit" && gap < SEATED_FRAME_MS - 4) { frameId = root.requestAnimationFrame(frame); return; }
    last = now;
    hero.step(Math.min(0.05, gap / 1000));
    hero.draw();
    frameId = root.requestAnimationFrame(frame);
  }
  function wake() {
    if (frameId || !awake()) return;
    last = root.performance.now();
    frameId = root.requestAnimationFrame(frame);
  }

  /* Waits until the figures are in, so the card no longer changes. */
  function start(tries) {
    if (!here) return;
    if (tries < 20 && document.querySelector('[data-page="overview"] .is-loading')) {
      timer = root.setTimeout(function () { start(tries + 1); }, 400);
      return;
    }
    load().then(function () {
      if (!here || !hero || !place()) return;
      inView = true;
      hero.play("enter");
      hero.step(0.001);
      hero.draw();
      wake();
    }).catch(function () { /* without the character, Resumen is as always */ });
  }

  /* Resumen was opened. */
  function enter() {
    leave();
    if (!able()) return;
    here = true;
    timer = root.setTimeout(function () { start(0); }, START_MS);
  }
  function leave() {
    here = false;
    root.clearTimeout(timer);
    if (holder) holder.remove();
  }

  document.addEventListener("visibilitychange", wake);
  // Back from a dialog or the menu.
  new MutationObserver(wake).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["hidden", "class"] });
  var resized = 0;
  function moved() {
    root.clearTimeout(resized);
    resized = root.setTimeout(function () { if (here && hero && hero.playing !== "wait" && place()) { hero.draw(); wake(); } }, 200);
  }
  root.addEventListener("resize", moved);
  // The menu collapses, or the cards change height.
  var sizes = new ResizeObserver(moved);
  all(".mg-page-head, .mg-kpis").forEach(function (el) { sizes.observe(el); });

  root.MGMascot = { enter: enter, leave: leave };
})(typeof self !== "undefined" ? self : this);
