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
  assert.deepEqual(act.map((x) => x.type), ["application", "opp_created", "contact_created"]);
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

/* ------------------------------ Phase B ------------------------------ */
const pipeline = require("../api/_lib/crm-pipeline");
const usersApi = require("../api/admin/users");

async function contactFor(over) {
  const r = await call(leadApi, { method: "POST", body: application(over) });
  return crm.contactIdForLead(r.data.id);
}

test("a new application opens one 'Nuevo lead' opportunity; a repeat application doesn't add a second", async () => {
  const id = await contactFor();
  await contactFor({ timeline: "otra" });
  const opps = await pipeline.listOppsForContact(id);
  assert.equal(opps.length, 1);
  assert.equal(opps[0].stage, "nuevo_lead");
  assert.equal(opps[0].value, null, "no invented value");
});

test("stage changes: history, version lock, one open deal per contact, won/lost reopen rules", async () => {
  const owner = await staff("randy", "owner");
  const id = await contactFor();
  let [opp] = await pipeline.listOppsForContact(id);
  let r = await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: { id: opp.id, version: opp.version, stage: "propuesta_enviada", value: "1,500", expectedCloseDate: "2027-01-15" }, cookie: owner });
  assert.equal(r.status, 200);
  assert.equal(r.data.opp.value, 1500);
  r = await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: { id: opp.id, version: opp.version, stage: "ganado" }, cookie: owner });
  assert.equal(r.status, 409, "stale version refused");
  opp = r.data.opp;
  // Second open deal for the same contact is refused.
  r = await call(crmApi, { method: "POST", query: { r: "opp" }, body: { contactId: id, title: "Otra" }, cookie: owner });
  assert.equal(r.status, 409); assert.equal(r.data.error, "open_opportunity_exists");
  // Win it; now a new deal can be opened, and the won one can't reopen while that's open.
  r = await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: { id: opp.id, version: opp.version, stage: "ganado" }, cookie: owner });
  assert.equal(r.data.opp.stage, "ganado"); assert.ok(r.data.opp.closedAt);
  const won = r.data.opp;
  r = await call(crmApi, { method: "POST", query: { r: "opp" }, body: { contactId: id, title: "Fase 2" }, cookie: owner });
  assert.equal(r.status, 200);
  r = await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: { id: won.id, version: won.version, stage: "negociacion" }, cookie: owner });
  assert.equal(r.data.error, "open_opportunity_exists");
  const act = (await crm.listActivity(id)).map((a) => a.type);
  assert.ok(act.includes("stage_changed") && act.includes("opp_created") && act.includes("opp_updated"));
  // Invalid input is rejected server-side.
  const fresh = (await pipeline.listOppsForContact(id)).find(pipeline.isOpen);
  for (const bad of [{ stage: "pagado" }, { value: -5 }, { value: "abc" }, { nextFollowUpAt: "15/01/2027" }, { currency: "EUR" }, { owner: "ghost" }]) {
    r = await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: Object.assign({ id: fresh.id, version: fresh.version }, bad), cookie: owner });
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
});

test("won is not paid: no payment or project is created by winning", async () => {
  const owner = await staff("randy", "owner");
  const id = await contactFor();
  const [opp] = await pipeline.listOppsForContact(id);
  const r = await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: { id: opp.id, version: opp.version, stage: "ganado" }, cookie: owner });
  assert.equal(r.data.opp.projectClientId, null);
  assert.equal(r.data.opp.payment, undefined);
  assert.deepEqual(await store.listClientIds(), []);
});

