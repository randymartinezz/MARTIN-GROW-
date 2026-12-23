"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { install, call } = require("./redis-mock");

const mock = install();
const store = require("../api/_lib/store");
const pipeline = require("../api/_lib/crm-pipeline");
const outreach = require("../api/_lib/outreach");
const api = require("../api/admin/outreach");
const crmApi = require("../api/admin/crm");

const LEAK = "Hola, Carlos. Vi que desde la web en español las consultas salen en inglés. ¿Te muestro cómo arreglarlo?";
const HEAD = "business_name,category,location,website,phone,email,sources,opportunities,findings,score,message";
const ROW = 'Costa Realty,Inmobiliaria,Cap Cana,https://costa.example,(809) 555-0101,hola@costa.example,https://costa.example/contacto,Adaptar el idioma | Agenda online,Los enlaces abren en inglés.,91,"' + LEAK + '"';

let owner, ana, luis;
async function staff(username, role) {
  await store.saveUser(username, { username, role, passwordHash: "x", disabled: false });
  await store.createSession("tok-" + username, { username, role }, 3600);
  return "mg_admin_session=tok-" + username;
}
test.beforeEach(async () => {
  mock.reset();
  owner = await staff("randy", "owner");
  ana = await staff("ana", "sales");
  luis = await staff("luis", "sales");
});

const post = (r, body, cookie) => call(api, { method: "POST", query: { r }, body, cookie });
const patch = (r, body, cookie) => call(api, { method: "PATCH", query: { r }, body, cookie });
const get = async (id, cookie) => (await call(api, { query: { r: "prospect", id }, cookie: cookie || owner })).data;

async function imported() {
  const r = await post("import", { text: HEAD + "\n" + ROW }, owner);
  assert.equal(r.data.counts.imported, 1);
  return r.data.report[0].id;
}
async function assigned(id) {
  id = id || (await imported());
  let p = (await get(id)).prospect;
  p = (await post("review", { id, version: p.version, decision: "approve", basis: "public_business_contact" }, owner)).data.prospect;
  p = (await post("assign", { id, version: p.version, owner: "ana" }, owner)).data.prospect;
  assert.equal(p.stage, "assigned");
  return p;
}
// Puts a prospect back to how it was stored before this change.
async function makeLegacy(id) {
  const p = await outreach.getProspect(id);
  p.draft = LEAK;
  delete p.draftSource;
  delete p.importedMessage;
  await store.cmd(["set", "ob:prospect:" + id, JSON.stringify(p)]);
}
const textOf = (url) => new URL(url).searchParams.get("text");

/* ------------------------- Messaging policy -------------------------- */

test("an imported message is kept as an internal note; the draft is the agency's introduction", async () => {
  const p = (await get(await imported())).prospect;
  assert.match(p.draft, /Mvrtin Grow®/);
  assert.match(p.draft, /transformación digital/);
  assert.match(p.draft, /tecnología/);
  assert.match(p.draft, /Costa Realty/);
  assert.match(p.draft, /\?$/);
  assert.doesNotMatch(p.draft, /inglés|idioma|Vi que|Carlos/);
  assert.equal(p.importedMessage, LEAK);
  assert.equal(p.findings, "Los enlaces abren en inglés.");
  assert.deepEqual(p.opportunities, ["Adaptar el idioma", "Agenda online"]);
});

test("prospects imported before this change stop offering the old message, without a bulk rewrite", async () => {
  const p = await assigned();
  await makeLegacy(p.id);
  const before = mock.kv.get("ob:prospect:" + p.id).value;
  const seen = (await get(p.id, ana)).prospect;
  assert.doesNotMatch(seen.draft, /inglés/);
  assert.equal(seen.importedMessage, LEAK);
  assert.equal(mock.kv.get("ob:prospect:" + p.id).value, before, "reading writes nothing");
  const chat = await post("chat", { id: p.id }, ana);
  assert.doesNotMatch(textOf(chat.data.url), /inglés/);
});

test("drafts edited by hand before this change are preserved", async () => {
  const p = await assigned();
  await makeLegacy(p.id);
  await store.cmd(["lpush", "ob:history:" + p.id, JSON.stringify({ action: "draft_edited", data: { changed: true } })]);
  assert.equal((await get(p.id)).prospect.draft, LEAK);

  // Edited in the box and opened, but never saved: the text is in the history.
  await store.cmd(["del", "ob:history:" + p.id]);
  await store.cmd(["lpush", "ob:history:" + p.id, JSON.stringify({ action: "chat_opened", data: { text: "Mi versión" } })]);
  assert.equal((await get(p.id)).prospect.draft, "Mi versión");
});

/* ------------------------- Editing and saving ------------------------- */

