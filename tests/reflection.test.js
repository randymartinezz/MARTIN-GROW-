"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { install, call } = require("./redis-mock");

const mock = install();
const store = require("../api/_lib/store");
const lib = require("../api/_lib/reflections");
const api = require("../api/admin/reflection");
const browser = require("../admin/reflection.js");

const DAY = 86400000;
const at = (iso) => Date.parse(iso);

async function staff(username, role, displayName) {
  await store.saveUser(username, { username, role, displayName, email: username + "@example.com", passwordHash: "x", disabled: false });
  await store.createSession("tok-" + username, { username, role }, 30 * 24 * 3600);
  return "mg_admin_session=tok-" + username;
}
const ask = (cookie, body) => call(api, { method: "POST", cookie, body: body || {} });
function clock(t, iso) {
  t.mock.timers.enable({ apis: ["Date"], now: at(iso) });
}

test.beforeEach(() => mock.reset());

test("the library has 104 different texts of 25 to 50 words", () => {
  const all = Array.from({ length: lib.TOTAL }, (_, i) => lib.textAt(i));
  assert.equal(all.length, 104);
  assert.equal(new Set(all).size, 104);
  all.forEach((text, i) => {
    const words = text.trim().split(/\s+/).length;
    assert.ok(words >= 25 && words <= 50, "text " + i + " has " + words + " words");
  });
});

test("only Mondays and Fridays, across six years including leap days, and no text returns within 52 weeks", () => {
  const seen = [];
  for (let ms = at("2026-01-01T16:00:00Z"); ms < at("2032-01-01T16:00:00Z"); ms += DAY) {
    const weekday = new Date(ms).getUTCDay();
    const d = lib.forInstant(ms);
    assert.equal(d.eligible, weekday === 1 || weekday === 5, d.date);
    assert.deepEqual(browser.dayOf(ms), { date: d.date, eligible: d.eligible }, "the panel and the server agree");
    if (d.eligible) seen.push(d.index);
  }
  for (let i = 0; i + 104 <= seen.length; i++) assert.equal(new Set(seen.slice(i, i + 104)).size, 104);
});

test("the day changes at midnight in Santo Domingo, not in UTC", () => {
  assert.equal(lib.forInstant(at("2026-12-28T03:59:59Z")).eligible, false, "still Sunday");
  assert.equal(lib.forInstant(at("2026-12-28T04:00:00Z")).eligible, true, "Monday");
  assert.equal(lib.forInstant(at("2026-12-29T03:59:59Z")).eligible, true, "still Monday");
  assert.equal(lib.forInstant(at("2026-12-29T04:00:00Z")).eligible, false, "Tuesday");
});

test("the greeting uses the signed-in account's first name and nothing else about it", async (t) => {
  clock(t, "2026-12-28T14:00:00Z");
  const sol = await staff("seretusol", "manager", "Sol Pérez");
  const luis = await staff("luis", "sales", "Luis");
  const none = await staff("randy", "owner");
  const a = await ask(sol);
  assert.equal(a.data.name, "Sol");
  assert.deepEqual(Object.keys(a.data).sort(), ["date", "name", "show", "text"]);
  assert.equal((await ask(luis)).data.name, "Luis");
  assert.equal((await ask(none)).data.name, "", "no username in place of a missing name");
});

test("once per person and day, including new logins, and a new text on the next eligible day", async (t) => {
  clock(t, "2026-12-28T14:00:00Z");
  const sol = await staff("seretusol", "manager", "Sol");
  const luis = await staff("luis", "sales", "Luis");
  const monday = await ask(sol);
  assert.equal(monday.data.show, true);
  assert.deepEqual((await ask(sol)).data, { show: false, seen: true, date: "2026-12-28" });
  await store.createSession("tok-again", { username: "seretusol", role: "manager" }, 3600);
  assert.equal((await ask("mg_admin_session=tok-again")).data.show, false, "a new login the same day");
  assert.equal((await ask(luis)).data.show, true, "another person still gets theirs");

  for (const day of ["29", "30", "31"]) {
    t.mock.timers.setTime(at("2026-12-" + day + "T14:00:00Z"));
    assert.deepEqual((await ask(sol)).data, { show: false, date: "2026-12-" + day });
  }
  t.mock.timers.setTime(at("2027-01-01T14:00:00Z"));
  const friday = await ask(sol);
  assert.equal(friday.data.show, true);
  assert.notEqual(friday.data.text, monday.data.text);
});

test("several tabs asking at the same moment get one reflection", async (t) => {
  clock(t, "2026-12-28T14:00:00Z");
  const sol = await staff("seretusol", "manager", "Sol");
  const out = await Promise.all([ask(sol), ask(sol), ask(sol), ask(sol)]);
  assert.equal(out.filter((r) => r.data.show).length, 1);
});

test("it needs a session, and the sample works only in Preview", async (t) => {
  clock(t, "2026-12-30T14:00:00Z"); // Wednesday
  assert.equal((await ask()).status, 401);
  const sol = await staff("seretusol", "manager", "Sol");
  assert.equal((await call(api, { cookie: sol })).status, 405);
  const before = mock.kv.size;
  assert.equal((await ask(sol, { sample: true })).data.show, true);
  assert.equal((await ask(sol, { sample: true })).data.show, true);
  assert.equal(mock.kv.size, before, "a sample reserves nothing");
  const env = { ...process.env };
  t.after(() => { process.env = env; });
  process.env = { ...env, VERCEL_ENV: "production", KV_REST_API_URL: "https://mock.upstash.io", KV_REST_API_TOKEN: "mock" };
  assert.equal((await ask(sol, { sample: true })).data.show, false);
});
