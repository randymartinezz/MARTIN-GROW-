"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { install, call } = require("./redis-mock");

const mock = install();
const store = require("../api/_lib/store");
const crm = require("../api/_lib/crm");
const leadApi = require("../api/lead");
const crmApi = require("../api/admin/crm");
const adminLeadApi = require("../api/admin/lead");
const meApi = require("../api/admin/me");
const configApi = require("../api/config");

async function staff(username, role, disabled) {
  await store.saveUser(username, { username, role, passwordHash: "x", disabled: !!disabled });
  const token = "tok-" + username;
  await store.createSession(token, { username, role }, 3600);
  return "mg_admin_session=" + token;
}

function application(over) {
  return Object.assign({
    name: "Ana Pérez", email: "Ana@Example.com", phone: "+1 (809) 555-1234",
    company: "Café Sol", industry: "Restaurantes", stage: "En crecimiento",
    objectives: ["Más clientes"], timeline: "Este mes", instagram: "@cafesol", website: "https://www.cafesol.do",
  }, over || {});
}

test.beforeEach(() => mock.reset());

test("preview never uses the production database variables", () => {
  const saved = { ...process.env };
  process.env.KV_REST_API_URL = "https://prod.upstash.io";
  process.env.KV_REST_API_TOKEN = "prod";
  delete process.env.DATA_MARTIN_GROW_KV_REST_API_URL;
  delete process.env.DATA_MARTIN_GROW_KV_REST_API_TOKEN;
  assert.equal(store.isConfigured(), false);
  assert.equal(store.describe().database, "preview");
  process.env.VERCEL_ENV = "production";
  assert.equal(store.describe().host, "prod.upstash.io");
  // Preview DB variables also present in Production must not be used there.
  process.env.DATA_MARTIN_GROW_KV_REST_API_URL = "https://preview-db.upstash.io";
  process.env.DATA_MARTIN_GROW_KV_REST_API_TOKEN = "p";
  assert.equal(store.describe().host, "prod.upstash.io");
  Object.assign(process.env, saved);
  process.env.VERCEL_ENV = "preview";
  delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN;
  assert.equal(store.describe().host, "mock-preview.upstash.io");
});

test("/api/config reports the database label without host or token", async () => {
  const r = await call(configApi);
  assert.deepEqual(r.data.store, { environment: "preview", database: "preview", configured: true });
  assert.ok(!JSON.stringify(r.data).includes("upstash"));
});

test("a new application creates one contact and one company", async () => {
  const r = await call(leadApi, { method: "POST", body: application() });
  assert.equal(r.data.secureStored, true);
  const contactId = await crm.contactIdForLead(r.data.id);
  const c = await crm.getContact(contactId);
  assert.equal(c.email, "ana@example.com");
  assert.deepEqual(c.leadIds, [r.data.id]);
  assert.equal(c.qualification[0].stage, "En crecimiento");
  const co = await crm.getCompany(c.companyId);
  assert.equal(co.name, "Café Sol");
  assert.deepEqual(co.contactIds, [contactId]);
  assert.equal(await crm.countContacts(), 1);
});

test("same email applying twice links to the same contact (no duplicate)", async () => {
  const a = await call(leadApi, { method: "POST", body: application() });
  const b = await call(leadApi, { method: "POST", body: application({ email: " ANA@example.com ", timeline: "Próximo mes" }) });
  const ca = await crm.contactIdForLead(a.data.id);
  const cb = await crm.contactIdForLead(b.data.id);
  assert.equal(ca, cb);
  const c = await crm.getContact(ca);
  assert.equal(c.leadIds.length, 2);
  assert.equal(c.qualification[1].timeline, "Próximo mes");
  assert.equal(await crm.countContacts(), 1);
  const act = await crm.listActivity(ca);
  assert.deepEqual(act.map((x) => x.type), ["application", "contact_created"]);
});

test("same phone with a different email is flagged, never merged", async () => {
  await call(leadApi, { method: "POST", body: application() });
  const b = await call(leadApi, { method: "POST", body: application({ name: "Luis", email: "luis@example.com", phone: "809-555-1234" }) });
  const c = await crm.getContact(await crm.contactIdForLead(b.data.id));
  assert.equal(c.possibleDuplicateOf.length, 1);
  assert.equal(await crm.countContacts(), 2);
  assert.equal((await crm.listReview()).length, 1);
});

test("concurrent submissions with the same email create one contact", async () => {
  await Promise.all([1, 2, 3].map((i) => call(leadApi, { method: "POST", body: application({ timeline: "t" + i }) })));
  assert.equal(await crm.countContacts(), 1);
  const [c] = await crm.listContacts();
  assert.equal(c.leadIds.length, 3);
});

test("linking is idempotent", async () => {
  const r = await call(leadApi, { method: "POST", body: application() });
  const lead = await store.getLead(r.data.id);
  const again = await crm.linkLead(r.data.id, lead, "test");
  assert.equal(again.linked, false);
  assert.equal((await crm.listContacts())[0].leadIds.length, 1);
});

