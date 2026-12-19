"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { install, call } = require("./redis-mock");

const mock = install();
const store = require("../api/_lib/store");
const meApi = require("../api/admin/me");
const night = require("../admin/night-mode.js");

async function staff(username, role) {
  await store.saveUser(username, { username, role, passwordHash: "x", disabled: false });
  await store.createSession("tok-" + username, { username, role }, 3600);
  return "mg_admin_session=tok-" + username;
}

test.beforeEach(() => mock.reset());

function applyMatrix(values, rgb) {
  const m = values.split(" ").map(Number);
  return [0, 1, 2].map((row) => m[row * 5] * rgb[0] + m[row * 5 + 1] * rgb[1] + m[row * 5 + 2] * rgb[2]);
}

test("the filter keeps luminance in red, drops green and blue at 100%, and is identity at 0%", () => {
  const full = night.matrix(1);
  const white = applyMatrix(full, [1, 1, 1]);
  assert.ok(Math.abs(white[0] - 1) < 1e-3 && white[1] === 0 && white[2] === 0);
  assert.deepEqual(applyMatrix(full, [0, 0, 0]), [0, 0, 0], "black stays black");
  const green = applyMatrix(full, [0, 1, 0]);
  const blue = applyMatrix(full, [0, 0, 1]);
  assert.ok(green[0] > blue[0], "luminance differences are kept");
  const none = applyMatrix(night.matrix(0), [0.2, 0.5, 0.8]);
  none.forEach((v, i) => assert.ok(Math.abs(v - [0.2, 0.5, 0.8][i]) < 1e-9));
  assert.equal(night.clampIntensity("140"), 100);
  assert.equal(night.clampIntensity(-3), 0);
});

test("the preference is stored per account and validated", async () => {
  const randy = await staff("randy", "owner");
  const sere = await staff("seretusol", "manager");
  let me = await call(meApi, { cookie: randy });
  assert.deepEqual(me.data.prefs.nightMode, { on: false, intensity: 100 });
  const bad = await call(meApi, { method: "PATCH", cookie: randy, body: { nightMode: { on: true, intensity: 150 } } });
  assert.equal(bad.status, 400);
  const ok = await call(meApi, { method: "PATCH", cookie: randy, body: { nightMode: { on: true, intensity: 70 } } });
  assert.deepEqual(ok.data.prefs.nightMode, { on: true, intensity: 70 });
  me = await call(meApi, { cookie: randy });
  assert.deepEqual(me.data.prefs.nightMode, { on: true, intensity: 70 });
  assert.deepEqual((await call(meApi, { cookie: sere })).data.prefs.nightMode, { on: false, intensity: 100 }, "another account is unaffected");
  assert.equal((await store.getUser("randy")).passwordHash, "x", "nothing else on the account changes");
});

test("only the internal CRM loads the filter", () => {
  const root = path.join(__dirname, "..");
  const pages = [];
  (function walk(dir) {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      if (f.name === "node_modules" || f.name.startsWith(".")) continue;
      const p = path.join(dir, f.name);
      if (f.isDirectory()) walk(p);
      else if (f.name.endsWith(".html")) pages.push(p);
    }
  })(root);
  const loading = pages.filter((p) => fs.readFileSync(p, "utf8").includes("night-mode.js")).map((p) => path.relative(root, p));
  assert.deepEqual(loading, [path.join("admin", "index.html")]);
});
