"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { install, call } = require("./redis-mock");

const mock = install();
// Failure injection on top of the in-memory store: fail(pred) makes the
// next command matching pred throw, once.
const realFetch = global.fetch;
let failNext = null;
global.fetch = async (url, opts) => {
  const parts = JSON.parse(opts.body);
  if (failNext && failNext(parts)) {
    failNext = null;
    throw new Error("simulated store failure");
  }
  return realFetch(url, opts);
};
function fail(pred) {
  failNext = pred;
}

const store = require("../api/_lib/store");
const crm = require("../api/_lib/crm");
const pipeline = require("../api/_lib/crm-pipeline");
const outreach = require("../api/_lib/outreach");
const api = require("../api/admin/outreach");

async function staff(username, role) {
  await store.saveUser(username, { username, role, passwordHash: "x", disabled: false });
  await store.createSession("tok-" + username, { username, role }, 3600);
  return "mg_admin_session=tok-" + username;
}

const CSV = [
  "business_name,category,location,website,phone,sources,score,message",
  "Café Playa Bávaro,Restaurante,Bávaro,https://www.cafeplaya.example,(809) 555-0101,https://cafeplaya.example/contacto,82,Hola",
].join("\n");

async function oppsOf(contactId) {
  return pipeline.listOppsForContact(contactId);
}

// Imports, approves and assigns one prospect to "ana". Returns cookies and ids.
async function assigned() {
  const owner = await staff("randy", "owner");
  const sales = await staff("ana", "sales");
  const imp = await call(api, { method: "POST", query: { r: "import" }, body: { text: CSV }, cookie: owner });
  const id = imp.data.report[0].id;
  let p = await outreach.getProspect(id);
  const ok = await call(api, { method: "POST", query: { r: "review" }, body: { id, version: p.version, decision: "approve", basis: "public_business_contact" }, cookie: owner });
  const as = await call(api, { method: "POST", query: { r: "assign" }, body: { id, version: ok.data.prospect.version, owner: "ana" }, cookie: owner });
  assert.equal(as.status, 200);
  return { owner, sales, id, prospect: as.data.prospect, contactId: as.data.prospect.contactId };
}

function contacted(cookie, id, version, note) {
  return call(api, { method: "POST", query: { r: "contacted" }, body: { id, version, note }, cookie });
}

test.beforeEach(() => {
  mock.reset();
  failNext = null;
});

test("import, approve, assign and opening WhatsApp create no opportunity; confirmation creates one", async () => {
  const { sales, id, contactId } = await assigned();
  assert.equal(await store.cmd(["zcard", "crm:opps"]), 0);
  const chat = await call(api, { method: "POST", query: { r: "chat" }, body: { id }, cookie: sales });
  assert.equal(chat.status, 200);
  assert.equal(await store.cmd(["zcard", "crm:opps"]), 0);

  const done = await contacted(sales, id, chat.data.prospect.version, "Enviado");
  assert.equal(done.status, 200, JSON.stringify(done.data));
  assert.equal(done.data.prospect.stage, "contacted");
  assert.equal(done.data.pipeline.action, "created");
  const opps = await oppsOf(contactId);
  assert.equal(opps.length, 1);
  const o = opps[0];
  const contact = await crm.getContact(contactId);
  assert.equal(o.id, done.data.pipeline.oppId);
  assert.equal(o.stage, "contacto_iniciado");
  assert.equal(o.title, "Café Playa Bávaro");
  assert.equal(o.contactId, contactId);
  assert.equal(o.companyId, contact.companyId || null);
  assert.equal(o.owner, "ana");
  assert.equal(o.source, "astra");
  assert.equal(o.lastContactAt, pipeline.todayIso());
  assert.equal(o.contactChannel, "whatsapp_manual");
  assert.equal(o.astraProspectId, id);
  assert.equal(await store.cmd(["get", "crm:openopp:" + contactId]), o.id);

  const history = await outreach.listHistory(id);
  const link = history.find((h) => h.action === "pipeline_linked");
  assert.equal(link.data.oppId, o.id);
  assert.equal(link.data.action, "created");
  const acts = await crm.listActivity(contactId, 50);
  assert.equal(acts.filter((a) => a.type === "pipeline_contact").length, 1);
});