test("backfill: dry run writes nothing, run links existing leads, re-run is a no-op", async () => {
  // Leads saved the old way (before the CRM existed).
  const t = Date.now();
  await store.saveLead("old-1", application(), 400); await store.addLeadToIndex("old-1", t - 3000);
  await store.saveLead("old-2", application({ email: "ana@example.com" }), 400); await store.addLeadToIndex("old-2", t - 2000);
  await store.saveLead("old-3", application({ name: "Luis", email: "luis@x.com" }), 400); await store.addLeadToIndex("old-3", t - 1000);
  await store.addLeadToIndex("expired-1", t - 5000); // in the index, record gone
  const owner = await staff("randy", "owner");
  const manager = await staff("mgr", "manager");

  const before = JSON.stringify([...mock.kv.entries()].map(([k, v]) => [k, [...(v.value instanceof Map ? v.value : v.value instanceof Set ? v.value : [v.value])]]));
  const plan = await call(crmApi, { query: { r: "backfill" }, cookie: owner });
  assert.equal(plan.status, 200);
  assert.equal(plan.data.plan.contactsToCreate, 2);
  assert.equal(plan.data.plan.applicationsLinkedToExistingContact, 1);
  assert.equal(plan.data.plan.leadsExpiredOrMissing, 1);
  assert.equal(plan.data.plan.flaggedForReview.length, 1);
  const after = JSON.stringify([...mock.kv.entries()].map(([k, v]) => [k, [...(v.value instanceof Map ? v.value : v.value instanceof Set ? v.value : [v.value])]]));
  assert.equal(after, before, "dry run must not write");

  assert.equal((await call(crmApi, { query: { r: "backfill" }, cookie: manager })).status, 403);
  assert.equal((await call(crmApi, { method: "POST", query: { r: "backfill" }, body: {}, cookie: owner })).status, 400);

  const leadBefore = await store.getLead("old-1");
  const run = await call(crmApi, { method: "POST", query: { r: "backfill" }, body: { confirm: "VINCULAR" }, cookie: owner });
  assert.equal(run.data.result.created, 2);
  assert.equal(run.data.result.linkedToExisting, 1);
  assert.equal(run.data.result.remaining, 0);
  assert.deepEqual(await store.getLead("old-1"), leadBefore, "lead records are untouched");
  const rerun = await call(crmApi, { method: "POST", query: { r: "backfill" }, body: { confirm: "VINCULAR" }, cookie: owner });
  assert.equal(rerun.data.result.processed, 0);
  assert.equal(await crm.countContacts(), 2);
});

test("contact edits: version lock, email uniqueness, owner validation, activity", async () => {
  const owner = await staff("randy", "owner");
  await staff("mgr", "manager");
  await call(leadApi, { method: "POST", body: application() });
  const b = await call(leadApi, { method: "POST", body: application({ name: "Luis", email: "luis@x.com", phone: "" }) });
  const id = await crm.contactIdForLead(b.data.id);
  const c = await crm.getContact(id);

  let r = await call(crmApi, { method: "PATCH", query: { r: "contact" }, body: { id, version: c.version, email: "ana@example.com" }, cookie: owner });
  assert.equal(r.status, 409); assert.equal(r.data.error, "email_in_use");
  r = await call(crmApi, { method: "PATCH", query: { r: "contact" }, body: { id, version: c.version, owner: "nobody" }, cookie: owner });
  assert.equal(r.data.error, "invalid_owner");
  r = await call(crmApi, { method: "PATCH", query: { r: "contact" }, body: { id, version: c.version, owner: "mgr", email: "luis@new.com", industry: "Retail" }, cookie: owner });
  assert.equal(r.status, 200);
  assert.equal(r.data.contact.owner, "mgr");
  assert.equal(await crm.contactIdForEmail("luis@new.com"), id);
  assert.equal(await crm.contactIdForEmail("luis@x.com"), null);
  r = await call(crmApi, { method: "PATCH", query: { r: "contact" }, body: { id, version: c.version, name: "Stale" }, cookie: owner });
  assert.equal(r.status, 409); assert.equal(r.data.error, "version_conflict");

  r = await call(crmApi, { method: "POST", query: { r: "note" }, body: { contactId: id, text: "Llamar el lunes" }, cookie: owner });
  assert.equal(r.status, 200);
  const profile = await call(crmApi, { query: { r: "contact", id }, cookie: owner });
  const types = profile.data.activity.map((a) => a.type);
  assert.deepEqual(types.slice(0, 3), ["note", "contact_updated", "owner_changed"]);
  assert.equal(profile.data.leads.length, 1);
  assert.equal(profile.data.activity[0].by, "randy");
});

test("sales status change on a lead is recorded on the contact", async () => {
  const owner = await staff("randy", "owner");
  const a = await call(leadApi, { method: "POST", body: application() });
  await call(adminLeadApi, { method: "PATCH", body: { id: a.data.id, salesStatus: "contactado" }, cookie: owner });
  const act = await crm.listActivity(await crm.contactIdForLead(a.data.id));
  assert.equal(act[0].type, "sales_status");
  assert.deepEqual([act[0].data.from, act[0].data.to], ["nuevo", "contactado"]);
});

test("access control: no session, client session, disabled staff", async () => {
  assert.equal((await call(crmApi, { query: { r: "contacts" } })).status, 401);
  await store.createClientSession("ct", { username: "vd", clientId: "verano" }, 3600);
  assert.equal((await call(crmApi, { query: { r: "contacts" }, cookie: "mg_client_session=ct" })).status, 401);
  const cookie = await staff("mgr", "manager");
  assert.equal((await call(crmApi, { query: { r: "contacts" }, cookie })).status, 200);
  await store.saveUser("mgr", { username: "mgr", role: "manager", passwordHash: "x", disabled: true });
  assert.equal((await call(crmApi, { query: { r: "contacts" }, cookie })).status, 401, "disabled user's open session is cut off");
  assert.equal((await call(meApi, { cookie })).status, 401);
});
