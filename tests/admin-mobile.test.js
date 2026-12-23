"use strict";
/* Mobile layout guards for /admin: what broke once and can be checked
   without a browser. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", "admin", f), "utf8");
const html = read("index.html");
const css = read("mobile.css").replace(/\/\*[\s\S]*?\*\//g, "");
const sales = read("sales-whatsapp.js");

// Top-level blocks of a stylesheet: [prelude, body].
function blocks(src) {
  const out = [];
  let depth = 0, start = 0, open = 0;
  for (let i = 0; i < src.length; i++) {
    if (src[i] === "{" && depth++ === 0) open = i;
    if (src[i] === "}" && --depth === 0) {
      out.push([src.slice(start, open).trim(), src.slice(open + 1, i)]);
      start = i + 1;
    }
  }
  assert.equal(depth, 0, "unbalanced braces");
  return out;
}

test("every dialog has one labelled X, inside its header", () => {
  const dialogs = html.split('class="admin-modal-backdrop"').slice(1);
  assert.ok(dialogs.length >= 17);
  dialogs.forEach((d) => {
    const id = /id="([^"]+)"/.exec(d)[1];
    const head = d.slice(d.indexOf("admin-modal__head"), d.indexOf("admin-modal__close") + 200);
    assert.match(head, /<button type="button" class="admin-modal__close"[^>]*aria-label="Cerrar"/, id);
  });
  assert.match(sales, /class="admin-modal__close" aria-label="Cerrar"/);
  assert.match(html, /id="mg-menu-close" aria-label="Cerrar menú"/);
  assert.match(read("admin.js"), /getElementById\("mg-menu-close"\)\.addEventListener/);
});

test("mobile.css loads last and can't reach a desktop window", () => {
  const sheets = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(sheets[sheets.length - 1], "/admin/mobile.css");
  blocks(css).forEach(([prelude, body]) => {
    if (prelude === ".mg-sidebar__close") {
      assert.equal(body.trim(), "display: none;");
      return;
    }
    assert.match(prelude, /^@media /);
    prelude.replace("@media ", "").split(",").forEach((q) => {
      const w = /max-width: (\d+)px/.exec(q);
      assert.ok((w && Number(w[1]) <= 900) || /max-height: 500px\) and \(pointer: coarse/.test(q), q);
    });
  });
});

test("dialogs scroll inside themselves with a sticky header and a 44px X", () => {
  const dialog = blocks(css).filter(([p]) => /pointer: coarse/.test(p) && /900px/.test(p))[0][1];
  const rule = (sel) => blocks(dialog).filter(([p]) => p.split(",").map((x) => x.trim()).includes(sel)).map((b) => b[1]).join("");
  assert.match(rule(".admin-modal"), /overflow-y: auto/);
  assert.match(rule(".admin-modal"), /max-height: 100%/);
  assert.match(rule(".admin-modal > .admin-modal__head"), /position: sticky/);
  assert.match(rule(".admin-modal__close"), /width: 2\.75rem/);
  assert.match(rule(".admin-modal-backdrop"), /safe-area-inset-bottom/);
  assert.match(html, /viewport-fit=cover/);
});

test("the grids that pushed content off screen can shrink, and fields don't trigger iOS zoom", () => {
  const main = blocks(css).filter(([p]) => p === "@media (max-width: 900px)")[0][1];
  const grid = blocks(main).filter(([, b]) => /grid-template-columns: minmax\(0, 1fr\)/.test(b))[0][0];
  [".mg-settings", ".sw-p-grid", ".sw-inbox"].forEach((s) => assert.ok(grid.includes(s), s));
  assert.match(main, /body\.admin-body textarea \{ font-size: 16px/);
});