test("an open deal in Nuevo lead moves to Contacto iniciado; its deal data is kept", async () => {
  const { sales, id, contactId, prospect } = await assigned();
  const pre = await pipeline.createOpp(contactId, { stage: "nuevo_lead", title: "Mi trato", value: 5000, currency: "DOP", nextFollowUpAt: "2027-01-15", nextAction: "Enviar propuesta", owner: "randy" }, "randy");
  const done = await contacted(sales, id, prospect.version);
  assert.equal(done.status, 200);
  assert.equal(done.data.pipeline.action, "advanced");
  assert.equal(done.data.pipeline.oppId, pre.opp.id);
  const opps = await oppsOf(contactId);
  assert.equal(opps.length, 1);
  const o = opps[0];
  assert.equal(o.stage, "contacto_iniciado");
  assert.equal(o.title, "Mi trato");
  assert.equal(o.value, 5000);
  assert.equal(o.currency, "DOP");
  assert.equal(o.nextFollowUpAt, "2027-01-15");
  assert.equal(o.nextAction, "Enviar propuesta");
  assert.equal(o.owner, "randy");
  assert.equal(o.lastContactAt, pipeline.todayIso());
});

test("an open deal in a later stage keeps its stage; a later last-contact date is not moved back", async () => {
  const { sales, id, contactId, prospect } = await assigned();
  const pre = await pipeline.createOpp(contactId, { stage: "propuesta_enviada", value: 1200 }, "randy");
  const up = await pipeline.updateOpp(pre.opp.id, { lastContactAt: "2099-01-01" }, pre.opp.version, "randy", []);
  const done = await contacted(sales, id, prospect.version);
  assert.equal(done.status, 200);
  assert.equal(done.data.pipeline.action, "preserved");
  const o = await pipeline.getOpp(pre.opp.id);
  assert.equal(o.stage, "propuesta_enviada");
  assert.equal(o.value, 1200);
  assert.equal(o.lastContactAt, "2099-01-01");
  assert.equal(o.version, up.opp.version);
  assert.equal((await oppsOf(contactId)).length, 1);
});

test("a won or lost earlier deal does not block a new open one", async () => {
  const { sales, id, contactId, prospect } = await assigned();
  await pipeline.createOpp(contactId, { stage: "perdido" }, "randy");
  const done = await contacted(sales, id, prospect.version);
  assert.equal(done.data.pipeline.action, "created");
  const opps = await oppsOf(contactId);
  assert.equal(opps.length, 2);
  assert.equal(opps.filter(pipeline.isOpen).length, 1);
});

test("repeated confirmation returns the same result and creates nothing", async () => {
  const { sales, owner, id, contactId, prospect } = await assigned();
  const a = await contacted(sales, id, prospect.version);
  const b = await contacted(sales, id, prospect.version); // stale version, double click
  const c = await contacted(owner, id, a.data.prospect.version);
  for (const r of [b, c]) {
    assert.equal(r.status, 200);
    assert.equal(r.data.pipeline.repeated, true);
    assert.equal(r.data.pipeline.oppId, a.data.pipeline.oppId);
  }
  assert.equal((await oppsOf(contactId)).length, 1);
  const acts = await crm.listActivity(contactId, 50);
  assert.equal(acts.filter((x) => x.type === "pipeline_contact").length, 1);
  assert.equal((await outreach.listHistory(id)).filter((h) => h.action === "pipeline_linked").length, 1);
});

test("concurrent confirmations create exactly one opportunity", async () => {
  const { sales, owner, id, contactId, prospect } = await assigned();
  const results = await Promise.all([
    contacted(sales, id, prospect.version),
    contacted(sales, id, prospect.version),
    contacted(owner, id, prospect.version),
    contacted(sales, id, prospect.version),
  ]);
  const ok = results.filter((r) => r.status === 200);
  assert.ok(ok.length >= 1);
  results.forEach((r) => assert.ok(r.status === 200 || (r.status === 409 && ["contact_in_progress", "version_conflict"].indexOf(r.data.error) !== -1), JSON.stringify(r.data)));
  assert.equal((await oppsOf(contactId)).length, 1);
  const p = await outreach.getProspect(id);
  assert.equal(p.stage, "contacted");
  assert.equal(await store.cmd(["get", "ob:contactlock:" + id]), null);
});