test("sales role: sees and edits only own deals/contacts, can't reassign, no legacy admin endpoints", async () => {
  const owner = await staff("randy", "owner");
  const rep = await staff("vendedor", "sales");
  await staff("otro", "sales");
  const mineC = await contactFor({ email: "mio@x.com", phone: "" });
  const theirsC = await contactFor({ email: "suyo@x.com", phone: "" });
  const [mine] = await pipeline.listOppsForContact(mineC);
  const [theirs] = await pipeline.listOppsForContact(theirsC);
  await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: { id: mine.id, version: mine.version, owner: "vendedor" }, cookie: owner });
  await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: { id: theirs.id, version: theirs.version, owner: "otro" }, cookie: owner });

  let r = await call(crmApi, { query: { r: "pipeline" }, cookie: rep });
  assert.deepEqual(r.data.opportunities.map((o) => o.id), [mine.id]);
  r = await call(crmApi, { query: { r: "contacts" }, cookie: rep });
  assert.deepEqual(r.data.contacts.map((c) => c.id), [mineC]);
  assert.equal((await call(crmApi, { query: { r: "contact", id: theirsC }, cookie: rep })).status, 404);
  assert.equal((await call(crmApi, { query: { r: "contact", id: mineC }, cookie: rep })).status, 200);
  const t = await pipeline.getOpp(theirs.id);
  assert.equal((await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: { id: t.id, version: t.version, stage: "perdido" }, cookie: rep })).status, 404);
  const m = await pipeline.getOpp(mine.id);
  assert.equal((await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: { id: m.id, version: m.version, owner: "otro" }, cookie: rep })).status, 403);
  assert.equal((await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: { id: m.id, version: m.version, stage: "contacto_iniciado" }, cookie: rep })).status, 200);
  assert.equal((await call(crmApi, { method: "POST", query: { r: "note" }, body: { contactId: theirsC, text: "x" }, cookie: rep })).status, 404);
  assert.equal((await call(crmApi, { query: { r: "review" }, cookie: rep })).status, 404);
  assert.equal((await call(crmApi, { query: { r: "backfill" }, cookie: rep })).status, 403);
  const ov = await call(crmApi, { query: { r: "overview" }, cookie: rep });
  assert.equal(ov.data.scope, "mine");
  assert.equal(ov.data.summary.openOpportunities, 1);
  assert.ok(ov.data.activity.every((a) => a.contactId === mineC));
  // Legacy owner/manager endpoints stay closed to sales.
  for (const h of ["leads", "lead", "metrics", "calendar", "clients", "project", "users"]) {
    const res = await call(require("../api/admin/" + h), { query: { id: "x", start: "2026-01-01", end: "2026-02-01" }, cookie: rep });
    assert.equal(res.status, 403, h);
  }
  assert.equal((await call(meApi, { cookie: rep })).data.role, "sales");
});

test("owner can create a sales account; managers can't create accounts", async () => {
  const owner = await staff("randy", "owner");
  const manager = await staff("mgr", "manager");
  let r = await call(usersApi, { method: "POST", body: { username: "rep1", password: "long-enough-1", role: "sales" }, cookie: owner });
  assert.equal(r.data.role, "sales");
  r = await call(usersApi, { method: "POST", body: { username: "rep2", password: "long-enough-1", role: "sales" }, cookie: manager });
  assert.equal(r.status, 403);
});

test("overview counts are real: values only summed where set, per currency", async () => {
  const owner = await staff("randy", "owner");
  const a = await contactFor({ email: "a@x.com", phone: "" });
  const b = await contactFor({ email: "b@x.com", phone: "" });
  await contactFor({ email: "c@x.com", phone: "" });
  const [oa] = await pipeline.listOppsForContact(a);
  const [ob] = await pipeline.listOppsForContact(b);
  await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: { id: oa.id, version: oa.version, value: 2400, nextFollowUpAt: "2020-01-01" }, cookie: owner });
  await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: { id: ob.id, version: ob.version, stage: "perdido", lostReason: "Presupuesto" }, cookie: owner });
  const s = (await call(crmApi, { query: { r: "overview" }, cookie: owner })).data.summary;
  assert.equal(s.openOpportunities, 2);
  assert.equal(s.lost, 1);
  assert.equal(s.won, 0);
  assert.equal(s.overdueFollowUps, 1);
  assert.deepEqual(s.stages.nuevo_lead, { count: 2, valued: 1, totals: { USD: 2400 } });
});

test("backfill maps the old sales status to the pipeline stage, and gives Phase A contacts their deal", async () => {
  const owner = await staff("randy", "owner");
  await store.saveLead("old-a", application({ email: "x1@x.com", phone: "", salesStatus: "en_negociacion" }), 400);
  await store.addLeadToIndex("old-a", Date.now() - 1000);
  await store.saveLead("old-b", application({ email: "x2@x.com", phone: "", salesStatus: "ganado" }), 400);
  await store.addLeadToIndex("old-b", Date.now() - 500);
  // A contact linked before Phase B (no opportunity yet).
  const lead = await store.getLead("old-a");
  await store.saveLead("pre-b", application({ email: "x3@x.com", phone: "", salesStatus: "contactado" }), 400);
  await store.addLeadToIndex("pre-b", Date.now() - 200);
  const preId = "c-pre";
  await store.cmd(["set", "crm:contact:" + preId, JSON.stringify({ id: preId, name: "Pre", email: "x3@x.com", leadIds: ["pre-b"], qualification: [], possibleDuplicateOf: [], version: 1 })]);
  await store.cmd(["zadd", "crm:contacts", "1", preId]);
  await store.cmd(["set", "crm:lead:pre-b", preId]);
  await store.cmd(["set", "crm:email:x3@x.com", preId]);
  assert.ok(lead);

  const plan = (await call(crmApi, { query: { r: "backfill" }, cookie: owner })).data.plan;
  assert.equal(plan.contactsWithoutOpportunity, 1);
  const run = (await call(crmApi, { method: "POST", query: { r: "backfill" }, body: { confirm: "VINCULAR" }, cookie: owner })).data.result;
  assert.equal(run.remaining, 0);
  const stageOf = async (email) => (await pipeline.listOppsForContact(await crm.contactIdForEmail(email)))[0].stage;
  assert.equal(await stageOf("x1@x.com"), "negociacion");
  assert.equal(await stageOf("x2@x.com"), "ganado");
  assert.equal(await stageOf("x3@x.com"), "contacto_iniciado");
  assert.equal((await store.getLead("old-a")).salesStatus, "en_negociacion", "lead record untouched");
});

