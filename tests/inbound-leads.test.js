"use strict";
// Website form + Calendly webhook -> leads, contacts and pipeline.
// Everything is mocked: no request leaves this process.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { Readable } = require("node:stream");
const { install, call } = require("./redis-mock");

const mock = install();
const store = require("../api/_lib/store");
const crm = require("../api/_lib/crm");
const pipeline = require("../api/_lib/crm-pipeline");
const leadApi = require("../api/lead");
const webhookApi = require("../api/calendly-webhook");
const leadsApi = require("../api/admin/leads");
const metricsApi = require("../api/admin/metrics");
const crmApi = require("../api/admin/crm");

const KEY = "test-signing-key";
const API = "https://api.calendly.com/scheduled_events/";

test.beforeEach(async () => {
  mock.reset();
  delete process.env.CALENDLY_WEBHOOK_SIGNING_KEY;
  await store.setCalendlyWebhookSigningKey(KEY);
});

async function staff(username, role) {
  await store.saveUser(username, { username, role, passwordHash: "x", disabled: false });
  await store.createSession("tok-" + username, { username, role }, 3600);
  return "mg_admin_session=tok-" + username;
}

async function apply(over) {
  const body = Object.assign({ name: "Ana Prueba", email: "ana@ejemplo.test", phone: "+1 809 555 1234", company: "Café Prueba" }, over);
  return (await call(leadApi, { method: "POST", body })).data.id;
}

const eventUri = (n) => API + "EVENT-000" + n;
const inviteeUri = (n) => eventUri(n) + "/invitees/INVITEE-000" + n;

function invitee(n, over) {
  return Object.assign({
    uri: inviteeUri(n), event: eventUri(n), email: "ana@ejemplo.test", name: "Ana Prueba", status: "active",
    created_at: "2026-12-20T12:00:00.000000Z", tracking: {}, rescheduled: false, old_invitee: null, new_invitee: null,
    scheduled_event: { uri: eventUri(n), start_time: "2026-12-28T15:00:00.000000Z" },
  }, over);
}

function webhook(event, payload, { key = KEY, t = Math.floor(Date.now() / 1000) } = {}) {
  const raw = JSON.stringify({ event, payload });
  const sig = crypto.createHmac("sha256", key).update(t + "." + raw).digest("hex");
  return new Promise((resolve) => {
    const req = Readable.from([Buffer.from(raw)]);
    req.method = "POST";
    req.headers = { "calendly-webhook-signature": "t=" + t + ",v1=" + sig };
    const res = { status(c) { this.code = c; return this; }, json(d) { resolve({ status: this.code, data: d }); } };
    webhookApi(req, res);
  });
}
const created = (n, over) => webhook("invitee.created", invitee(n, over));
const canceled = (n, over) => webhook("invitee.canceled", invitee(n, Object.assign({ status: "canceled", cancellation: { reason: "Viaje", canceler_type: "invitee" } }, over)));

async function totals() {
  return {
    leads: await store.countLeads(),
    confirmed: await store.countConfirmedLeads(),
    contacts: await crm.countContacts(),
    opps: (await pipeline.listOpps()).length,
  };
}
const history = async (contactId, type) => (await crm.listActivity(contactId)).filter((a) => a.type === type);

test("application then booking: browser and webhook together leave one contact, one deal, one history entry", async () => {
  const id = await apply();
  const contactId = await crm.contactIdForLead(id);
  assert.equal((await pipeline.listOppsForContact(contactId))[0].stage, "nuevo_lead");
  const browser = () => call(leadApi, { method: "POST", body: { id, calendlyConfirmed: true, calendlyEventUri: eventUri(1), calendlyInviteeUri: inviteeUri(1) } });
  await Promise.all([browser(), created(1, { tracking: { utm_content: id } })]);
  await created(1, { tracking: { utm_content: id } }); // Calendly retry
  await browser();
  const lead = await store.getLead(id);
  assert.equal(lead.bookingStatus, "confirmed");
  assert.equal(lead.serverVerified, true, "the browser never overwrites the verified record");
  assert.equal(lead.company, "Café Prueba");
  assert.equal((await pipeline.listOppsForContact(contactId))[0].stage, "llamada_agendada");
  assert.equal((await history(contactId, "booking_confirmed")).length, 1);
  assert.deepEqual(await totals(), { leads: 1, confirmed: 1, contacts: 1, opps: 1 });
});

