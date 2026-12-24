/* One mascot, one trip down the page. It climbs onto a hero card and sits.
   The first scroll makes it jump, open a parachute and float on screen,
   lower as the page goes down, until it lands on the closing panel. It never
   climbs back: scrolling up only leaves it hovering, and after landing it
   stays below until the page is reloaded.
   The character itself is in mascot-3d.js, loaded once the page is ready. */
const seat = document.querySelector(".hero-sit");
const spot = document.querySelector(".mascot");
const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const page = document.documentElement;

function canDraw() {
  try { return Boolean(document.createElement("canvas").getContext("webgl2")); } catch (e) { return false; }
}

if (seat && spot && !calm && canDraw()) {
  page.classList.add("mascot-live");
  const start = () => run().catch(() => page.classList.remove("mascot-live"));
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });
}

async function run() {
  const { Mascot } = await import("./mascot-3d.js");
  const canvas = document.createElement("canvas");
  canvas.className = "mascot-3d";
  const hero = await Mascot.load(canvas, new URL("../models/", import.meta.url).href);
  const fly = document.createElement("div");
  fly.className = "mascot-fly";
  fly.setAttribute("aria-hidden", "true");

  const clamp = (n) => Math.max(0, Math.min(1, n));
  const mix = (a, b, t) => a + (b - a) * t;
  const smooth = (t) => { t = clamp(t); return t * t * (3 - 2 * t); };

  let state = "seat"; // seat, fly, land, down
  let since = 0;
  let last = 0;
  let best = 0; // furthest progress, 0 to 1
  let pos = null; // eased feet position on screen, and size
  let from = null; // offset from the landing place when landing began
  let dropIn = false; // the page was already scrolled when it was ready
  let lastTop = window.scrollY;
  let shown = true;
  let frameId = 0;

  /* The canvas moves between holders, so it scrolls with the page while it
     sits or stands and stays on screen while it flies. */
  function hold(parent) {
    parent.appendChild(canvas);
    fit();
  }
  /* Resizing gives the canvas new graphics memory, so only when its size on
     the page really changed: iOS fires "resize" all through a pinch. */
  let fitted = "";
  function fit() {
    const width = canvas.clientWidth;
    const ratio = Math.min(window.devicePixelRatio || 1, 2.5);
    if (width && fitted !== width + "@" + ratio) {
      fitted = width + "@" + ratio;
      hero.size(width, ratio);
    }
    hero.draw();
  }
  const zoomed = () => Boolean(window.visualViewport) && window.visualViewport.scale > 1.02;
  function feet(el) {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.bottom, w: r.width };
  }

  /* Where the parachute should be for the furthest scroll reached. */
  function route(home) {
    // Not innerHeight: on iOS that shrinks with a pinch zoom.
    const vw = page.clientWidth, vh = page.clientHeight, top = window.scrollY;
    // Touchdown: the panel's edge is a little below the middle of the screen.
    const end = Math.max(1, Math.min(page.scrollHeight - vh - 2, home.y + top - vh * 0.62));
    best = Math.max(best, clamp(top / end));
    const wide = vw >= 1024;
    const s = mix(0.72, 1, best);
    const x = vw * (wide ? 0.9 + 0.03 * Math.sin(best * 8) : 0.76 - 0.07 * Math.sin(best * 9));
    const y = vh * mix(wide ? 0.3 : 0.38, 0.42, best) + home.w * 1.67 * s;
    const near = smooth((best - 0.7) / 0.3);
    return { x: mix(x, home.x, near), y: mix(y, home.y + top - end, near), s };
  }
  function put(x, y, s) {
    fly.style.transform = `translate3d(${x.toFixed(2)}px,${y.toFixed(2)}px,0) scale(${s.toFixed(4)})`;
  }

  function frame(now) {
    frameId = 0;
    const dt = Math.min(0.064, (now - last) / 1000);
    last = now;
    const top = window.scrollY;
    const speed = Math.abs(top - lastTop) / Math.max(dt, 0.001) / 1400;
    lastTop = top;
    hero.drive = mix(hero.drive, clamp(speed), 1 - Math.exp(-dt * 6));
    const t = (now - since) / 1000;

    if (state === "fly") {
      const home = feet(spot);
      const aim = route(home);
      const k = 1 - Math.exp(-dt / 0.22);
      const before = pos.x;
      pos.x = mix(pos.x, aim.x, k);
      pos.y = mix(pos.y, aim.y, k);
      pos.s = mix(pos.s, aim.s, k);
      hero.pushX = Math.max(-0.3, Math.min(0.3, (pos.x - before) / Math.max(dt, 0.001) / 900));
      if (dropIn) put(pos.x, pos.y, pos.s);
      else {
        const card = feet(seat);
        const out = smooth((t - 0.2) / 1);
        put(mix(card.x, pos.x, out), mix(card.y, pos.y, out), mix(card.w / home.w, pos.s, out));
      }
      if (best >= 1 && t > 1.5) {
        state = "land";
        since = now;
        from = { x: pos.x - home.x, y: pos.y - home.y, s: pos.s };
        hero.play("land");
      }
    } else if (state === "land") {
      const home = feet(spot);
      const e = smooth(t / 0.5);
      put(home.x + from.x * (1 - e), home.y + from.y * (1 - e), mix(from.s, 1, e));
      if (e >= 1) arrive();
    }
    hero.step(dt);
    hero.draw();
    next();
  }
  function next() {
    if (!frameId && shown && !document.hidden && !zoomed()) frameId = window.requestAnimationFrame(frame);
  }
  function wake() {
    if (!frameId) last = performance.now();
    next();
  }

  function arrive() {
    state = "down";
    spot.classList.add("is-here");
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", spot.querySelector("img").alt);
    hold(spot);
    fly.remove();
  }
  function takeOff() {
    if (state !== "seat") return;
    window.removeEventListener("scroll", onScroll);
    state = "fly";
    document.body.appendChild(fly);
    const home = feet(spot);
    if (dropIn) {
      route(home);
      pos = { x: page.clientWidth * 0.76, y: -20, s: 0.72 };
      hero.play("drop");
      put(pos.x, pos.y, pos.s);
    } else {
      const card = feet(seat);
      pos = { x: card.x, y: card.y, s: card.w / home.w };
      hero.play("jump");
      put(pos.x, pos.y, pos.s);
    }
    hold(fly);
    since = performance.now();
    shown = true;
    wake();
  }
  // As with the video, ignore a position the browser restores on reload.
  function onScroll() {
    if (window.scrollY > 24) window.setTimeout(() => { if (window.scrollY > 24 && !zoomed()) takeOff(); }, 120);
  }

  // Nothing is drawn while it is out of sight.
  new IntersectionObserver((entries) => {
    shown = state === "fly" || state === "land" || entries[entries.length - 1].isIntersecting;
    if (shown) wake();
  }, { rootMargin: "80px" }).observe(canvas);
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("resize", () => {
    if (canvas.isConnected && !zoomed()) fit();
  });
  // Zoomed in, the last frame stays as it is; back at 1:1 it moves again.
  if (window.visualViewport) window.visualViewport.addEventListener("resize", () => {
    if (zoomed() || !canvas.isConnected) return;
    wake();
    if (state === "seat") onScroll();
  });
  canvas.addEventListener("webglcontextlost", () => {
    // Back to the pictures, for good; once it has left, not the hero's.
    if (state !== "seat") seat.remove();
    shown = false;
    canvas.remove();
    fly.remove();
    page.classList.remove("mascot-live");
  });

  if (window.scrollY > 24) {
    dropIn = true;
    takeOff();
  } else {
    hold(seat);
    hero.play("enter");
    window.addEventListener("scroll", onScroll, { passive: true });
    wake();
  }
}