/* ------------------------------ Phase C ------------------------------ */
const tasksLib = require("../api/_lib/crm-tasks");
const calendarApi = require("../api/admin/calendar");

// Calendly API stand-in layered over the Redis mock.
function withCalendly(events) {
  const redisFetch = global.fetch;
  process.env.CALENDLY_API_TOKEN = "test";
  global.fetch = async (url, opts) => {
    if (typeof url === "string" && url.startsWith("https://api.calendly.com/")) {
      const ok = (data) => ({ ok: true, status: 200, json: async () => data });
      if (url.endsWith("/users/me")) return ok({ resource: { current_organization: "https://api.calendly.com/organizations/ORG" } });
      const inv = url.match(/scheduled_events\/([^/]+)\/invitees/);
      if (inv) {
        const ev = events.find((e) => e.uuid === inv[1]);
        return ok({ collection: ev ? [ev.invitee] : [] });
      }
      if (url.includes("/scheduled_events?")) {
        const email = new URL(url).searchParams.get("invitee_email");
        const list = events.filter((e) => !email || e.invitee.email.toLowerCase() === email.toLowerCase());
        return ok({ collection: list.map((e) => ({ uri: "https://api.calendly.com/scheduled_events/" + e.uuid, name: "Llamada", status: e.status || "active", start_time: e.start, end_time: e.start, location: {} })), pagination: {} });
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }
    return redisFetch(url, opts);
  };
  return () => { global.fetch = redisFetch; delete process.env.CALENDLY_API_TOKEN; };
}

test("tasks: create, complete, overdue view, activity, validation", async () => {
  const owner = await staff("randy", "owner");
  await staff("mgr", "manager");
  const contactId = await contactFor();
  const [opp] = await pipeline.listOppsForContact(contactId);
  let r = await call(crmApi, { method: "POST", query: { r: "task" }, body: { title: "Enviar propuesta", dueDate: "2020-01-01", contactId, oppId: opp.id, owner: "mgr", notes: "Con precios" }, cookie: owner });
  assert.equal(r.status, 200);
  const t = r.data.task;
  assert.equal(t.owner, "mgr");
  await call(crmApi, { method: "POST", query: { r: "task" }, body: { title: "Sin fecha" }, cookie: owner });
  assert.equal((await call(crmApi, { method: "POST", query: { r: "task" }, body: { title: "" }, cookie: owner })).status, 400);
  assert.equal((await call(crmApi, { method: "POST", query: { r: "task" }, body: { title: "x", dueDate: "mañana" }, cookie: owner })).status, 400);
  assert.equal((await call(crmApi, { method: "POST", query: { r: "task" }, body: { title: "x", owner: "ghost" }, cookie: owner })).status, 400);

  r = await call(crmApi, { query: { r: "tasks", view: "overdue" }, cookie: owner });
  assert.deepEqual(r.data.tasks.map((x) => x.id), [t.id]);
  assert.ok(r.data.tasks[0].contactName);
  const ov = await call(crmApi, { query: { r: "overview" }, cookie: owner });
  assert.deepEqual(ov.data.tasks, { open: 2, overdue: 1, dueToday: 0 });

  r = await call(crmApi, { method: "PATCH", query: { r: "task" }, body: { id: t.id, version: t.version, status: "done" }, cookie: owner });
  assert.equal(r.data.task.status, "done"); assert.equal(r.data.task.completedBy, "randy");
  assert.equal((await call(crmApi, { method: "PATCH", query: { r: "task" }, body: { id: t.id, version: t.version, status: "open" }, cookie: owner })).status, 409);
  assert.equal((await call(crmApi, { query: { r: "tasks", view: "overdue" }, cookie: owner })).data.tasks.length, 0);
  assert.equal((await call(crmApi, { query: { r: "tasks", view: "done" }, cookie: owner })).data.tasks.length, 1);
  const profile = await call(crmApi, { query: { r: "contact", id: contactId }, cookie: owner });
  assert.equal(profile.data.tasks.length, 1);
  const types = profile.data.activity.map((a) => a.type);
  assert.ok(types.includes("task_created") && types.includes("task_completed"));
});

test("tasks: sales reps see and change only their own, can't reassign or attach to others' contacts", async () => {
  const owner = await staff("randy", "owner");
  const rep = await staff("vendedor", "sales");
  const mineC = await contactFor({ email: "m@x.com", phone: "" });
  const otherC = await contactFor({ email: "o@x.com", phone: "" });
  const [mo] = await pipeline.listOppsForContact(mineC);
  await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: { id: mo.id, version: mo.version, owner: "vendedor" }, cookie: owner });
  await call(crmApi, { method: "POST", query: { r: "task" }, body: { title: "De Randy" }, cookie: owner });
  let r = await call(crmApi, { method: "POST", query: { r: "task" }, body: { title: "Mía", contactId: mineC, owner: "randy" }, cookie: rep });
  assert.equal(r.data.task.owner, "vendedor", "owner forced to the rep");
  const mine = r.data.task;
  assert.equal((await call(crmApi, { method: "POST", query: { r: "task" }, body: { title: "x", contactId: otherC }, cookie: rep })).status, 404);
  r = await call(crmApi, { query: { r: "tasks" }, cookie: rep });
  assert.deepEqual(r.data.tasks.map((x) => x.title), ["Mía"]);
  const randyTask = (await tasksLib.listOpenTasks()).find((x) => x.title === "De Randy");
  assert.equal((await call(crmApi, { method: "PATCH", query: { r: "task" }, body: { id: randyTask.id, version: 1, status: "done" }, cookie: rep })).status, 404);
  assert.equal((await call(crmApi, { method: "PATCH", query: { r: "task" }, body: { id: mine.id, version: mine.version, owner: "randy" }, cookie: rep })).status, 403);
});

