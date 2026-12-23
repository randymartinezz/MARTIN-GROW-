"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { install, call } = require("./redis-mock");

const mock = install();
const store = require("../api/_lib/store");
const outreach = require("../api/_lib/outreach");
const api = require("../api/admin/outreach");

async function staff(username, role) {
  await store.saveUser(username, { username, role, passwordHash: "x", disabled: false });
  await store.createSession("tok-" + username, { username, role }, 3600);
  return "mg_admin_session=tok-" + username;
}

const HEAD = "business_name,category,location,website,phone,sources,score";
let phoneSeq = 1000;
function csv(rows) {
  return [HEAD].concat(rows.map((r) => [r, "Restaurante", "Bávaro", "", "809555" + String(phoneSeq++ % 10000).padStart(4, "0"), "https://" + r.toLowerCase().replace(/\W+/g, "") + ".example", 70].join(","))).join("\n");
}
function json(rows) {
  return JSON.stringify(rows.map((r) => ({ business_name: r, category: "Spa", location: "Cap Cana", phone: "849555" + String(phoneSeq++ % 10000).padStart(4, "0"), sources: ["https://" + r.toLowerCase().replace(/\W+/g, "") + ".example"], score: 60 })));
}
async function importFile(cookie, body) {
  const res = await call(api, { method: "POST", query: { r: "import" }, body, cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data;
}
async function batches(cookie, query) {
  const res = await call(api, { method: "GET", query: Object.assign({ r: "batches" }, query || {}), cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data;
}
// Moves a batch (record and sort score) to another moment, as if imported then.
async function backdate(batchId, iso) {
  const b = JSON.parse(await store.cmd(["get", "ob:batch:" + batchId]));
  b.createdAt = iso;
  await store.cmd(["set", "ob:batch:" + batchId, JSON.stringify(b)]);
  await store.cmd(["zadd", "ob:batches", String(Date.parse(iso)), batchId]);
}

test.beforeEach(() => mock.reset());

test("two imports on the same day stay two batches, newest first, with method and counts", async () => {
  const owner = await staff("randy", "owner");
  const a = await importFile(owner, { text: csv(["Alfa Uno", "Alfa Dos", "Alfa Tres"]), filename: "a.csv", batchName: "Test Import" });
  await new Promise((r) => setTimeout(r, 5));
  const b = await importFile(owner, { text: json(["Beta Uno", "Beta Dos"]), filename: "b.json", batchName: "Spas" });
  assert.notEqual(a.batch.id, b.batch.id);
  assert.equal(a.batch.method, "manual_csv");
  assert.equal(b.batch.method, "manual_json");

  const d = await batches(owner);
  assert.deepEqual(d.batches.map((x) => x.name), ["Spas", "Test Import"]);
  const [spas, test1] = d.batches;
  assert.equal(spas.methodLabel, "JSON manual");
  assert.equal(test1.methodLabel, "CSV manual");
  assert.deepEqual(test1.counts, { visible: 3, pending: 3, approved: 0, contacted: 0, rejected: 0 });
  assert.equal(test1.imported, 3);
  assert.equal(test1.createdBy, "randy");
  assert.equal(d.nextOffset, null);

  const one = await call(api, { method: "GET", query: { r: "batch", id: a.batch.id }, cookie: owner });
  assert.equal(one.status, 200);
  assert.deepEqual(one.data.prospects.map((p) => p.business.name).sort(), ["Alfa Dos", "Alfa Tres", "Alfa Uno"]);
  assert.ok(one.data.prospects.every((p) => p.batchId === a.batch.id && p.stageLabel));
});

test("batches on different dates sort newest first; pagination returns each once", async () => {
  const owner = await staff("randy", "owner");
  const ids = [];
  for (let i = 0; i < 12; i++) {
    const r = await importFile(owner, { text: csv(["Lote" + i + " Negocio"]), batchName: "Lote " + i });
    ids.push(r.batch.id);
    await backdate(r.batch.id, new Date(Date.UTC(2026, 11, 1 + i, 15)).toISOString());
  }
  const p1 = await batches(owner, { limit: "5" });
  assert.deepEqual(p1.batches.map((b) => b.name), ["Lote 11", "Lote 10", "Lote 9", "Lote 8", "Lote 7"]);
  assert.equal(p1.nextOffset, 5);
  const p2 = await batches(owner, { offset: "5", limit: "5" });
  const p3 = await batches(owner, { offset: String(p2.nextOffset), limit: "5" });
  assert.equal(p3.nextOffset, null);
  const names = p1.batches.concat(p2.batches, p3.batches).map((b) => b.name);
  assert.equal(names.length, 12);
  assert.equal(new Set(names).size, 12);
  assert.equal(names[11], "Lote 0");
});

test("counts follow stage changes; duplicates across batches are still blocked", async () => {
  const owner = await staff("randy", "owner");
  await staff("ana", "sales");
  const a = await importFile(owner, { text: csv(["Gamma Uno", "Gamma Dos"]), batchName: "G" });
  // Same businesses again in a second file: duplicates, nothing new, no empty batch.
  const again = await importFile(owner, { text: csv(["Gamma Uno", "Gamma Dos"]), batchName: "G otra vez" });
  assert.equal(again.counts.imported, 0);
  assert.equal(again.counts.duplicates, 2);
  assert.equal(again.batch, null);
  assert.equal((await batches(owner)).batches.length, 1);

  const id = a.report[0].id;
  let p = await outreach.getProspect(id);
  const ok = await call(api, { method: "POST", query: { r: "review" }, body: { id, version: p.version, decision: "approve", basis: "public_business_contact" }, cookie: owner });
  const as = await call(api, { method: "POST", query: { r: "assign" }, body: { id, version: ok.data.prospect.version, owner: "ana" }, cookie: owner });
  assert.equal(as.status, 200);
  let g = (await batches(owner)).batches[0];
  assert.deepEqual(g.counts, { visible: 2, pending: 1, approved: 1, contacted: 0, rejected: 0 });

  const ana = "mg_admin_session=tok-ana";
  const done = await call(api, { method: "POST", query: { r: "contacted" }, body: { id, version: as.data.prospect.version }, cookie: ana });
  assert.equal(done.status, 200);
  g = (await batches(owner)).batches[0];
  assert.deepEqual(g.counts, { visible: 2, pending: 1, approved: 1, contacted: 1, rejected: 0 });

  const id2 = a.report[1].id;
  p = await outreach.getProspect(id2);
  await call(api, { method: "POST", query: { r: "review" }, body: { id: id2, version: p.version, decision: "reject", reason: "No encaja" }, cookie: owner });
  g = (await batches(owner)).batches[0];
  assert.equal(g.counts.pending, 0);
  assert.equal(g.counts.rejected, 1);
  assert.equal(await store.cmd(["zcard", "ob:prospects"]), 2);
});

test("sales only see batches and prospects assigned to them; no import details", async () => {
  const owner = await staff("randy", "owner");
  const ana = await staff("ana", "sales");
  const leo = await staff("leo", "sales");
  const a = await importFile(owner, { text: csv(["Delta Uno", "Delta Dos"]), batchName: "D" });
  await importFile(owner, { text: csv(["Epsilon Uno"]), batchName: "E" });
  const id = a.report[0].id;
  const p = await outreach.getProspect(id);
  const ok = await call(api, { method: "POST", query: { r: "review" }, body: { id, version: p.version, decision: "approve", basis: "opt_in" }, cookie: owner });
  await call(api, { method: "POST", query: { r: "assign" }, body: { id, version: ok.data.prospect.version, owner: "ana" }, cookie: owner });

  const da = await batches(ana);
  assert.deepEqual(da.batches.map((b) => b.name), ["D"]);
  assert.equal(da.batches[0].counts.visible, 1);
  assert.equal(da.batches[0].createdBy, undefined);
  assert.equal(da.batches[0].filename, undefined);
  const one = await call(api, { method: "GET", query: { r: "batch", id: a.batch.id }, cookie: ana });
  assert.deepEqual(one.data.prospects.map((x) => x.id), [id]);

  assert.deepEqual((await batches(leo)).batches, []);
  const hidden = await call(api, { method: "GET", query: { r: "batch", id: a.batch.id }, cookie: leo });
  assert.equal(hidden.status, 404);
  const anon = await call(api, { method: "GET", query: { r: "batches" } });
  assert.equal(anon.status, 401);
});

test("legacy prospects (no batch record) are indexed once into one group, untouched", async () => {
  const owner = await staff("randy", "owner");
  const a = await importFile(owner, { text: csv(["Zeta Uno", "Zeta Dos"]), batchName: "Z" });
  // Simulate data from before the per-batch index: drop the index and flag,
  // and make one prospect older with no batchId and one whose batch is gone.
  await store.cmd(["del", "ob:batchitems:" + a.batch.id]);
  await store.cmd(["del", "ob:batchindex:v1"]);
  const legacy = await outreach.getProspect(a.report[0].id);
  delete legacy.batchId;
  await store.cmd(["set", "ob:prospect:" + legacy.id, JSON.stringify(legacy)]);
  const before = await store.cmd(["get", "ob:prospect:" + legacy.id]);
  const b = await importFile(owner, { text: csv(["Eta Uno"]), batchName: "Huérfano" });
  await store.cmd(["del", "ob:batch:" + b.batch.id]);
  await store.cmd(["del", "ob:batchitems:" + b.batch.id]);
  await store.cmd(["del", "ob:batchindex:v1"]);

  const d = await batches(owner);
  assert.deepEqual(d.batches.map((x) => x.name), ["Z", "Registros anteriores sin lote"]);
  assert.equal(d.batches[0].counts.visible, 1);
  const leg = d.batches[1];
  assert.equal(leg.legacy, true);
  assert.equal(leg.counts.visible, 2);
  const one = await call(api, { method: "GET", query: { r: "batch", id: "_legacy" }, cookie: owner });
  assert.equal(one.data.prospects.length, 2);
  assert.equal(await store.cmd(["get", "ob:prospect:" + legacy.id]), before);
  assert.equal(await store.cmd(["zcard", "ob:prospects"]), 3);
  assert.ok(await store.cmd(["get", "ob:batchindex:v1"]));
});

test("the API never lets a client mark an import as agent sync", async () => {
  const owner = await staff("randy", "owner");
  const r = await importFile(owner, { text: csv(["Theta Uno"]), method: "agent_sync" });
  assert.equal(r.batch.method, "manual_csv");
  const bad = await call(api, { method: "GET", query: { r: "batch", id: "../x" }, cookie: owner });
  assert.equal(bad.status, 404);
});
