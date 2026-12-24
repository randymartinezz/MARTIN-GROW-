"use strict";
/* The CRM photo must never leave a black page, and Resumen must not ask
   Calendly for the same thing twice. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const platform = read("assets/css/mg-platform.css");
const js = read("admin/admin.js");

test("both orientations paint an embedded preview under the photo", () => {
  assert.equal((platform.match(/--mg-bg-preview: url\("data:image\/webp;base64,/g) || []).length, 2);
  assert.match(platform, /background-image: var\(--mg-bg-image-set\), var\(--mg-bg-preview\);/);
});

test("the photos exist, are preloaded and stay in the browser cache", () => {
  const html = read("admin/index.html");
  ["portal-bg-office.webp", "portal-bg-office-wide.webp"].forEach((f) => {
    assert.ok(fs.existsSync(path.join(__dirname, "../assets/images/portal", f)));
    assert.ok(html.includes('rel="preload" as="image" type="image/webp" href="/assets/images/portal/' + f + '"'), f);
  });
  const rule = JSON.parse(read("vercel.json")).headers.find((h) => h.source === "/assets/images/portal/:file*");
  assert.match(rule.headers[0].value, /max-age=2592000/);
});

// calendarEvents() on its own, with a fake api().
function calendar(answer) {
  const src = js.slice(js.indexOf("  var CAL_REUSE_MS"), js.indexOf("  /* The browser never retries"));
  const calls = [];
  const api = (url) => { calls.push(url); return Promise.resolve(answer); };
  const fn = new Function("api", src + "\nreturn calendarEvents;")(api);
  return { fn, calls };
}
const d = (s) => new Date(s + "T00:00:00Z");
const ev = (s) => ({ startTime: s + "T15:00:00Z" });

test("a month inside the calendar's window is not requested again", async () => {
  const c = calendar({ ok: true, status: 200, data: { configured: true, events: [ev("2026-11-30"), ev("2026-12-10"), ev("2027-01-02")] } });
  await c.fn(d("2026-11-30"), d("2027-01-04"));
  const month = await c.fn(d("2026-12-01"), d("2027-01-01"));
  assert.equal(c.calls.length, 1);
  assert.deepEqual(month.data.events, [ev("2026-12-10")]);
  assert.equal(month.data.configured, true);
  await c.fn(d("2026-12-20"), d("2027-02-01"));
  assert.equal(c.calls.length, 2, "a window that sticks out is requested");
});

test("long windows are never reused: the server may have cut them", async () => {
  const c = calendar({ ok: true, status: 200, data: { events: [] } });
  await c.fn(d("2026-01-01"), d("2027-01-01"));
  await c.fn(d("2026-12-01"), d("2027-01-01"));
  assert.equal(c.calls.length, 2);
});

test("the Calendly organization is asked for once, and again after a failure", async (t) => {
  const { getOrgUri } = require("../api/_lib/calendly");
  const real = global.fetch;
  t.after(() => { global.fetch = real; });
  let calls = 0;
  global.fetch = async () => { calls++; return calls === 1 ? { ok: false, status: 500, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ resource: { current_organization: "org-1" } }) }; };
  await assert.rejects(getOrgUri("t1"));
  assert.equal(await getOrgUri("t1"), "org-1");
  assert.equal(await getOrgUri("t1"), "org-1");
  assert.equal(calls, 2);
});
