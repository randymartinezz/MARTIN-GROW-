"use strict";
/* Sales readiness audit: gaps found walking Astra -> CRM -> Pipeline. */
const test = require("node:test");
const assert = require("node:assert/strict");
const { install, call } = require("./redis-mock");

const mock = install();
const realFetch = global.fetch;
let onCommand = null;
global.fetch = async (url, opts) => {
  if (onCommand) await onCommand(JSON.parse(opts.body));
  return realFetch(url, opts);
};

const store = require("../api/_lib/store");
const crm = require("../api/_lib/crm");
const pipeline = require("../api/_lib/crm-pipeline");
const tasks = require("../api/_lib/crm-tasks");
const outreach = require("../api/_lib/outreach");
const api = require("../api/admin/outreach");
const crmApi = require("../api/admin/crm");

async function staff(username, role) {
  await store.saveUser(username, { username, role, passwordHash: "x", disabled: false });
  await store.createSession("tok-" + username, { username, role }, 3600);
  return "mg_admin_session=tok-" + username;
}

const HEAD = "business_name,category,location,website,phone,email,sources,score,message";
const ROW = "Café Playa,Restaurante,Bávaro,https://www.cafeplaya.example,(809) 555-0101,hola@cafeplaya.example,https://cafeplaya.example/contacto,82,Hola";

let owner, ana, luis;
test.beforeEach(async () => {
  onCommand = null;
  mock.reset();
  owner = await staff("randy", "owner");
  ana = await staff("ana", "sales");
  luis = await staff("luis", "sales");
});

const importCsv = (rows) => call(api, { method: "POST", query: { r: "import" }, body: { text: [HEAD].concat(rows).join("\n") }, cookie: owner });

async function approved() {
  const id = (await importCsv([ROW])).data.report[0].id;
  const r = await call(api, { method: "POST", query: { r: "review" }, body: { id, version: 1, decision: "approve", basis: "public_business_contact" }, cookie: owner });
  assert.equal(r.status, 200);
  return r.data.prospect;
}
const assign = (p, to) => call(api, { method: "POST", query: { r: "assign" }, body: { id: p.id, version: p.version, owner: to }, cookie: owner });
const setStage = (p, stage, cookie) => call(api, { method: "PATCH", query: { r: "stage" }, body: { id: p.id, version: p.version, stage }, cookie });
const confirm = (p, cookie) => call(api, { method: "POST", query: { r: "contacted" }, body: { id: p.id, version: p.version }, cookie });
const assigned = async (to) => (await assign(await approved(), to || "ana")).data.prospect;

test("confirming the first contact completes its task", async () => {
  const p = await assigned();
  assert.equal((await tasks.listOpenTasks()).length, 1);
  assert.equal((await confirm(p, ana)).status, 200);
  assert.equal((await tasks.listOpenTasks()).length, 0);
  const done = await tasks.listDoneTasks(10);
  assert.equal(done.length, 1);
  assert.equal(done[0].completedBy, "ana");
});

test("reassigning before contact moves the first-contact task to the new salesperson", async () => {
  const p = await assigned();
  const r = await assign(p, "luis");
  assert.equal(r.status, 200);
  const open = await tasks.listOpenTasks();
  assert.equal(open.length, 1);
  assert.equal(open[0].owner, "luis");
});

test("reassigning after contact moves the linked open opportunity; the new salesperson sees it", async () => {
  const c = (await confirm(await assigned(), ana)).data;
  const r = await assign(c.prospect, "luis");
  assert.equal(r.status, 200);
  assert.equal((await pipeline.getOpp(c.pipeline.oppId)).owner, "luis");
  const seen = await call(crmApi, { query: { r: "pipeline" }, cookie: luis });
  assert.equal(seen.data.opportunities.length, 1);
  const old = await call(crmApi, { query: { r: "pipeline" }, cookie: ana });
  assert.equal(old.data.opportunities.length, 0);
});

test("reassigning leaves an opportunity someone else already owns", async () => {
  const c = (await confirm(await assigned(), ana)).data;
  const o = await pipeline.getOpp(c.pipeline.oppId);
  await pipeline.updateOpp(o.id, { owner: "randy" }, o.version, "randy", ["randy"]);
  await assign(c.prospect, "luis");
  assert.equal((await pipeline.getOpp(o.id)).owner, "randy");
});