test("calendar links meetings to contacts by lead id, then exact email; nothing else", async () => {
  const owner = await staff("randy", "owner");
  const a = await call(leadApi, { method: "POST", body: application({ email: "ana@x.com", phone: "" }) });
  await contactFor({ name: "Luis", email: "luis@x.com", phone: "" });
  const restore = withCalendly([
    { uuid: "EVT-AAAA1", start: "2026-12-20T15:00:00Z", invitee: { status: "active", name: "Ana", email: "other@x.com", tracking: { utm_content: a.data.id } } },
    { uuid: "EVT-BBBB2", start: "2026-12-21T15:00:00Z", invitee: { status: "active", name: "Luis", email: "LUIS@x.com", tracking: {} } },
    { uuid: "EVT-CCCC3", start: "2026-12-22T15:00:00Z", invitee: { status: "active", name: "Ana", email: "stranger@x.com", tracking: {} } },
  ]);
  try {
    const r = await call(calendarApi, { query: { start: "2026-12-01T00:00:00Z", end: "2027-01-01T00:00:00Z" }, cookie: owner });
    const by = {};
    r.data.events.forEach((e) => { by[e.uuid] = e; });
    assert.equal(by["EVT-AAAA1"].matchedBy, "lead");
    assert.equal(by["EVT-BBBB2"].matchedBy, "email");
    assert.equal(by["EVT-CCCC3"].contactId, null, "same name is not a match");

    // Notes: the contact comes from Calendly, not from the request.
    let n = await call(crmApi, { method: "PATCH", query: { r: "meeting" }, body: { uuid: "EVT-BBBB2", notes: "Quiere propuesta", followUpStatus: "pendiente", contactId: "c-forged" }, cookie: owner });
    assert.equal(n.status, 200);
    assert.equal(n.data.meeting.contactId, by["EVT-BBBB2"].contactId);
    n = await call(crmApi, { method: "PATCH", query: { r: "meeting" }, body: { uuid: "EVT-BBBB2", followUpStatus: "inventado" }, cookie: owner });
    assert.equal(n.status, 400);
    const again = await call(calendarApi, { query: { start: "2026-12-01T00:00:00Z", end: "2027-01-01T00:00:00Z" }, cookie: owner });
    assert.equal(again.data.events.find((e) => e.uuid === "EVT-BBBB2").notes, "Quiere propuesta");

    // Appointment history on the profile (exact email via Calendly's filter).
    const prof = await call(crmApi, { query: { r: "contact", id: by["EVT-BBBB2"].contactId }, cookie: owner });
    assert.equal(prof.data.meetingsStatus, "ok");
    assert.deepEqual(prof.data.meetings.map((m) => m.uuid), ["EVT-BBBB2"]);
    assert.equal(prof.data.meetings[0].notes, "Quiere propuesta");
    assert.ok(prof.data.activity.some((x) => x.type === "meeting_updated"));

    // A sales rep can't annotate a meeting of a contact that isn't theirs.
    const rep = await staff("vendedor", "sales");
    assert.equal((await call(crmApi, { method: "PATCH", query: { r: "meeting" }, body: { uuid: "EVT-AAAA1", notes: "x" }, cookie: rep })).status, 404);
  } finally {
    restore();
  }
});

test("profile without Calendly configured says so instead of failing", async () => {
  const owner = await staff("randy", "owner");
  const id = await contactFor();
  const prof = await call(crmApi, { query: { r: "contact", id }, cookie: owner });
  assert.equal(prof.status, 200);
  assert.equal(prof.data.meetingsStatus, "not_configured");
});

