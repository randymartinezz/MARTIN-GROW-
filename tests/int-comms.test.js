"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { install, call } = require("./redis-mock");

const mock = install();
const store = require("../api/_lib/store");
const crmLib = require("../api/_lib/crm");
const pipeline = require("../api/_lib/crm-pipeline");
const comms = require("../api/_lib/int-comms");
const crmApi = require("../api/admin/crm");
const intApi = require("../api/admin/integrations");
const { buildProject } = require("../api/_lib/project-create");
const model = require("../api/_lib/project-model");

async function staff(username, role) {
  await store.saveUser(username, { username, role, passwordHash: "x", disabled: false });
  await store.createSession("tok-" + username, { username, role }, 3600);
  return "mg_admin_session=tok-" + username;
}

test.beforeEach(() => mock.reset());

test("wa.me numbers: Dominican and other 10-digit numbers get +1, international ones stay", () => {
  assert.equal(comms.waNumber("809-555-0101"), "18095550101");
  assert.equal(comms.waNumber("+1 (829) 555 0199"), "18295550199");
  assert.equal(comms.waNumber("+34 612 345 678"), "34612345678");
  assert.equal(comms.waNumber("0034 612 345 678"), "34612345678");
  assert.equal(comms.waNumber("555"), null);
  assert.equal(comms.waNumber(""), null);
});

test("links accept only WhatsApp group and Dropbox https URLs, and stay out of the portal project", async () => {
  const randy = await staff("randy", "owner");
  const vend = await staff("vendedor", "sales");
  const built = buildProject("cafe-demo", { businessName: "Café Demo", startDate: "2026-12-01" }, "randy");
  await store.saveProject("cafe-demo", built.project);
  let r = await call(intApi, { method: "PATCH", query: { r: "links" }, body: { type: "project", id: "cafe-demo", dropboxUrl: "https://evil.example/x" }, cookie: randy });
  assert.equal(r.data.error, "invalid_dropbox_url");
  r = await call(intApi, { method: "PATCH", query: { r: "links" }, body: { type: "project", id: "cafe-demo", whatsappGroupUrl: "http://chat.whatsapp.com/abc" }, cookie: randy });
  assert.equal(r.data.error, "invalid_whatsapp_group_url");
  r = await call(intApi, { method: "PATCH", query: { r: "links" }, body: { type: "project", id: "cafe-demo", dropboxUrl: "https://www.dropbox.com/scl/fo/abc/xyz?rlkey=1", whatsappGroupUrl: "https://chat.whatsapp.com/AbC123" }, cookie: randy });
  assert.equal(r.status, 200);
  assert.equal(r.data.links.dropboxUrl, "https://www.dropbox.com/scl/fo/abc/xyz?rlkey=1");
  assert.equal((await call(intApi, { query: { r: "links", type: "project", id: "cafe-demo" }, cookie: vend })).status, 403);
  const portal = JSON.stringify(model.publicView(await store.getProject("cafe-demo")));
  assert.ok(!portal.includes("dropbox") && !portal.includes("chat.whatsapp"), "the Client Portal view never carries the links");
  const audit = (await call(intApi, { query: { r: "audit" }, cookie: randy })).data.entries;
  assert.deepEqual(audit.map((e) => e.service).sort(), ["dropbox", "whatsapp"]);
});

test("contact view carries the wa.me number; follow-ups are registered by hand; sales can't edit links", async () => {
  const randy = await staff("randy", "owner");
  const vend = await staff("vendedor", "sales");
  const c = (await crmLib.createManualContact({ name: "Ana", company: "Café Demo", email: "ana@ejemplo.test", phone: "809 555 0101", owner: "vendedor" }, "randy")).contact;
  await pipeline.createOpp(c.id, { title: "Café", stage: "nuevo_lead", owner: "vendedor" }, "randy");
  const view = (await call(crmApi, { query: { r: "contact", id: c.id }, cookie: vend })).data;
  assert.equal(view.whatsapp, "18095550101");
  assert.equal(view.links.whatsappGroupUrl, "");
  assert.equal((await call(crmApi, { method: "PATCH", query: { r: "links" }, body: { contactId: c.id, whatsappGroupUrl: "https://chat.whatsapp.com/x1" }, cookie: vend })).status, 404);
  assert.equal((await call(crmApi, { method: "PATCH", query: { r: "links" }, body: { contactId: c.id, whatsappGroupUrl: "https://chat.whatsapp.com/x1" }, cookie: randy })).status, 200);
  const tpl = (await call(intApi, { query: { r: "templates" }, cookie: vend })).data.templates[0];
  const log = await call(crmApi, { method: "POST", query: { r: "whatsapp" }, body: { contactId: c.id, templateId: tpl.id, note: "Le escribí" }, cookie: vend });
  assert.equal(log.status, 200);
  const act = (await call(crmApi, { query: { r: "contact", id: c.id }, cookie: randy })).data.activity;
  assert.equal(act[0].type, "whatsapp_followup");
  assert.equal(act[0].data.template, tpl.name);
});

test("templates: staff read, owner and manager manage, with version checks", async () => {
  const sere = await staff("seretusol", "manager");
  const vend = await staff("vendedor", "sales");
  const g = (await call(intApi, { query: { r: "templates" }, cookie: vend })).data;
  assert.equal(g.templates.length, 4);
  assert.equal((await call(intApi, { method: "POST", query: { r: "templates" }, body: { action: "create", version: 0, name: "X", body: "Y" }, cookie: vend })).status, 403);
  const c = await call(intApi, { method: "POST", query: { r: "templates" }, body: { action: "create", version: 0, name: "Saldo", category: "cobro", body: "Hola {nombre}" }, cookie: sere });
  assert.equal(c.status, 200);
  assert.equal(c.data.templates.length, 5);
  const stale = await call(intApi, { method: "POST", query: { r: "templates" }, body: { action: "archive", version: 0, id: "wt-default-1" }, cookie: sere });
  assert.equal(stale.status, 409);
  const a = await call(intApi, { method: "POST", query: { r: "templates" }, body: { action: "archive", version: 1, id: "wt-default-1" }, cookie: sere });
  assert.equal(a.status, 200);
  assert.equal((await call(intApi, { query: { r: "templates" }, cookie: vend })).data.templates.length, 4, "sales see only active templates");
});
