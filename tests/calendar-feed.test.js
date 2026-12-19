"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { install, call } = require("./redis-mock");

const mock = install();
const store = require("../api/_lib/store");
const crmLib = require("../api/_lib/crm");
const appts = require("../api/_lib/crm-appointments");
const tasks = require("../api/_lib/crm-tasks");
const { buildProject } = require("../api/_lib/project-create");
const adminFeed = require("../api/admin/calendar-feed");
const publicFeed = require("../api/calendar-feed");
const integrations = require("../api/_lib/integrations");

async function staff(username, role, extra) {
  await store.saveUser(username, Object.assign({ username, role, passwordHash: "x", disabled: false }, extra || {}));
  await store.createSession("tok-" + username, { username, role }, 3600);
  return "mg_admin_session=tok-" + username;
}
const tokenOf = (url) => new URL(url).searchParams.get("t");

test.beforeEach(() => mock.reset());

test("only owner and manager get a link; it is shown once and stored only as a hash", async () => {
  const randy = await staff("randy", "owner");
  const vend = await staff("vendedor", "sales");
  assert.equal((await call(adminFeed, { method: "POST", cookie: vend })).status, 403);
  const r = await call(adminFeed, { method: "POST", cookie: randy });
  assert.equal(r.status, 200);
  const t = tokenOf(r.data.url);
  assert.ok(t && t.length >= 40);
  assert.ok(![...mock.kv.values()].some((e) => String(e.value).includes(t)), "the token itself is never stored");
  const g = await call(adminFeed, { cookie: randy });
  assert.equal(g.data.active, true);
  assert.equal(g.data.url, undefined, "the link isn't shown again");
});

test("the feed has internal meetings, follow-ups and deliveries, never Calendly, with stable ids", async () => {
  const randy = await staff("randy", "owner");
  const c = await crmLib.createManualContact({ name: "Ana", company: "Café Demo", email: "ana@ejemplo.test" }, "randy");
  const start = new Date(Date.now() + 2 * 86400e3).toISOString();
  const a = await appts.createAppointment({ contactId: c.contact.id, start, durationMinutes: 45, meetUrl: "https://meet.google.com/abc-defg-hij" }, "randy", ["randy"]);
  assert.ok(!a.error, a.error);
  const gone = await appts.createAppointment({ contactId: c.contact.id, start: new Date(Date.now() + 3 * 86400e3).toISOString() }, "randy", ["randy"]);
  await appts.updateAppointment(gone.appointment.id, { action: "cancel" }, gone.appointment.version, "randy", ["randy"]);
  const due = new Date(Date.now() + 86400e3).toISOString().slice(0, 10);
  const k = await tasks.createTask({ title: "Enviar propuesta", dueDate: due, contactId: c.contact.id, owner: "randy" }, "randy");
  assert.ok(!k.error, k.error);
  const built = buildProject("cafe-demo", { businessName: "Café Demo", startDate: "2026-12-01", deliveryDate: "2027-01-15" }, "randy");
  await store.saveProject("cafe-demo", built.project);
  await store.addClientIdToIndex("cafe-demo");

  const url = (await call(adminFeed, { method: "POST", cookie: randy })).data.url;
  const r = await call(publicFeed, { query: { t: tokenOf(url) } });
  assert.equal(r.status, 200);
  assert.match(r.headers["content-type"], /text\/calendar/);
  const ics = r.data;
  assert.ok(ics.startsWith("BEGIN:VCALENDAR\r\n") && ics.endsWith("END:VCALENDAR\r\n"));
  const unfolded = ics.replace(/\r\n /g, "");
  assert.equal((unfolded.match(/BEGIN:VEVENT/g) || []).length, 3, "the cancelled meeting is left out");
  assert.ok(unfolded.includes("UID:cita-" + a.appointment.id + "@crm.mvrtin.com"));
  assert.ok(unfolded.includes("URL:https://meet.google.com/abc-defg-hij"), "the Meet link is kept");
  assert.ok(unfolded.includes("SUMMARY:Seguimiento: Enviar propuesta · Café Demo"));
  assert.ok(unfolded.includes("SUMMARY:Entrega: Café Demo"));
  assert.ok(!/calendly/i.test(unfolded));
  assert.ok(ics.split("\r\n").every((l) => Buffer.byteLength(l) <= 75), "lines are folded");
  const again = await call(publicFeed, { query: { t: tokenOf(url) } });
  assert.deepEqual(again.data.match(/UID:[^\r]+/g), r.data.match(/UID:[^\r]+/g), "same ids on every fetch");
});

test("regenerating or revoking kills the old link; a disabled or demoted account loses access", async () => {
  const randy = await staff("randy", "owner");
  const sere = await staff("seretusol", "manager");
  const first = tokenOf((await call(adminFeed, { method: "POST", cookie: randy })).data.url);
  const second = tokenOf((await call(adminFeed, { method: "POST", cookie: randy })).data.url);
  assert.equal((await call(publicFeed, { query: { t: first } })).status, 404);
  assert.equal((await call(publicFeed, { query: { t: second } })).status, 200);
  await call(adminFeed, { method: "DELETE", cookie: randy });
  assert.equal((await call(publicFeed, { query: { t: second } })).status, 404);

  const s = tokenOf((await call(adminFeed, { method: "POST", cookie: sere })).data.url);
  assert.equal((await call(publicFeed, { query: { t: s } })).status, 200);
  await store.saveUser("seretusol", { username: "seretusol", role: "sales", passwordHash: "x", disabled: false });
  assert.equal((await call(publicFeed, { query: { t: s } })).status, 404);
  assert.equal((await call(publicFeed, { query: { t: "nada" } })).status, 404);
  const log = await integrations.listAudit(10, "google_calendar");
  assert.deepEqual(log.map((e) => e.action).slice(0, 4), ["feed_created", "feed_revoked", "feed_regenerated", "feed_created"]);
});