/* ------------------------- Phase D: onboarding ------------------------- */
const clientsApi = require("../api/admin/clients");

async function wonDeal(owner) {
  const id = await contactFor();
  const [opp] = await pipeline.listOppsForContact(id);
  const r = await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: { id: opp.id, version: opp.version, stage: "ganado" }, cookie: owner });
  return r.data.opp;
}

function onb(owner, body) {
  return call(crmApi, { method: "POST", query: { r: "onboarding" }, body, cookie: owner });
}

const READY = { scope: "Web + CRM, 14 días", agreedStartDate: "2027-01-11", scopeConfirmed: true, requirementsReceived: true };

test("onboarding needs a won deal and confirmed scope + requirements before a project", async () => {
  const owner = await staff("randy", "owner");
  const id = await contactFor();
  let [opp] = await pipeline.listOppsForContact(id);
  let r = await onb(owner, Object.assign({ oppId: opp.id, version: opp.version, action: "save" }, READY));
  assert.equal(r.data.error, "deal_not_won");
  r = await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: { id: opp.id, version: opp.version, stage: "ganado" }, cookie: owner });
  opp = r.data.opp;
  r = await onb(owner, { oppId: opp.id, version: opp.version, action: "create", clientId: "cafe-sol" });
  assert.equal(r.data.error, "onboarding_not_started");
  r = await onb(owner, { oppId: opp.id, version: opp.version, action: "save", scope: "Web", scopeConfirmed: true });
  assert.equal(r.status, 200); assert.equal(r.data.opp.onboarding.status, "draft");
  opp = r.data.opp;
  r = await onb(owner, { oppId: opp.id, version: opp.version, action: "create", clientId: "cafe-sol" });
  assert.equal(r.data.error, "onboarding_requirements_missing");
  r = await onb(owner, { oppId: opp.id, version: opp.version, action: "save", agreedStartDate: "11/01/2027" });
  assert.equal(r.data.error, "invalid_date");
  assert.deepEqual(await store.listClientIds(), [], "nothing created yet");
});

test("create project from a won deal: draft roadmap, account, link, never twice", async () => {
  const owner = await staff("randy", "owner");
  let opp = await wonDeal(owner);
  let r = await onb(owner, Object.assign({ oppId: opp.id, version: opp.version, action: "save" }, READY));
  assert.equal(r.data.opp.onboarding.status, "ready");
  opp = r.data.opp;
  // Payment is recorded separately and doesn't touch the stage.
  r = await call(crmApi, { method: "PATCH", query: { r: "payment" }, body: { id: opp.id, version: opp.version, status: "parcial", note: "50% adelanto" }, cookie: owner });
  assert.equal(r.status, 200); assert.equal(r.data.opp.payment.status, "parcial"); assert.equal(r.data.opp.stage, "ganado");
  opp = r.data.opp;
  r = await call(crmApi, { method: "PATCH", query: { r: "payment" }, body: { id: opp.id, version: opp.version, status: "cobrado" }, cookie: owner });
  assert.equal(r.status, 400);
  r = await onb(owner, { oppId: opp.id, version: opp.version, action: "create", clientId: "cafe-sol", template: "mg-standard-14d", username: "cafesol", password: "una-clave-larga" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.project.roadmapDraft, true);
  assert.equal(r.data.account, "cafesol");
  const project = await store.getProject("cafe-sol");
  assert.equal(project.crm.opportunityId, opp.id);
  assert.equal(project.startDate, "2027-01-11");
  assert.ok(project.roadmapDraft, "roadmap stays a draft until approved in Clientes");
  assert.ok(!project.days || project.days.length === 0, "nothing published to the client");
  assert.equal((await store.getClientUser("cafesol")).clientId, "cafe-sol");
  opp = r.data.opp;
  assert.equal(opp.projectClientId, "cafe-sol"); assert.equal(opp.onboarding.status, "linked");
  // Second create / link on the same deal is refused.
  r = await onb(owner, { oppId: opp.id, version: opp.version, action: "create", clientId: "cafe-sol-2" });
  assert.equal(r.status, 409); assert.equal(r.data.error, "onboarding_already_linked");
  // The deal can't leave "ganado" once it has a project.
  r = await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: { id: opp.id, version: opp.version, stage: "perdido" }, cookie: owner });
  assert.equal(r.data.error, "deal_has_project");
  const act = (await crm.listActivity(opp.contactId)).map((a) => a.type);
  for (const t of ["onboarding_started", "payment_status_changed", "project_created"]) assert.ok(act.includes(t), t);
});

