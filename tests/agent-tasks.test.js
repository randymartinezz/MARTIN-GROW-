"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { install, call } = require("./redis-mock");

const mock = install();
const store = require("../api/_lib/store");
const crm = require("../api/_lib/crm");
const pipeline = require("../api/_lib/crm-pipeline");
const outreach = require("../api/_lib/outreach");
const agentsApi = require("../api/admin/agents");
const outreachApi = require("../api/admin/outreach");
const crmApi = require("../api/admin/crm");

const CSV = [
  "business_name,category,location,website,phone,email,instagram,sources,opportunities,findings,score,message",
  "Café Playa,Restaurante,Bávaro,https://cafeplaya.example,(809) 555-0101,hola@cafeplaya.example,@cafeplaya,https://cafeplaya.example/contacto,Sin reservas online | Web lenta,Buena reputación,82,Hola",
].join("\n");

async function staff(username, role) {
  await store.saveUser(username, { username, role, passwordHash: "x", disabled: false });
  await store.createSession("tok-" + username, { username, role }, 3600);
  return "mg_admin_session=tok-" + username;
}
let owner, luis, ana, id;
const post = (api, cookie, r, body, method = "POST") => call(api, { method, query: { r }, body, cookie });
const prospect = () => outreach.getProspect(id);
const setStage = async (stage, note, cookie = luis) => post(outreachApi, cookie, "stage", { id, version: (await prospect()).version, stage, note }, "PATCH");
const queue = async (cookie = owner) => (await call(agentsApi, { cookie })).data.tasks;
const get = (cookie, query) => call(agentsApi, { cookie, query });
const send = (cookie, body) => call(agentsApi, { method: "POST", cookie, body });
const states = async (cookie) => (await queue(cookie)).map((t) => [t.agent, t.status]).sort();
async function setDeal(stage) {
  const opp = await pipeline.getOpp((await prospect()).pipeline.oppId);
  const res = await post(crmApi, owner, "opp", { id: opp.id, version: opp.version, stage }, "PATCH");
  assert.equal(res.status, 200);
}

test.beforeEach(async () => {
  mock.reset();
  owner = await staff("randy", "owner");
  luis = await staff("luis", "sales");
  ana = await staff("ana", "sales");
  const res = await post(outreachApi, owner, "import", { text: CSV });
  id = res.data.report[0].id;
  await post(outreachApi, owner, "review", { id, version: 1, decision: "approve", basis: "public_business_contact" });
  await post(outreachApi, owner, "assign", { id, version: 2, owner: "luis" });
});

test("no diagnosis until the lead is marked interested, then exactly one", async () => {
  for (const stage of ["contacted", "replied", "follow_up", "not_interested"]) {
    assert.equal((await setStage(stage)).status, 200, stage);
    assert.deepEqual(await queue(), [], stage);
  }
  await setStage("interested", "Quiere más reservas");
  await setStage("interested", "otra vez");
  await setStage("follow_up");
  await setStage("interested");
  const tasks = await queue();
  assert.equal(tasks.length, 1);
  assert.deepEqual([tasks[0].agent, tasks[0].status, tasks[0].title, tasks[0].prospectId], ["business", "pending", "Café Playa", id]);
  assert.equal(tasks[0].trigger.note, "Quiere más reservas");
  assert.equal(tasks[0].trigger.by, "luis");
});

test("straight from assigned to interested also creates it, and repeated requests at once only one", async () => {
  const p = await prospect();
  await outreach.setStage({ username: "luis", role: "sales" }, id, { version: p.version, stage: "interested" });
  const lib = require("../api/_lib/agent-tasks");
  const saved = await prospect();
  await Promise.all([1, 2, 3].map(() => lib.onProspect(saved, "luis", "")));
  assert.equal((await queue()).length, 1);
  assert.equal((await crm.listActivity(saved.contactId, 100)).filter((a) => a.type === "agent_task").length, 1);
});

test("a WhatsApp reply classified as interested creates it; asking for prices does not", async () => {
  await setStage("contacted");
  await outreach.applyClassification(id, { label: "more_info", source: "rules" });
  assert.deepEqual(await queue(), []);
  await outreach.applyClassification(id, { label: "interested", source: "rules" });
  assert.deepEqual(await states(), [["business", "pending"]]);
});

test("a lead that loses interest leaves the desk and comes back if it recovers", async () => {
  await setStage("interested");
  await setStage("not_interested");
  assert.deepEqual(await queue(), []);
  await setStage("interested", "Lo pensó mejor");
  assert.deepEqual(await states(), [["business", "pending"]]);
  await post(outreachApi, luis, "authorization", { id, version: (await prospect()).version, doNotContact: true }, "PATCH");
  assert.deepEqual(await queue(), []);
  await post(outreachApi, owner, "authorization", { id, version: (await prospect()).version, doNotContact: false }, "PATCH");
  await setDeal("perdido");
  assert.deepEqual(await queue(), [], "lost deal");
  await setDeal("negociacion");
  assert.deepEqual(await states(), [["business", "pending"]]);
});

