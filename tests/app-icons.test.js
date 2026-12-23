"use strict";
// Favicon, home screen icon and manifest: every reference exists, has the
// size it declares, and the installed CRM keeps its identity.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p));
const file = (url) => url.split("?")[0].replace(/^\//, "");
const links = (html, rel) => (html.match(/<link\b[^>]*>/g) || []).filter((t) => t.includes(`rel="${rel}"`));
const attr = (tag, name) => (tag.match(new RegExp(`${name}="([^"]*)"`)) || [])[1];

// PNG header: width, height and color type (2 = RGB, no transparency).
function png(p) {
  const b = read(p);
  assert.equal(b.toString("latin1", 1, 4), "PNG", p);
  return { size: `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`, colorType: b[25] };
}

for (const page of ["index.html", "admin/index.html"]) {
  test(`${page}: favicons and apple-touch-icon resolve`, () => {
    const html = read(page).toString();
    const icons = links(html, "icon");
    assert.equal(icons.length, 3);
    for (const tag of icons) {
      const p = file(attr(tag, "href"));
      if (p.endsWith(".png")) assert.equal(png(p).size, attr(tag, "sizes"));
      else assert.equal(read(p).readUInt16LE(4), 3, "favicon.ico holds 16, 32 and 48 px");
    }
    const touch = links(html, "apple-touch-icon");
    assert.equal(touch.length, 1);
    assert.deepEqual(png(file(attr(touch[0], "href"))), { size: "180x180", colorType: 2 });
  });
}

test("manifest: name, start URL, stable identity and opaque icons", () => {
  const html = read("admin/index.html").toString();
  assert.equal(links(html, "manifest").length, 1);
  const m = JSON.parse(read("admin/manifest.webmanifest"));
  assert.equal(m.name, "Mvrtin Grow® CRM");
  assert.equal(m.short_name, "Mvrtin CRM");
  assert.equal(m.start_url, "/admin/");
  assert.equal(m.scope, "/admin/");
  assert.equal(m.display, "standalone");
  // Same identity as installs made when start_url was /admin/#/inbox
  // (the fragment does not count), so they update instead of duplicating.
  assert.equal(m.id, "/admin/");
  for (const i of m.icons) assert.deepEqual(png(file(i.src)), { size: i.sizes, colorType: 2 });
});

test("push notifications use an icon that exists", () => {
  const sw = read("admin/sw.js").toString();
  const paths = sw.match(/\/admin\/icons\/[\w-]+\.png/g);
  assert.ok(paths.length);
  paths.forEach((p) => png(file(p)));
});