test("create refuses an existing client id or username; link attaches without duplicating", async () => {
  const owner = await staff("randy", "owner");
  // An existing project + account made the old way (Clientes form) — regression check.
  let r = await call(clientsApi, { method: "POST", body: { clientId: "existente", businessName: "Existente", username: "existente", password: "una-clave-larga" }, cookie: owner });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(await store.getProject("existente"));
  r = await call(clientsApi, { method: "POST", body: { clientId: "roadmap-co", template: "mg-standard-14d", username: "roadmapco", password: "una-clave-larga" }, cookie: owner });
  assert.equal(r.data.error, "start_date_required");

  let opp = await wonDeal(owner);
  opp = (await onb(owner, Object.assign({ oppId: opp.id, version: opp.version, action: "save" }, READY))).data.opp;
  r = await onb(owner, { oppId: opp.id, version: opp.version, action: "create", clientId: "existente" });
  assert.equal(r.status, 409); assert.equal(r.data.error, "client_id_exists");
  r = await onb(owner, { oppId: opp.id, version: opp.version, action: "create", clientId: "nuevo", username: "existente", password: "una-clave-larga" });
  assert.equal(r.data.error, "user_exists");
  assert.equal(await store.getProject("nuevo"), null);
  r = await call(crmApi, { method: "GET", query: { r: "onboarding" }, cookie: owner });
  assert.deepEqual(r.data.projects.map((p) => p.clientId), ["existente"]);
  r = await onb(owner, { oppId: opp.id, version: opp.version, action: "link", clientId: "existente" });
  assert.equal(r.status, 200);
  const p = await store.getProject("existente");
  assert.equal(p.crm.opportunityId, opp.id); assert.equal(p.businessName, "Existente", "project data kept");
  assert.deepEqual((await store.listClientIds()).sort(), ["existente"], "no new project");

  // Another won deal can't take the same project.
  await call(crmApi, { method: "POST", query: { r: "opp" }, body: { contactId: opp.contactId, title: "Fase 2" }, cookie: owner });
  let other = (await pipeline.listOppsForContact(opp.contactId)).find(pipeline.isOpen);
  other = (await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: { id: other.id, version: other.version, stage: "ganado" }, cookie: owner })).data.opp;
  other = (await onb(owner, Object.assign({ oppId: other.id, version: other.version, action: "save" }, READY))).data.opp;
  r = await onb(owner, { oppId: other.id, version: other.version, action: "link", clientId: "existente" });
  assert.equal(r.status, 409); assert.equal(r.data.error, "project_linked_to_other_deal");
});

test("sales reps can't record payments or onboard; clients can't reach the CRM", async () => {
  const owner = await staff("randy", "owner");
  const rep = await staff("vendedor", "sales");
  const opp = await wonDeal(owner);
  await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: { id: opp.id, version: opp.version, owner: "vendedor" }, cookie: owner });
  let r = await onb(rep, Object.assign({ oppId: opp.id, version: opp.version + 1, action: "save" }, READY));
  assert.equal(r.status, 403);
  r = await call(crmApi, { method: "PATCH", query: { r: "payment" }, body: { id: opp.id, version: opp.version + 1, status: "pagado" }, cookie: rep });
  assert.equal(r.status, 403);
  r = await call(crmApi, { method: "GET", query: { r: "onboarding" }, cookie: rep });
  assert.equal(r.status, 403);
  await store.createSession("client-tok", { clientId: "x", username: "c" }, 3600);
  r = await call(crmApi, { method: "GET", query: { r: "onboarding" }, cookie: "mg_client_session=client-tok" });
  assert.equal(r.status, 401);
});

/* --------------------- Settings: own profile (/api/admin/me) --------------------- */
test("staff edit only their own profile; integrations are booleans and hidden from sales", async () => {
  const owner = await staff("randy", "owner");
  const rep = await staff("vendedor", "sales");
  let r = await call(meApi, { method: "PATCH", body: { displayName: "Randy <b>M</b>", email: "randy@ejemplo.test", avatar: "data:image/jpeg;base64,AAAA" }, cookie: owner });
  assert.equal(r.status, 200);
  assert.equal(r.data.profile.displayName, "Randy bM/b");
  r = await call(meApi, { method: "GET", cookie: owner });
  assert.equal(r.data.profile.email, "randy@ejemplo.test");
  assert.deepEqual(Object.keys(r.data.integrations).sort(), ["calendlyApi", "calendlyWebhook", "leadEmail"]);
  assert.ok(Object.values(r.data.integrations).every((v) => typeof v === "boolean"));
  assert.equal((await store.getUser("randy")).role, "owner", "role untouched");
  for (const bad of [{ email: "no-es-email" }, { avatar: "javascript:alert(1)" }, { avatar: "data:image/svg+xml;base64,AAAA" }, { avatar: "data:image/png;base64," + "A".repeat(100000) }]) {
    r = await call(meApi, { method: "PATCH", body: bad, cookie: owner });
    assert.equal(r.status, 400, JSON.stringify(bad).slice(0, 60));
  }
  r = await call(meApi, { method: "PATCH", body: { role: "owner", username: "randy", displayName: "Vendedor" }, cookie: rep });
  assert.equal(r.status, 200);
  assert.equal((await store.getUser("vendedor")).role, "sales", "role can't be changed here");
  assert.equal((await store.getUser("randy")).displayName, "Randy bM/b", "other accounts untouched");
  r = await call(meApi, { method: "GET", cookie: rep });
  assert.equal(r.data.integrations, undefined);
  r = await call(meApi, { method: "PATCH", body: { avatar: null }, cookie: owner });
  assert.equal(r.data.profile.avatar, null);
});