test("a browser confirmation for an unknown application invents nothing", async () => {
  const r = await call(leadApi, { method: "POST", body: { id: "no-such-lead", calendlyConfirmed: true, calendlyInviteeUri: inviteeUri(1) } });
  assert.deepEqual([r.status, r.data.stored, r.data.updated], [200, false, false]);
  assert.equal(await store.getLead("no-such-lead"), null);
  assert.deepEqual(await totals(), { leads: 0, confirmed: 0, contacts: 0, opps: 0 });
});

test("booking made on Calendly's own page by someone unknown becomes a lead, a contact and a deal, once", async () => {
  await Promise.all([created(1, { email: "Nuevo@Ejemplo.test", name: "Nuevo Prueba" }), created(1, { email: "Nuevo@Ejemplo.test", name: "Nuevo Prueba" })]);
  assert.deepEqual(await totals(), { leads: 1, confirmed: 1, contacts: 1, opps: 1 });
  const [c] = await crm.listContacts();
  assert.equal(c.email, "nuevo@ejemplo.test");
  const [o] = await pipeline.listOppsForContact(c.id);
  assert.equal(o.stage, "llamada_agendada");
  const lead = await store.getLead(c.leadIds[0]);
  assert.equal(lead.source, "calendly");
  assert.equal(lead.whatsappConsent, false, "consent is never assumed");
});

test("booking without the lead id: exact email confirms the pending application, no duplicate", async () => {
  const id = await apply();
  await created(1, { email: "ANA@ejemplo.test" });
  assert.equal((await store.getLead(id)).bookingStatus, "confirmed");
  assert.deepEqual(await totals(), { leads: 1, confirmed: 1, contacts: 1, opps: 1 });
});

test("booking by a contact with no application: same contact, its deal moves, later stages stay", async () => {
  const { contact } = await crm.createManualContact({ name: "Luis Prueba", email: "luis@ejemplo.test" }, "randy");
  await created(1, { email: "luis@ejemplo.test" });
  let [o] = await pipeline.listOppsForContact(contact.id);
  assert.equal(o.stage, "llamada_agendada", "a contact without a deal gets one");
  await pipeline.updateOpp(o.id, { stage: "negociacion" }, o.version, "randy", []);
  await created(2, { email: "luis@ejemplo.test" });
  const opps = await pipeline.listOppsForContact(contact.id);
  assert.deepEqual(opps.map((x) => x.stage), ["negociacion"]);
  assert.equal((await history(contact.id, "booking_confirmed")).length, 2);
  assert.deepEqual(await totals(), { leads: 0, confirmed: 0, contacts: 1, opps: 1 });
});

test("cancellation: the lead stops counting as booked, the history says so, repeats change nothing", async () => {
  const id = await apply();
  await created(1, { tracking: { utm_content: id } });
  await canceled(1, { tracking: { utm_content: id } });
  await canceled(1, { tracking: { utm_content: id } });
  const lead = await store.getLead(id);
  assert.deepEqual([lead.bookingStatus, lead.calendlyConfirmed, lead.calendlyCancelReason], ["canceled", false, "Viaje"]);
  assert.equal(await store.countConfirmedLeads(), 0);
  const contactId = await crm.contactIdForLead(id);
  assert.equal((await history(contactId, "booking_canceled")).length, 1);
  // A late browser message can't bring it back; a new real booking does.
  await call(leadApi, { method: "POST", body: { id, calendlyConfirmed: true, calendlyInviteeUri: inviteeUri(1) } });
  assert.equal((await store.getLead(id)).bookingStatus, "canceled");
  await created(2);
  assert.equal((await store.getLead(id)).bookingStatus, "confirmed");
  assert.equal(await store.countConfirmedLeads(), 1);
});

test("cancellation of a booking confirmed before this change (no booking record) is applied", async () => {
  const id = await apply();
  await call(leadApi, { method: "POST", body: { id, calendlyConfirmed: true, calendlyEventUri: eventUri(1), calendlyInviteeUri: inviteeUri(1) } });
  await canceled(1);
  assert.equal((await store.getLead(id)).bookingStatus, "canceled");
});

