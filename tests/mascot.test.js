"use strict";
/* The mascot sits on Resumen: out of the way, light, optional. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const { pickSeat, sharpness, MAX_PIXELS } = require("../admin/mascot.js");
const html = read("admin/index.html");
const js = read("admin/mascot.js");
const css = read("admin/mascot.css");
const rect = (left, top, right, bottom) => ({ left, top, right, bottom });

test("it sits at the free right side of a card and covers no text", () => {
  const card = rect(575, 125, 841, 245), m = 46;
  const greeting = rect(292, 33, 591, 70), label = rect(596, 145, 720, 158);
  const { x } = pickSeat([card], [greeting, label], m, 0);
  assert.ok(x - m * 0.62 >= 720 && x + m * 0.62 <= 841);
});

test("it does not sit where something is above the edge, nor above the page", () => {
  const card = rect(14, 320, 375, 440);
  assert.equal(pickSeat([card], [rect(14, 184, 375, 303)], 46, 76), null);
  assert.equal(pickSeat([rect(1040, 62, 1410, 104)], [], 46, 0), null);
});

test("on a phone its legs hang between two buttons of the period bar", () => {
  const bar = rect(14, 174, 376, 216), m = 42;
  const words = [rect(182, 187, 240, 203), rect(270, 187, 294, 203), rect(325, 187, 356, 203)];
  const { x } = pickSeat([bar], [rect(14, 98, 228, 126), rect(14, 136, 233, 156), ...words], m, 76);
  assert.ok(x - m * 0.62 >= 233 && x + m * 0.62 <= 376);
  assert.equal(pickSeat([bar], [rect(14, 98, 350, 126)], m, 76), null);
});

test("it appears on Resumen only, every time it opens", () => {
  assert.match(read("admin/admin.js"), /if \(page === "overview"\) window\.MGMascot\.enter\(\); else window\.MGMascot\.leave\(\);/);
  assert.match(js, /hero\.play\("enter"\)/);
  assert.ok(!/localStorage|sessionStorage/.test(js));
});

test("the 3D code is not part of the page's first load, and it never takes a click", () => {
  assert.ok(html.includes('<script src="/admin/mascot.js"></script>'));
  assert.ok(!/mascot-3d|three-mascot|mascot\.glb/.test(html));
  assert.match(css, /\.mg-mascot \{[^}]*pointer-events: none/);
  assert.match(css, /\.mg-mascot canvas \{[^}]*pointer-events: none/);
  assert.match(js, /aria-hidden/);
  assert.match(js, /prefers-reduced-motion: reduce/);
});

test("it is drawn finer than the screen, follows the zoom and stays within its memory limit", () => {
  const w = 69, h = 107;
  assert.equal(sharpness(3, 1, w, h, MAX_PIXELS), 4.5);
  assert.equal(sharpness(1, 1, w, h, MAX_PIXELS), 2);
  assert.ok(sharpness(3, 2, w, h, MAX_PIXELS) >= 6);
  for (const zoom of [3, 5, 10]) assert.ok(sharpness(3, zoom, w, h, MAX_PIXELS) ** 2 * w * h <= MAX_PIXELS + 1);
});

test("on a computer it sits on Oportunidades activas, left of the period bar if that is over the card", () => {
  const card = rect(761, 125, 987, 245), m = 46;
  const taken = [rect(292, 33, 621, 70), rect(880, 62, 1250, 104), rect(782, 145, 962, 158)];
  assert.equal(pickSeat([card], taken, m, 0), null);
  const { x } = pickSeat([card], taken, m, 0, true);
  assert.ok(x + m * 0.62 <= 880 && x - m * 0.62 >= 761);
  assert.match(js, /getElementById\("ov-active"\)/);
});