/* ------------------------ Refinement: overview, meetings ------------------------ */
test("executive overview: real values per currency, won in period, deals without value counted", async () => {
  const owner = await staff("randy", "owner");
  const a = await contactFor();
  const b = await contactFor({ email: "luis@ejemplo.test", phone: "8095550000", company: "Estudio" });
  let [oa] = await pipeline.listOppsForContact(a);
  let [ob] = await pipeline.listOppsForContact(b);
  await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: { id: oa.id, version: oa.version, value: 1200, stage: "propuesta_enviada", nextAction: "Llamar el lunes" }, cookie: owner });
  await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: { id: ob.id, version: ob.version, value: 800, currency: "DOP", stage: "ganado" }, cookie: owner });
  const r = await call(crmApi, { query: { r: "overview", period: "month" }, cookie: owner });
  const e = r.data.executive;
  assert.deepEqual(e.openValue, { USD: 1200 });
  assert.equal(e.openCount, 1);
  assert.deepEqual(e.wonValue, { DOP: 800 });
  assert.equal(e.proposalsAwaiting, 1);
  assert.equal(r.data.period, "month");
  oa = await pipeline.getOpp(oa.id);
  assert.equal(oa.nextAction, "Llamar el lunes");
  // An old win is outside "this month".
  const old = await pipeline.getOpp(ob.id);
  old.closedAt = "2020-01-01T00:00:00Z";
  await store.cmd(["set", "crm:opp:" + old.id, JSON.stringify(old)]);
  const r2 = await call(crmApi, { query: { r: "overview", period: "month" }, cookie: owner });
  assert.deepEqual(r2.data.executive.wonValue, {});
  const r3 = await call(crmApi, { query: { r: "overview", period: "all" }, cookie: owner });
  assert.deepEqual(r3.data.executive.wonValue, { DOP: 800 });
});

test("new contact by hand: duplicate email refused, phone flagged, opportunity created", async () => {
  const owner = await staff("randy", "owner");
  const rep = await staff("vendedor", "sales");
  const existing = await contactFor();
  let r = await call(crmApi, { method: "POST", query: { r: "contact" }, body: { name: "Otra", email: "ana@example.com" }, cookie: owner });
  assert.equal(r.status, 409); assert.equal(r.data.contactId, existing);
  r = await call(crmApi, { method: "POST", query: { r: "contact" }, body: { name: "Otra", email: "ana@example.com" }, cookie: rep });
  assert.equal(r.status, 409); assert.equal(r.data.contactId, undefined, "sales doesn't learn whose contact it is");
  r = await call(crmApi, { method: "POST", query: { r: "contact" }, body: {}, cookie: owner });
  assert.equal(r.status, 400);
  r = await call(crmApi, { method: "POST", query: { r: "contact" }, body: { name: "Pedro", company: "Taller", phone: "809-555-1234" }, cookie: rep });
  assert.equal(r.status, 200);
  const c = await crm.getContact(r.data.contact.id);
  assert.equal(c.owner, "vendedor");
  assert.deepEqual(c.possibleDuplicateOf, [existing]);
  r = await call(crmApi, { method: "POST", query: { r: "opp" }, body: { contactId: c.id, title: "Web", value: 500, nextAction: "Enviar propuesta", source: "application" }, cookie: rep });
  assert.equal(r.status, 200);
  assert.equal(r.data.opp.owner, "vendedor"); assert.equal(r.data.opp.source, "manual"); assert.equal(r.data.opp.nextAction, "Enviar propuesta");
});

