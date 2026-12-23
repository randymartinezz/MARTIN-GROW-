"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { install, call } = require("./redis-mock");

const mock = install();
const store = require("../api/_lib/store");
const tasks = require("../api/_lib/agent-tasks");
const outreach = require("../api/_lib/outreach");
const agentsApi = require("../api/admin/agents");
const integrationsApi = require("../api/admin/integrations");
const outreachApi = require("../api/admin/outreach");
const financeApi = require("../api/admin/finance");
const crmApi = require("../api/admin/crm");
const mcpApi = require("../api/mcp");

const CSV = "business_name,category,location,website,phone,email,sources,opportunities,findings,score,message\n" +
  "Café Playa,Restaurante,Bávaro,https://cafeplaya.example,8095550101,hola@cafeplaya.example,https://cafeplaya.example/contacto,Web lenta,Buena,82,Hola";

async function staff(username, role) {
  await store.saveUser(username, { username, role, passwordHash: "x", disabled: false });
  await store.createSession("tok-" + username, { username, role }, 3600);
  return "mg_admin_session=tok-" + username;
}
// A request with the key instead of a session.
function withKey(key, { api = agentsApi, method = "GET", query = {}, body } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      setHeader() {},
      status(c) { this.statusCode = c; return this; },
      json(data) { resolve({ status: this.statusCode, data }); },
      send(data) { resolve({ status: this.statusCode, data }); },
    };
    api({ method, query, body, headers: { host: "www.mvrtin.com", authorization: "Bearer " + key }, socket: {} }, res);
  });
}
const access = (cookie, action) => call(integrationsApi, { method: "POST", cookie, query: { r: "agents" }, body: { action } });
const save = (key, body) => withKey(key, { method: "POST", body });
let owner, id, task;

test.beforeEach(async () => {
  mock.reset();
  owner = await staff("randy", "owner");
  const post = (r, body, method = "POST") => call(outreachApi, { method, cookie: owner, query: { r }, body });
  id = (await post("import", { text: CSV })).data.report[0].id;
  await post("review", { id, version: 1, decision: "approve", basis: "public_business_contact" });
  await post("assign", { id, version: 2, owner: "randy" });
  await post("stage", { id, version: 3, stage: "interested", note: "Quiere reservas" }, "PATCH");
  task = "business-" + id;
  assert.equal((await tasks.queue({ username: "randy", role: "owner" })).length, 1);
});

test("only an owner creates or revokes the key; it is shown once and stored as a hash", async () => {
  for (const role of ["manager", "sales"]) assert.equal((await access(await staff("u-" + role, role), "create")).status, 403);
  assert.equal((await access(undefined, "create")).status, 401);
  const { key } = (await access(owner, "create")).data;
  assert.match(key, /^mga_[\w-]{43}$/);
  assert.ok(!(await store.cmd(["get", "agents:access"])).includes(key));
  const center = await call(integrationsApi, { cookie: owner, query: { r: "center" } });
  assert.equal(center.data.claude.active, true);
  assert.ok(!JSON.stringify(center.data).includes(key));
  assert.ok(!JSON.stringify(center.data).includes(JSON.parse(await store.cmd(["get", "agents:access"])).hash));
});

test("the key reads the pending diagnoses with the prompt and the lead's data, without phone or email", async () => {
  const { key } = (await access(owner, "create")).data;
  const { status, data } = await withKey(key);
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(data).sort(), ["prompt", "tasks", "total"]);
  assert.match(data.prompt, /^MVRTIN GROW® — BUSINESS SMARTH AGENT™/);
  assert.deepEqual(data.tasks.map((t) => [t.task, t.version, t.title]), [[task, 1, "Café Playa"]]);
  for (const text of ["mensaje de seguimiento", "No modifiques el CRM", "https://cafeplaya.example", "Quiere reservas"]) assert.ok(data.tasks[0].brief.includes(text), text);
  assert.doesNotMatch(data.tasks[0].brief, /555|hola@/);
});

test("it saves a diagnosis once, to be reviewed, and never replaces or reviews one", async () => {
  const { key } = (await access(owner, "create")).data;
  assert.equal((await save(key, { task, text: "", version: 1 })).data.error, "empty_result");
  assert.equal((await save(key, { task, text: "x", version: 9 })).status, 409);
  assert.deepEqual((await save(key, { task, text: "Diagnóstico", version: 1 })).data, { saved: true, task, status: "review" });
  const saved = (await call(agentsApi, { cookie: owner, query: { task } })).data.task;
  assert.deepEqual([saved.result.text, saved.result.by, saved.reviewed], ["Diagnóstico", "Claude", null]);
  assert.deepEqual((await withKey(key)).data.tasks, []);
  const again = await save(key, { task, text: "Otro", version: 2 });
  assert.deepEqual([again.status, again.data.error], [409, "already_done"]);
  await save(key, { task, action: "review", version: 2 });
  assert.equal((await call(agentsApi, { cookie: owner, query: { task } })).data.task.status, "review");
  assert.equal((await save(key, { agent: "business", action: "publish", text: "x", rev: 0 })).status, 404);
});

test("it only handles diagnoses: content and video tasks are out of reach", async () => {
  const { key } = (await access(owner, "create")).data;
  const p = await outreach.getProspect(id);
  await tasks.onDeal({ id: p.pipeline.oppId, contactId: p.contactId, title: "Café Playa", stage: "ganado" }, "randy");
  assert.deepEqual((await withKey(key)).data.tasks.map((t) => t.task), [task]);
  assert.equal((await save(key, { task: "content-" + p.pipeline.oppId, text: "x", version: 1 })).status, 404);
});

test("the rest of the CRM does not accept it", async () => {
  const { key } = (await access(owner, "create")).data;
  for (const [api, r] of [[financeApi, "summary"], [crmApi, "contacts"], [outreachApi, "list"], [integrationsApi, "center"]]) {
    assert.equal((await withKey(key, { api, query: { r } })).status, 401, r);
  }
  assert.equal((await withKey(key, { api: mcpApi, method: "POST", body: { jsonrpc: "2.0", id: 1, method: "tools/list" } })).status, 401);
});

test("a wrong, replaced or revoked key, or one from a disabled owner, gets nothing", async () => {
  const { key } = (await access(owner, "create")).data;
  assert.equal((await withKey("mga_" + "x".repeat(43))).status, 401);
  assert.equal((await withKey("otra")).status, 401);
  const second = (await access(owner, "create")).data.key;
  assert.equal((await withKey(key)).status, 401);
  assert.equal((await withKey(second)).status, 200);
  const user = await store.getUser("randy");
  await store.saveUser("randy", Object.assign({}, user, { disabled: true }));
  assert.equal((await withKey(second)).status, 401);
  await store.saveUser("randy", user);
  assert.equal((await access(owner, "revoke")).status, 200);
  assert.equal((await withKey(second)).status, 401);
  assert.equal((await save(second, { task, text: "x", version: 1 })).status, 401);
});