test("cancellation that arrives before its booking ends as canceled", async () => {
  const id = await apply();
  await canceled(1, { tracking: { utm_content: id } });
  await created(1, { tracking: { utm_content: id } });
  assert.equal((await store.getLead(id)).bookingStatus, "canceled");
  assert.equal(await store.countConfirmedLeads(), 0);
});

for (const order of ["canceled first", "created first"]) {
  test("reschedule (" + order + ") keeps one lead and one deal, on the new time", async () => {
    const id = await apply();
    await created(1, { tracking: { utm_content: id } });
    const steps = [
      () => canceled(1, { rescheduled: true, new_invitee: inviteeUri(2) }),
      () => created(2, { old_invitee: inviteeUri(1) }),
    ];
    if (order === "created first") steps.reverse();
    for (const s of steps) await s();
    const lead = await store.getLead(id);
    assert.equal(lead.bookingStatus, "confirmed");
    assert.equal(lead.calendlyInviteeUri, inviteeUri(2));
    const contactId = await crm.contactIdForLead(id);
    assert.equal((await history(contactId, "booking_rescheduled")).length, 1);
    assert.equal((await history(contactId, "booking_canceled")).length, 0);
    assert.deepEqual(await totals(), { leads: 1, confirmed: 1, contacts: 1, opps: 1 });
  });
}

test("forged or stale webhooks change nothing", async () => {
  assert.equal((await webhook("invitee.created", invitee(1), { key: "other" })).status, 401);
  assert.equal((await webhook("invitee.created", invitee(1), { t: Math.floor(Date.now() / 1000) - 3600 })).status, 401);
  assert.deepEqual(await totals(), { leads: 0, confirmed: 0, contacts: 0, opps: 0 });
});

test("a storage failure answers 503 so Calendly retries, and the retry records it once", async () => {
  const id = await apply();
  const real = global.fetch;
  global.fetch = async (url, opts) => {
    if (JSON.parse(opts.body)[0] === "lpush") throw new Error("down");
    return real(url, opts);
  };
  const failed = await created(1, { tracking: { utm_content: id } });
  global.fetch = real;
  assert.equal(failed.status, 503);
  assert.equal((await created(1, { tracking: { utm_content: id } })).status, 200);
  const contactId = await crm.contactIdForLead(id);
  assert.equal((await history(contactId, "booking_confirmed")).length, 1);
  assert.equal((await pipeline.listOppsForContact(contactId))[0].stage, "llamada_agendada");
});

test("owner and manager see the lead, the metrics and the meeting even if booked with another email; sales don't", async () => {
  const cookies = { randy: await staff("randy", "owner"), sere: await staff("sere", "manager") };
  const rep = await staff("vendedor", "sales");
  const id = await apply();
  await created(1, { tracking: { utm_content: id }, email: "otro@ejemplo.test" });
  const contactId = await crm.contactIdForLead(id);
  const redis = global.fetch;
  process.env.CALENDLY_API_TOKEN = "test";
  global.fetch = async (url, opts) => {
    if (!String(url).startsWith("https://api.calendly.com/")) return redis(url, opts);
    const ok = (data) => ({ ok: true, status: 200, json: async () => data });
    if (url.endsWith("/users/me")) return ok({ resource: { current_organization: "ORG" } });
    if (url.includes("invitee_email=")) return ok({ collection: [] });
    assert.equal(url, eventUri(1));
    return ok({ resource: { uri: eventUri(1), name: "Llamada", status: "active", start_time: "2026-12-28T15:00:00Z", end_time: "2026-12-28T15:30:00Z" } });
  };
  try {
    for (const cookie of Object.values(cookies)) {
      const list = await call(leadsApi, { cookie });
      assert.deepEqual(list.data.leads.map((l) => [l.id, l.bookingStatus]), [[id, "confirmed"]]);
      assert.equal((await call(metricsApi, { cookie })).data.scheduled, 1);
      const prof = await call(crmApi, { query: { r: "contact", id: contactId }, cookie });
      assert.deepEqual(prof.data.meetings.map((m) => m.uuid), ["EVENT-0001"]);
    }
    assert.equal((await call(leadsApi, { cookie: rep })).status, 403);
    assert.equal((await call(crmApi, { query: { r: "contact", id: contactId }, cookie: rep })).status, 404);
  } finally {
    global.fetch = redis;
    delete process.env.CALENDLY_API_TOKEN;
  }
});
