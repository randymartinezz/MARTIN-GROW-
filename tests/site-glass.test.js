"use strict";
// Public website: every local file it references exists, its commercial
// links are in place, and its glass layer stays out of the CRM and portal.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const html = read("index.html");

test("local images, video, styles and scripts exist", () => {
  const refs = new Set([...html.matchAll(/(?<![\w/])assets\/[\w./-]+\.\w+/g)].map((m) => m[0]));
  assert.ok(refs.size > 15);
  for (const ref of refs) assert.ok(fs.existsSync(path.join(root, ref)), ref);
});

test("booking CTAs, WhatsApp links and project links are kept", () => {
  assert.equal((html.match(/href="#book"/g) || []).length, 2);
  assert.equal((html.match(/data-cta="apply"/g) || []).length, 2);
  assert.equal((html.match(/data-wa-link=/g) || []).length, 2);
  for (const url of ["https://veranodesert.com", "https://noverty.com.do", "https://mymission.app"]) assert.ok(html.includes(`href="${url}"`), url);
});

test("every in-page link points to a section that exists", () => {
  for (const [, id] of html.matchAll(/href="#([\w-]+)"/g)) assert.ok(id === "book" || html.includes(`id="${id}"`), id);
});

test("one video only, closed until the first scroll, muted, with an X", () => {
  assert.equal((html.match(/vsl-web\.mp4/g) || []).length, 1);
  const box = html.slice(html.indexOf('id="video-float"'), html.indexOf("</aside>"));
  assert.match(box, /^id="video-float"[^>]* hidden>/);
  assert.match(box, /<video[^>]*\bmuted\b[^>]*preload="none"/s);
  for (const hook of ["close", "play", "mute", "full"]) assert.ok(box.includes(`data-video-${hook}`), hook);
});

test("the CRM and the client portal do not load the website's glass layer", () => {
  for (const page of ["admin/index.html", "admin/setup.html", "client/index.html"]) assert.ok(!read(page).includes("site-glass"), page);
});

test("the mascot: pictures for everyone, one 3D character where it can run", () => {
  assert.equal((html.match(/class="hero-sit"/g) || []).length, 1);
  assert.equal((html.match(/class="mascot"/g) || []).length, 1);
  // The hiding class is only ever added by the script that replaces them.
  assert.ok(!/<html[^>]*mascot-live/.test(html));
  assert.ok(html.includes('src="assets/js/mascot-trip.js" type="module"'));
  for (const file of ["assets/js/mascot-3d.js", "assets/vendor/three-mascot.min.js", "assets/models/mascot.glb"]) assert.ok(fs.existsSync(path.join(root, file)), file);
});