test("text edited and opened without saving is kept as the draft", async () => {
  const p = await assigned();
  const chat = await post("chat", { id: p.id, version: p.version, text: "Hola, mi versión ✨\n¿Hablamos?" }, ana);
  assert.equal(textOf(chat.data.url), "Hola, mi versión ✨\n¿Hablamos?");
  assert.equal((await get(p.id, ana)).prospect.draft, "Hola, mi versión ✨\n¿Hablamos?");
});

test("opening from an outdated tab never overwrites a newer draft", async () => {
  const p = await assigned();
  const saved = await patch("draft", { id: p.id, version: p.version, draft: "Texto nuevo" }, owner);
  assert.equal(saved.status, 200);
  const chat = await post("chat", { id: p.id, version: p.version, text: "Texto viejo" }, ana);
  assert.equal(chat.status, 200);
  assert.equal((await get(p.id)).prospect.draft, "Texto nuevo");
});

/* ------------------------ Research preservation ----------------------- */

test("findings are not lost: JSON lists, several columns, and an empty first alias", () => {
  const base = { name: "Costa", sources: ["https://costa.example/a"], phone: "8095550101" };
  assert.equal(outreach.validateRow({ ...base, findings: ["Uno", "Dos"] }).fields.findings, "Uno\nDos");
  assert.equal(outreach.validateRow({ ...base, findings: "Uno", notes: "Dos" }).fields.findings, "Uno\nDos");
  const f = outreach.validateRow({ ...base, whatsapp: "", whatsapp_link: "https://wa.me/18095550101", contact_source_urls: "https://costa.example/b" }).fields;
  assert.equal(f.whatsappUrl, "https://wa.me/18095550101");
  assert.deepEqual(f.sources, ["https://costa.example/a", "https://costa.example/b"]);
});

test("the import report names the columns it did not recognize", async () => {
  const r = await post("import", { text: HEAD + ",columna_rara\n" + ROW + ",dato", dryRun: true }, owner);
  assert.deepEqual(r.data.ignoredColumns, ["columna_rara"]);
});

/* ---------------------------- Click-to-Chat --------------------------- */

test("Dominican numbers written with + but no country code get the 1", () => {
  assert.equal(outreach.intlPhone("+809 555 0101"), "18095550101");
  const f = outreach.validateRow({ name: "Costa", sources: "https://costa.example", whatsapp: "https://wa.me/8295550101" }).fields;
  assert.equal(f.waNumber, "18295550101");
  assert.equal(outreach.intlPhone("+34 612 345 678"), "34612345678");
});

/* ---------------------------- Authorization --------------------------- */

test("«No contactar» and a revoked authorization also close WhatsApp on the CRM contact", async () => {
  let p = await assigned();
  const contact = async () => (await call(crmApi, { query: { r: "contact", id: p.contactId }, cookie: ana })).data;
  assert.equal((await contact()).whatsapp, "18095550101");
  p = (await patch("authorization", { id: p.id, version: p.version, doNotContact: true, reason: "Lo pidió" }, ana)).data.prospect;
  let c = await contact();
  assert.equal(c.whatsapp, null);
  assert.equal(c.whatsappBlocked, "do_not_contact");
  p = (await patch("authorization", { id: p.id, version: p.version, doNotContact: false }, owner)).data.prospect;
  assert.equal((await contact()).whatsapp, "18095550101");
  p = (await patch("authorization", { id: p.id, version: p.version, basis: null }, owner)).data.prospect;
  assert.equal((await contact()).whatsappBlocked, "no_authorization");
});

test("only the assigned salesperson or a manager can edit, open or confirm", async () => {
  const p = await assigned();
  for (const r of [post("chat", { id: p.id }, luis), post("contacted", { id: p.id, version: p.version }, luis), patch("draft", { id: p.id, version: p.version, draft: "x" }, luis)]) {
    assert.equal((await r).status, 404);
  }
  assert.equal((await post("chat", { id: p.id }, ana)).status, 200);
});

/* ------------------- Opened vs contacted, and Pipeline ---------------- */

test("opening the chat is not a contact, and «No interesado» without one doesn't count as one", async () => {
  const p = await assigned();
  const opened = (await post("chat", { id: p.id }, ana)).data.prospect;
  assert.equal(opened.stage, "contact_pending");
  assert.equal(opened.contactedAt, null);
  assert.equal((await pipeline.listOppsForContact(p.contactId)).length, 0);
  await patch("stage", { id: p.id, version: opened.version, stage: "not_interested" }, ana);
  const b = await call(api, { query: { r: "batch", id: p.batchId }, cookie: owner });
  assert.equal(b.data.batch.counts.contacted, 0);
});

test("the prospect shows the deal's current stage, not the one at confirmation", async () => {
  const p = await assigned();
  const done = (await post("contacted", { id: p.id, version: p.version }, ana)).data;
  const opp = await pipeline.getOpp(done.pipeline.oppId);
  await pipeline.updateOpp(opp.id, { stage: "propuesta_enviada" }, opp.version, "ana", []);
  assert.equal((await get(p.id, ana)).prospect.pipeline.stage, "propuesta_enviada");
});
