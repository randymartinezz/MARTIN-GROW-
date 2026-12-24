"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { install, call } = require("./redis-mock");

const mock = install();
const store = require("../api/_lib/store");
const auth = require("../api/_lib/auth");
const loginApi = require("../api/admin/login");
const logoutApi = require("../api/admin/logout");
const meApi = require("../api/admin/me");

const DAY = 24 * 60 * 60;
const daysLeft = (token) => (mock.kv.get("admin:session:" + token).expireAt - Date.now()) / 1000 / DAY;

async function signIn() {
  await store.saveUser("randy", { username: "randy", role: "owner", passwordHash: await auth.hashPassword("una-clave-larga"), disabled: false });
  const res = await call(loginApi, { method: "POST", body: { username: "randy", password: "una-clave-larga" } });
  assert.equal(res.status, 200);
  const header = res.headers["set-cookie"];
  const cookie = header.split(";")[0];
  return { header, cookie, token: cookie.split("=")[1] };
}

test.beforeEach(() => mock.reset());

test("signing in lasts 400 days in the browser and in the store", async () => {
  const s = await signIn();
  assert.match(s.header, new RegExp("Max-Age=" + 400 * DAY + "$"));
  assert.ok(daysLeft(s.token) > 399);
});

test("loading the panel renews the session, including ones opened with the old 7-day limit", async () => {
  const s = await signIn();
  await store.extendSession(s.token, 60);
  const me = await call(meApi, { cookie: s.cookie });
  assert.equal(me.status, 200);
  assert.ok(daysLeft(s.token) > 399);
  assert.ok(me.headers["set-cookie"].startsWith(s.cookie + ";"), "same session, new expiry");
});

test("signing out and disabling the account still end the session", async () => {
  const s = await signIn();
  await call(logoutApi, { method: "POST", cookie: s.cookie });
  const out = await call(meApi, { cookie: s.cookie });
  assert.equal(out.status, 401);
  assert.equal(out.headers["set-cookie"], undefined);
  assert.equal(await store.extendSession(s.token, 60), false, "a closed session can't be renewed");

  const s2 = await signIn();
  await store.saveUser("randy", Object.assign(await store.getUser("randy"), { disabled: true }));
  assert.equal((await call(meApi, { cookie: s2.cookie })).status, 401);
});

test("a store failure is a 503, never a signed-out 401", async (t) => {
  const s = await signIn();
  const real = global.fetch;
  t.after(() => { global.fetch = real; });
  global.fetch = async () => ({ ok: false, status: 500, text: async () => "down" });
  assert.equal((await call(meApi, { cookie: s.cookie })).status, 503);
  global.fetch = real;
  assert.equal((await call(meApi, { cookie: s.cookie })).status, 200, "the session survives");
});