for (const stage of ["replied", "interested", "follow_up"]) {
  test("choosing " + stage + " without confirming first still creates the opportunity", async () => {
    const p = await assigned();
    const r = await setStage(p, stage, ana);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.prospect.stage, stage);
    assert.ok(r.data.prospect.contactedAt);
    const opps = await pipeline.listOppsForContact(p.contactId);
    assert.equal(opps.length, 1);
    assert.equal(opps[0].stage, "contacto_iniciado");
  });
}

test("not interested without a contact creates no opportunity", async () => {
  const p = await assigned();
  const r = await setStage(p, "not_interested", ana);
  assert.equal(r.status, 200);
  assert.equal((await pipeline.listOppsForContact(p.contactId)).length, 0);
});

test("a prospect contacted before the pipeline link existed is linked on its next stage", async () => {
  const p = await assigned();
  const stored = await outreach.getProspect(p.id);
  Object.assign(stored, { stage: "contacted", contactedAt: "2026-12-22T15:00:00.000Z", contactedBy: "ana", contactedVia: "manual" });
  await store.cmd(["set", "ob:prospect:" + p.id, JSON.stringify(stored)]);
  const r = await setStage(stored, "interested", ana);
  assert.equal(r.status, 200);
  assert.ok(r.data.prospect.pipeline && r.data.prospect.pipeline.oppId);
  assert.equal(r.data.prospect.contactedAt, "2026-12-22T15:00:00.000Z");
  assert.equal((await pipeline.getOpp(r.data.prospect.pipeline.oppId)).lastContactAt, "2026-12-22");
});

test("two simultaneous assignments create one contact and one task", async () => {
  // No email: nothing else would stop a second contact.
  const id = (await importCsv([ROW.replace("hola@cafeplaya.example", "")])).data.report[0].id;
  const p = (await call(api, { method: "POST", query: { r: "review" }, body: { id, version: 1, decision: "approve", basis: "public_business_contact" }, cookie: owner })).data.prospect;
  const rs = await Promise.all([assign(p, "ana"), assign(p, "ana"), assign(p, "luis")]);
  assert.equal(rs.filter((r) => r.status === 200).length, 1);
  assert.equal(await crm.countContacts(), 1);
  assert.equal((await tasks.listOpenTasks()).length, 1);
});

test("a business already in the CRM is a duplicate by email, and by name when the CRM has its website", async () => {
  await crm.createManualContact({ name: "Laura", company: "Hotel Sol", website: "https://hotelsol.example", email: "laura@hotelsol.example", phone: "8095550999" }, "randy");
  const r = await importCsv([
    "Otro Nombre,Hotel,Bávaro,,(809) 555-0202,laura@hotelsol.example,https://x.example,70,Hola",
    "Hotel Sol,Hotel,Bávaro,,(809) 555-0303,,https://x.example,70,Hola",
  ]);
  assert.deepEqual(r.data.report.map((l) => l.status), ["duplicate", "duplicate"]);
});

test("an unowned CRM contact found by email gets the salesperson", async () => {
  const p = await approved();
  const c = (await crm.createManualContact({ name: "Eva", email: "hola@cafeplaya.example" }, "randy")).contact;
  await assign(p, "ana");
  assert.equal((await crm.getContact(c.id)).owner, "ana");
});

test("an import cut off midway keeps its batch, so it can be seen and undone", async () => {
  let saved = 0;
  onCommand = async (c) => {
    if (c[0] === "set" && String(c[1]).startsWith("ob:prospect:") && ++saved === 2) throw new Error("function timed out");
  };
  await importCsv([ROW, ROW.replace("Café Playa", "Bar Luna").replace(/cafeplaya/g, "barluna").replace("0101", "0102")]);
  onCommand = null;
  const g = await call(api, { query: { r: "batches" }, cookie: owner });
  assert.equal(g.data.batches.length, 1);
  assert.equal(g.data.batches[0].counts.visible, 1);
  const u = await call(api, { method: "POST", query: { r: "batch-undo" }, body: { id: g.data.batches[0].id, confirm: true }, cookie: owner });
  assert.equal(u.data.removed, 1);
});