test("unauthorized users and unapproved or blocked prospects are refused, with no opportunity", async () => {
  const { owner, id, prospect, contactId } = await assigned();
  const luis = await staff("luis", "sales");
  assert.equal((await contacted(luis, id, prospect.version)).status, 404);
  assert.equal((await call(api, { method: "POST", query: { r: "contacted" }, body: { id, version: prospect.version } })).status, 401);

  // Pending approval and approved-but-unassigned prospects.
  const imp = await call(api, { method: "POST", query: { r: "import" }, body: { text: "business_name,category,location,phone,sources,score\nHotel Coral,Hotel,Punta Cana,8295550202,https://coral.example,70" }, cookie: owner });
  const pid = imp.data.report[0].id;
  let p = await outreach.getProspect(pid);
  const pend = await contacted(owner, pid, p.version);
  assert.equal(pend.status, 400);
  assert.equal(pend.data.error, "invalid_stage");
  const ok = await call(api, { method: "POST", query: { r: "review" }, body: { id: pid, version: p.version, decision: "approve", basis: "opt_in" }, cookie: owner });
  assert.equal((await contacted(owner, pid, ok.data.prospect.version)).data.error, "invalid_stage");

  // Do not contact.
  const dnc = await call(api, { method: "PATCH", query: { r: "authorization" }, body: { id, version: prospect.version, doNotContact: true, reason: "No" }, cookie: owner });
  const blocked = await contacted(owner, id, dnc.data.prospect.version);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.data.error, "contact_blocked");
  assert.equal(await store.cmd(["zcard", "crm:opps"]), 0);
  assert.equal((await oppsOf(contactId)).length, 0);
});

test("pipeline failure leaves Astra unchanged; a retry completes with one opportunity", async () => {
  const { sales, id, contactId, prospect } = await assigned();
  fail((parts) => parts[0] === "set" && String(parts[1]).startsWith("crm:opp:"));
  const bad = await contacted(sales, id, prospect.version);
  assert.equal(bad.status, 500);
  let p = await outreach.getProspect(id);
  assert.equal(p.stage, "assigned");
  assert.equal(p.contactedAt, null);
  assert.equal(await store.cmd(["get", "ob:contactlock:" + id]), null);
  assert.equal(await store.cmd(["get", "crm:contactevent:astra:" + id]), null);

  const good = await contacted(sales, id, prospect.version);
  assert.equal(good.status, 200, JSON.stringify(good.data));
  assert.equal(good.data.pipeline.action, "created");
  const opps = await oppsOf(contactId);
  assert.equal(opps.length, 1);
  assert.equal(await store.cmd(["get", "crm:openopp:" + contactId]), opps[0].id);
});

test("Astra save failure after the pipeline step: retry finishes without a second opportunity", async () => {
  const { sales, id, contactId, prospect } = await assigned();
  fail((parts) => parts[0] === "set" && parts[1] === "ob:prospect:" + id);
  const bad = await contacted(sales, id, prospect.version);
  assert.equal(bad.status, 500);
  let p = await outreach.getProspect(id);
  assert.equal(p.stage, "assigned");
  assert.ok(await store.cmd(["get", "crm:contactevent:astra:" + id]));
  assert.equal((await oppsOf(contactId)).length, 1);

  const good = await contacted(sales, id, prospect.version);
  assert.equal(good.status, 200);
  assert.equal(good.data.prospect.stage, "contacted");
  assert.equal((await oppsOf(contactId)).length, 1);
  const acts = await crm.listActivity(contactId, 50);
  assert.equal(acts.filter((x) => x.type === "pipeline_contact").length, 1);
});

test("choosing Contactado in the stage list is the same confirmation", async () => {
  const { sales, id, contactId, prospect } = await assigned();
  const r = await call(api, { method: "PATCH", query: { r: "stage" }, body: { id, version: prospect.version, stage: "contacted" }, cookie: sales });
  assert.equal(r.status, 200);
  assert.equal(r.data.prospect.stage, "contacted");
  assert.equal(r.data.pipeline.action, "created");
  assert.equal((await oppsOf(contactId)).length, 1);
  // Later manual stages never touch the pipeline again.
  const r2 = await call(api, { method: "PATCH", query: { r: "stage" }, body: { id, version: r.data.prospect.version, stage: "follow_up" }, cookie: sales });
  assert.equal(r2.status, 200);
  assert.equal((await oppsOf(contactId)).length, 1);
});

test("the pipeline form can't set the Astra-only fields", async () => {
  const crmApi = require("../api/admin/crm");
  const owner = await staff("randy", "owner");
  const c = await crm.createManualContact({ name: "Ana Pérez", company: "Pérez SRL", email: "ana@perez.example" }, "randy");
  const r = await call(crmApi, { method: "POST", query: { r: "opp" }, body: { contactId: c.contact.id, title: "X", contactChannel: "whatsapp_api", astraProspectId: "px-1" }, cookie: owner });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.opp.contactChannel, null);
  assert.equal(r.data.opp.astraProspectId, null);
});