test("manual meetings: linked to the pipeline, no duplicates, reschedule/cancel, shown with Calendly, sales denied", async () => {
  const owner = await staff("randy", "owner");
  await staff("mgr", "manager");
  const rep = await staff("vendedor", "sales");
  const id = await contactFor();
  let [opp] = await pipeline.listOppsForContact(id);
  assert.equal(opp.stage, "nuevo_lead");
  const start = "2026-12-21T14:00:00.000Z";
  let r = await call(crmApi, { method: "POST", query: { r: "appointment" }, body: { contactId: id, start, durationMinutes: 45, owner: "mgr", meetUrl: "https://meet.google.com/abc-defg-hij" }, cookie: owner });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  let a = r.data.appointment;
  assert.equal(a.oppId, opp.id); assert.equal(a.owner, "mgr");
  assert.equal((await pipeline.getOpp(opp.id)).stage, "llamada_agendada", "deal moves to Llamada agendada");
  r = await call(crmApi, { method: "POST", query: { r: "appointment" }, body: { contactId: id, start }, cookie: owner });
  assert.equal(r.status, 409); assert.equal(r.data.error, "duplicate_meeting");
  for (const bad of [{ start: "mañana" }, { start, durationMinutes: 2 }, { start: "2026-12-22T10:00:00Z", meetUrl: "javascript:alert(1)" }, { start: "2026-12-22T11:00:00Z", owner: "ghost" }]) {
    r = await call(crmApi, { method: "POST", query: { r: "appointment" }, body: Object.assign({ contactId: id }, bad), cookie: owner });
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  r = await call(crmApi, { method: "PATCH", query: { r: "appointment" }, body: { id: a.id, version: a.version, action: "reschedule", start: "2026-12-22T15:00:00Z" }, cookie: owner });
  assert.equal(r.status, 200); a = r.data.appointment;
  assert.equal(a.startTime, "2026-12-22T15:00:00.000Z");
  // The old slot is free again.
  r = await call(crmApi, { method: "POST", query: { r: "appointment" }, body: { contactId: id, start }, cookie: owner });
  assert.equal(r.status, 200);
  r = await call(crmApi, { method: "PATCH", query: { r: "appointment" }, body: { id: a.id, version: 1, action: "cancel" }, cookie: owner });
  assert.equal(r.status, 409, "stale version");
  r = await call(crmApi, { method: "PATCH", query: { r: "appointment" }, body: { id: a.id, version: a.version, action: "cancel", reason: "Cliente pidió otra fecha" }, cookie: owner });
  assert.equal(r.data.appointment.status, "cancelada");
  // Calendar shows manual meetings even without Calendly, with owner + source.
  const cal = await call(calendarApi, { query: { start: "2026-12-20T00:00:00Z", end: "2026-12-27T00:00:00Z" }, cookie: owner });
  assert.equal(cal.data.events.length, 2);
  assert.ok(cal.data.events.every((e) => e.source === "manual"));
  assert.deepEqual(cal.data.events.map((e) => e.status).sort(), ["active", "canceled"]);
  // Sales can't create meetings or read the calendar.
  r = await call(crmApi, { method: "POST", query: { r: "appointment" }, body: { contactId: id, start: "2026-12-23T10:00:00Z" }, cookie: rep });
  assert.equal(r.status, 403);
  assert.equal((await call(calendarApi, { query: { start: "2026-12-20T00:00:00Z", end: "2026-12-27T00:00:00Z" }, cookie: rep })).status, 403);
  const act = (await crm.listActivity(id)).map((x) => x.type);
  for (const t of ["meeting_created", "meeting_rescheduled", "meeting_canceled"]) assert.ok(act.includes(t), t);
  // Profile lists them.
  const prof = await call(crmApi, { query: { r: "contact", id }, cookie: owner });
  assert.equal(prof.data.appointments.length, 2);
});

test("a meeting for a contact without an open deal opens one; a confirmed booking links an unlinked lead", async () => {
  const owner = await staff("randy", "owner");
  const id = await contactFor();
  let [opp] = await pipeline.listOppsForContact(id);
  await call(crmApi, { method: "PATCH", query: { r: "opp" }, body: { id: opp.id, version: opp.version, stage: "perdido" }, cookie: owner });
  const r = await call(crmApi, { method: "POST", query: { r: "appointment" }, body: { contactId: id, start: "2026-12-28T15:00:00Z" }, cookie: owner });
  const opps = await pipeline.listOppsForContact(id);
  assert.equal(opps.length, 2);
  const fresh = opps.find(pipeline.isOpen);
  assert.equal(fresh.stage, "llamada_agendada"); assert.equal(r.data.appointment.oppId, fresh.id);
  // Old lead never linked: a confirmed booking links it and opens its deal at Llamada agendada.
  await store.saveLead("legacy-9", { receivedAt: "2026-11-01T10:00:00Z", name: "Pedro", email: "pedro@ejemplo.test", company: "Taller", salesStatus: "nuevo" }, 400);
  const cid = await crm.onBookingConfirmed("legacy-9", await store.getLead("legacy-9"), "webhook");
  assert.ok(cid);
  const [o] = await pipeline.listOppsForContact(cid);
  assert.equal(o.stage, "llamada_agendada");
  assert.ok((await crm.listActivity(cid)).some((a) => a.type === "booking_confirmed"));
  // Idempotent: a second confirmation doesn't create anything new.
  await crm.onBookingConfirmed("legacy-9", await store.getLead("legacy-9"), "browser");
  assert.equal((await pipeline.listOppsForContact(cid)).length, 1);
});