test("content and video start only when the deal is won, once", async () => {
  await setStage("interested");
  for (const stage of ["llamada_agendada", "propuesta_enviada", "negociacion"]) {
    await setDeal(stage);
    assert.deepEqual(await states(), [["business", "pending"]], stage);
  }
  await setDeal("ganado");
  assert.deepEqual(await states(), [["business", "pending"], ["content", "pending"], ["video", "pending"]]);
  await setDeal("negociacion");
  assert.deepEqual(await states(), [["business", "pending"]], "won by mistake");
  await setDeal("ganado");
  assert.equal((await queue()).length, 3);
});

test("old applications imported as won start no work; a deal created as won does", async () => {
  const { contact } = await crm.createManualContact({ name: "Ana Ruiz", company: "Spa Sol" }, "randy");
  await pipeline.ensureOpenOppForApplication(contact.id, { salesStatus: "ganado" }, "system");
  assert.deepEqual(await queue(), []);
  await post(crmApi, owner, "opp", { contactId: contact.id, stage: "ganado" });
  assert.deepEqual(await states(), [["content", "pending"], ["video", "pending"]]);
});

test("the assignment has the business data and the reply, never the phone or email", async () => {
  await setStage("interested", "Quiere reservas en línea");
  const res = await get(luis, { task: "business-" + id });
  assert.equal(res.status, 200);
  for (const text of ["Café Playa", "Restaurante", "https://cafeplaya.example", "- Web lenta", "Buena reputación", "Quiere reservas en línea"]) assert.ok(res.data.brief.includes(text), text);
  assert.doesNotMatch(res.data.brief, /555|hola@|undefined|null/);
});

test("the result is saved on the lead, waits for review and reaches content and video", async () => {
  await setStage("interested");
  const task = "business-" + id;
  const contact = (await prospect()).contactId;
  assert.equal((await send(luis, { task, action: "result", text: " ", version: 1 })).data.error, "empty_result");
  assert.equal((await send(owner, { task, action: "review", version: 1 })).data.error, "nothing_to_review");
  const saved = await send(luis, { task, action: "result", text: "Diagnóstico: falta reserva <b>online</b>", version: 1 });
  assert.equal(saved.data.task.status, "review");
  assert.equal((await send(owner, { task, action: "result", text: "Otro", version: 1 })).status, 409);
  assert.equal("text" in (await queue())[0].result, false);
  for (const query of [{ prospect: id }, { contact }]) {
    assert.equal((await get(owner, query)).data.tasks[0].result.text, "Diagnóstico: falta reserva <b>online</b>");
  }
  assert.equal((await send(luis, { task, action: "review", version: 2 })).status, 403);
  const done = await send(owner, { task, action: "review", version: 2 });
  assert.deepEqual([done.data.task.status, done.data.task.reviewed.by], ["done", "randy"]);

  await setStage("not_interested");
  assert.deepEqual(await states(), [["business", "done"]], "finished work is kept");
  await setDeal("ganado");
  const content = (await queue()).find((t) => t.agent === "content");
  assert.match((await get(owner, { task: content.id })).data.brief, /DIAGNÓSTICO DEL NEGOCIO\nDiagnóstico: falta reserva/);
  const again = await send(owner, { task, action: "result", text: "Versión 2", version: 3 });
  assert.deepEqual([again.data.task.status, again.data.task.reviewed], ["review", null]);
});

test("sales only reaches the tasks of their own leads", async () => {
  await setStage("interested");
  const task = "business-" + id;
  assert.equal((await queue(luis)).length, 1);
  assert.deepEqual(await queue(ana), []);
  assert.equal((await get(ana, { task })).status, 404);
  assert.deepEqual((await get(ana, { prospect: id })).data.tasks, []);
  assert.equal((await send(ana, { task, action: "result", text: "x", version: 1 })).status, 404);
  assert.equal((await get(undefined, { task })).status, 401);
  assert.equal((await send(undefined, { task, action: "result", text: "x", version: 1 })).status, 401);
  assert.equal((await get(owner, { task: "business-../x" })).status, 404);
  assert.equal((await send(owner, { task, action: "run", version: 1 })).status, 400);
});

test("a queue failure never blocks the change on the lead, and saving again repairs it", async () => {
  const real = global.fetch;
  const errors = console.error;
  console.error = () => {};
  global.fetch = (url, opts) => (opts.body.includes("agents:task") ? Promise.reject(new Error("down")) : real(url, opts));
  try {
    assert.equal((await setStage("interested")).status, 200);
  } finally {
    global.fetch = real;
    console.error = errors;
  }
  assert.equal((await prospect()).stage, "interested");
  assert.deepEqual(await queue(), []);
  await setStage("interested");
  assert.deepEqual(await states(), [["business", "pending"]]);
});
