"use strict";
/* The mascot's visits in the CRM: short, out of the way, optional. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const { pickLedge, CHEER_MS, CHEER_NEEDS } = require("../admin/mascot.js");
const html = read("admin/index.html");
const js = read("admin/mascot.js");
const css = read("admin/mascot.css");

const rect = (left, top, right, bottom) => ({ left, top, right, bottom });
const bar = 76; // the phone's top bar ends here
const edge = rect;

test("it lands beside the date on a phone, and not over a long name", () => {
  const pill = edge(14, 174, 376, 216);
  const date = rect(14, 136, 233, 156);
  const spot = pickLedge([pill], [rect(14, 98, 228, 126), date, pill], 42, bar);
  assert.equal(spot.y, 174);
  assert.ok(spot.from - 42 * 0.65 >= 233 && spot.to + 42 * 0.65 <= 376 && spot.from < spot.to);
  assert.equal(pickLedge([pill], [rect(14, 98, 330, 126), date], 42, bar), null);
});

test("it moves on to the next edge when there is no height above one", () => {
  const pill = edge(1040, 62, 1410, 104);
  const cards = [edge(575, 125, 841, 245), edge(857, 125, 1123, 245)];
  const taken = [rect(292, 33, 591, 70), pill, ...cards];
  assert.equal(pickLedge([pill, ...cards], taken, 46, 0).index, 1);
  assert.equal(pickLedge([pill], taken, 46, 0), null);
});

test("on a tablet it never stands on the second row, over the first row's figures", () => {
  const cards = [edge(14, 184, 375, 303), edge(392, 184, 754, 303), edge(14, 320, 375, 440)];
  const taken = [rect(14, 98, 360, 130), rect(385, 118, 754, 160), ...cards];
  assert.equal(pickLedge([cards[2]], taken, 46, bar), null);
});

test("the panel only loads the small script; the character waits for a visit", () => {
  assert.ok(html.includes('<script src="/admin/mascot.js"></script>'));
  assert.ok(!/mascot-3d|three-mascot|mascot\.glb/.test(html));
  assert.match(js, /import\("\/assets\/js\/mascot-3d\.js"\)/);
  assert.match(js, /hero\.dispose\(\)/);
});

test("it takes no clicks, is hidden from screen readers and respects reduced motion", () => {
  assert.match(css, /\.mg-mascot \{[^}]*pointer-events: none/);
  assert.match(css, /\.mg-mascot canvas \{[^}]*pointer-events: none/);
  assert.match(js, /aria-hidden/);
  assert.match(js, /prefers-reduced-motion: reduce/);
  assert.match(js, /saveData/);
});

test("the message of a won deal leaves time for the celebration", () => {
  assert.ok(CHEER_MS - CHEER_NEEDS >= 3000);
  const admin = read("admin/admin.js");
  assert.equal((admin.match(/toastWon\(/g) || []).length, 3); // its definition and both ways to win a deal
});
