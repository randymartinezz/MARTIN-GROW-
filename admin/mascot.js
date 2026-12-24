/* ====================================================================
   La mascota en el CRM — two short visits, never a resident.

   1. Once a day, on Resumen: it comes down under its parachute, lands on
      the edge of a panel where there is free space, waves, walks a few
      steps and hops away behind the panel. About 11 seconds.
   2. When a deal is won: it jumps out from behind the confirmation
      message, celebrates and leaves. Once per deal and visit.

   It never takes clicks or focus. The daily visit waits while the person
   is busy and only lands where no text or button gets covered. The 3D code
   is the website's (assets/js/mascot-3d.js); it is downloaded only
   when a visit is about to start and its memory is freed at the end. With
   reduced motion, data saving or no WebGL there are no visits, and the
   message of a won deal lasts as long as any other.

   /admin/?mascota=ver repeats the daily visit on every load.
   ==================================================================== */
(function (root) {
  "use strict";

  var FIRST_MS = 4500;     // after entering, once the page has settled
  var TICK_MS = 1000;
  var TYPING_MS = 5000;
  var GLIDE = 2.7;         // seconds under the parachute
  var STAND = 2.4;         // standing and waving
  var CHEER_MS = 9500;     // the longest the message of a won deal stays
  var CHEER_NEEDS = 4600;  // the celebration, with some room
  var TALL = 10 / 6;       // the figure's height over its width

  /* A place to land: the first edge with free room above it for the figure
     and a short walk, m being the figure's width. taken: rectangles that must
     stay uncovered. ceiling: where the visible page begins. */
  function pickLedge(ledges, taken, m, ceiling) {
    var half = m * 0.65; // half the figure, arms included
    for (var i = 0; i < ledges.length; i++) {
      var l = ledges[i], top = l.top - m * TALL * 1.04;
      if (top < ceiling) continue;
      var spans = [[l.left + m * 0.2, l.right - m * 0.2]];
      taken.forEach(function (r) {
        if (r.bottom <= top || r.top >= l.top - 1) return;
        var next = [];
        spans.forEach(function (s) {
          if (r.right <= s[0] || r.left >= s[1]) { next.push(s); return; }
          if (r.left > s[0]) next.push([s[0], r.left]);
          if (r.right < s[1]) next.push([r.right, s[1]]);
        });
        spans = next;
      });
      var best = spans.sort(function (a, b) { return (b[1] - b[0]) - (a[1] - a[0]); })[0];
      if (!best) continue;
      var walk = Math.min(best[1] - best[0] - half * 2, m * 3);
      if (walk < m * 0.5) continue;
      var mid = (best[0] + best[1]) / 2;
      return { index: i, y: l.top, from: mid - walk / 2, to: mid + walk / 2 };
    }
    return null;
  }

  if (typeof module === "object" && module.exports) { module.exports = { pickLedge: pickLedge, CHEER_MS: CHEER_MS, CHEER_NEEDS: CHEER_NEEDS }; return; }

  var user = null;
  var always = false;
  var visiting = false;
  var lastTyping = 0;
  var cheered = {};
  var timer = 0;

  function seenKey() { return "mg-mascot:" + user; }
  function today() { var d = new Date(); return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate(); }
  function read() { try { return root.localStorage.getItem(seenKey()); } catch (e) { return null; } }
  function write(v) { try { root.localStorage.setItem(seenKey(), v); } catch (e) {} }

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

  function overview() { return document.querySelector('[data-page="overview"]'); }

  // Anything the daily visit must not interrupt.
  function busy() {
    if (document.hidden || root.scrollY > 8 || Date.now() - lastTyping < TYPING_MS) return true;
    if (overview().hidden || !overview().getClientRects().length) return true;
    return Boolean(document.querySelector(".admin-modal-backdrop:not([hidden]), body.mg-drawer-open, #user-menu:not([hidden]), .mg-toast, .mg-reflection, .is-loading"));
  }

  function textBox(el) {
    var r = document.createRange();
    r.selectNodeContents(el);
    return r.getBoundingClientRect();
  }

  function findLedge(m) {
    var page = overview();
    var period = page.querySelector(".mg-period");
    var box = function (el) { return el.getBoundingClientRect(); };
    var cards = Array.prototype.slice.call(page.querySelectorAll(".mg-kpi")).map(box);
    // On a phone, beside the date; otherwise on the cards, middle ones first.
    var ledges = [box(period), cards[1], cards[2], cards[0], cards[3]].filter(Boolean);
    var taken = [textBox(document.getElementById("ov-greeting")), textBox(document.getElementById("ov-date")), box(period)].concat(cards);
    var bar = document.querySelector(".mg-mobilebar").getBoundingClientRect();
    return pickLedge(ledges, taken, m, Math.max(0, bar.height ? bar.bottom : 0));
  }

  /* Loads the character into a holder. */
  function bring(holder) {
    var canvas = holder.firstChild;
    return import("/assets/js/mascot-3d.js").then(function (mod) {
      return mod.Mascot.load(canvas, "/assets/models/").then(function (hero) {
        return { hero: hero, canvas: canvas, units: mod.WIDTH };
      });
    });
  }

  function newHolder(extra) {
    var el = document.createElement("div");
    el.className = "mg-mascot" + (extra ? " " + extra : "");
    el.setAttribute("aria-hidden", "true");
    el.appendChild(document.createElement("canvas"));
    el.style.visibility = "hidden";
    return el;
  }

  /* Runs one visit. each(dt) returns false when it is over;
     after() runs then. */
  function play(cast, holder, each, after) {
    var hero = cast.hero, last = 0, over = false;
    function end() {
      if (over) return;
      over = true;
      visiting = false;
      holder.remove();
      hero.dispose();
      if (after) after();
    }
    function frame(now) {
      if (over) return;
      // Gone from the page, or the person went elsewhere: nothing lingers.
      if (!holder.isConnected || !holder.offsetParent || document.hidden) { end(); return; }
      var dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
      last = now;
      if (dt) hero.step(dt);
      if (each(dt) === false || hero.playing === "gone") { end(); return; }
      hero.draw();
      root.requestAnimationFrame(frame);
    }
    cast.canvas.addEventListener("webglcontextlost", end);
    root.requestAnimationFrame(frame);
  }

  /* ---------------------------- Daily visit --------------------------- */
  function tick() {
    if (visiting || !able()) return;
    if (!always && read() === today()) return;
    if (busy()) return;
    var holder = newHolder();
    overview().appendChild(holder);
    // Nothing is downloaded for a window with no room for it.
    if (!findLedge(holder.firstChild.offsetWidth / 3)) { holder.remove(); return; }
    visiting = true;
    bring(holder).then(function (cast) {
      var width = cast.canvas.offsetWidth; // three figures wide
      var unit = width / cast.units;
      var spot = busy() ? null : findLedge(width / 3);
      if (!spot) { cast.hero.dispose(); holder.remove(); visiting = false; return; }
      if (always) { root.clearInterval(timer); always = false; }
      write(today());
      land(cast, holder, spot, unit);
    }).catch(function () {
      // Without the character the panel is simply the panel.
      root.clearInterval(timer);
      holder.remove();
      visiting = false;
    });
  }

  function land(cast, holder, spot, unit) {
    var hero = cast.hero, page = overview().getBoundingClientRect();
    var x = spot.from - page.left, y = spot.y - page.top;
    var top = -page.top - 8;      // feet just above the window
    var clock = 0, stage = "glide", at = 0;
    function put(px, py) { holder.style.transform = "translate3d(" + px.toFixed(2) + "px," + py.toFixed(2) + "px,0)"; }
    hero.chute.compact = 1;
    hero.toWalk = (spot.to - spot.from) / unit;
    hero.size(cast.canvas.offsetWidth, Math.min(root.devicePixelRatio || 1, 2));
    hero.play("drop");
    put(x, top);
    holder.style.visibility = "";
    play(cast, holder, function (dt) {
      clock += dt;
      if (stage === "glide") {
        // A steady descent that drifts in from the side.
        var q = Math.min(1, clock / GLIDE), rest = 1 - q;
        hero.pushX = 0.16 * Math.sin(q * Math.PI) - 0.05;
        put(x - 34 * rest * rest + 5 * Math.sin(q * Math.PI * 2), top + (y - top) * (q + 0.12 * Math.sin(q * Math.PI)));
        if (q === 1) { stage = "land"; at = clock; hero.pushX = 0; hero.play("land"); }
        else if (q > 0.86) hero.drive = 0;
      } else if (stage === "land") {
        put(x, y);
        if (hero.playing === "stand") { stage = "stand"; at = clock; }
      } else if (stage === "stand") {
        if (clock - at > STAND) { stage = "walk"; at = clock; hero.play("walk"); }
      } else if (stage === "walk") {
        put(x + hero.walked * unit, y);
        if (hero.toWalk - hero.walked <= 0.02 || clock - at > 8) { stage = "pause"; at = clock; }
      } else if (stage === "pause" && clock - at > 0.55) {
        stage = "leave";
        hero.play("leave");
      }
      return true;
    });
  }

  /* ----------------------------- Won deal ----------------------------- */
  function canCheer(oppId) { return Boolean(user) && !visiting && !cheered[oppId] && able(); }

  function cheer(toast, oppId) {
    var born = Date.now();
    cheered[oppId] = true;
    visiting = true;
    var holder = newHolder("mg-mascot--toast");
    toast.classList.add("mg-toast--mascot");
    toast.appendChild(holder);
    bring(holder).then(function (cast) {
      if (!holder.isConnected || document.hidden || Date.now() - born > CHEER_MS - CHEER_NEEDS) {
        cast.hero.dispose();
        holder.remove();
        visiting = false;
        toast.dismiss();
        return;
      }
      cast.hero.size(cast.canvas.offsetWidth, Math.min(root.devicePixelRatio || 1, 2));
      cast.hero.play("cheer");
      holder.style.visibility = "";
      play(cast, holder, function () { return true; }, function () { root.setTimeout(toast.dismiss, 500); });
    }).catch(function () { holder.remove(); visiting = false; root.setTimeout(toast.dismiss, 1500); });
  }

  function init(currentUser) {
    if (user) return; // once per page load; signing out reloads the page
    user = currentUser.username;
    always = /[?&]mascota=ver(&|$)/.test(root.location.search);
    document.addEventListener("input", function () { lastTyping = Date.now(); }, { capture: true, passive: true });
    root.setTimeout(function () {
      tick();
      timer = root.setInterval(tick, TICK_MS);
    }, FIRST_MS);
  }

  root.MGMascot = { init: init, canCheer: canCheer, cheer: cheer, CHEER_MS: CHEER_MS };
})(typeof self !== "undefined" ? self : this);
