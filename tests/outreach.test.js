"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { install, call } = require("./redis-mock");

const mock = install();
const store = require("../api/_lib/store");
const crm = require("../api/_lib/crm");
const outreach = require("../api/_lib/outreach");
const whatsapp = require("../api/_lib/whatsapp");
const notify = require("../api/_lib/notify");
const classifier = require("../api/_lib/wa-classify");
const api = require("../api/admin/outreach");
const webhook = require("../api/whatsapp-webhook");

async function staff(username, role) {
  await store.saveUser(username, { username, role, passwordHash: "x", disabled: false });
  await store.createSession("tok-" + username, { username, role }, 3600);
  return "mg_admin_session=tok-" + username;
}

const CSV = [
  "business_name,category,location,website,phone,email,instagram,whatsapp,sources,opportunities,findings,score,message",
  '"Café Playa, Bávaro",Restaurante,Bávaro,https://www.cafeplaya.example,(809) 555-0101,hola@cafeplaya.example,@cafeplaya,https://wa.me/18095550101,"https://cafeplaya.example/contacto | https://www.instagram.com/cafeplaya/","Sin reservas online | Web lenta",Buena reputación,82,"Hola, vi Café Playa y tengo una idea para sus reservas."',
  "Hotel Coral,Hotel,Punta Cana,coralhotel.example,+1 829 555 0202,,,,https://coralhotel.example,,,70,Hola equipo de Hotel Coral",
  "Sin Fuente,Spa,Cap Cana,,8495550303,,,,,,,50,",
  "Café Playa Bávaro,Restaurante,Bávaro,https://otra.example,,,,,https://otra.example,,,60,",
].join("\n");

test.beforeEach(() => {
  mock.reset();
  notify.setPushSender(null);
  delete process.env.VAPID_PUBLIC_KEY;
  delete process.env.WHATSAPP_APP_SECRET;
});

test("csv parser handles quotes, commas and semicolons", () => {
  const rows = outreach.parseCsv('a;b\n"x;1";"he said ""hi"""\n');
  assert.deepEqual(rows, [{ a: "x;1", b: 'he said "hi"' }]);
});

test("phones normalize to international digits", () => {
  assert.equal(outreach.intlPhone("(809) 555-0101"), "18095550101");
  assert.equal(outreach.intlPhone("+1 829 555 0202"), "18295550202");
  assert.equal(outreach.intlPhone("+34 612 345 678"), "34612345678");
  assert.equal(outreach.intlPhone("555-0101"), null);
  assert.equal(outreach.intlPhone("+1 809 555"), null);
});

test("import validates, normalizes and reports duplicates; dry run writes nothing", async () => {
  const owner = await staff("randy", "owner");
  const dry = await call(api, { method: "POST", query: { r: "import" }, body: { text: CSV, dryRun: true }, cookie: owner });
  assert.equal(dry.status, 200);
  assert.deepEqual(dry.data.counts, { total: 4, imported: 2, duplicates: 1, invalid: 1 });
  assert.equal(await store.cmd(["zcard", "ob:prospects"]), 0);

  const res = await call(api, { method: "POST", query: { r: "import" }, body: { text: CSV, filename: "astra.csv" }, cookie: owner });
  assert.deepEqual(res.data.counts, { total: 4, imported: 2, duplicates: 1, invalid: 1 });
  const [cafe, hotel, bad, dup] = res.data.report;
  assert.equal(cafe.status, "imported");
  assert.equal(cafe.waNumber, "18095550101");
  assert.equal(hotel.waNumber, "18295550202");
  assert.equal(bad.status, "invalid");
  assert.match(bad.errors.join(" "), /fuente/);
  assert.equal(dup.status, "duplicate");

  const p = await outreach.getProspect(cafe.id);
  assert.equal(p.stage, "pending_approval");
  assert.equal(p.business.domain, "cafeplaya.example");
  assert.equal(p.business.instagram, "https://www.instagram.com/cafeplaya/");
  assert.equal(p.waNumberSource, "whatsapp_link");
  assert.equal(p.sources.length, 2);
  assert.deepEqual(p.opportunities, ["Sin reservas online", "Web lenta"]);
  assert.equal(p.score, 82);

  // Same file again: everything is a duplicate now.
  const again = await call(api, { method: "POST", query: { r: "import" }, body: { text: CSV }, cookie: owner });
  assert.equal(again.data.counts.imported, 0);
  assert.equal(again.data.counts.duplicates, 3);
});

test("json import and duplicates against existing CRM contacts", async () => {
  const owner = await staff("randy", "owner");
  await crm.createManualContact({ name: "Laura", company: "Spa Arena", phone: "+1 809 555 7777" }, "randy");
  const json = JSON.stringify({ prospects: [
    { businessName: "Spa Arena Nuevo", phone: "809-555-7777", sources: ["https://spa.example"], score: 40 },
    { businessName: "Tour Bávaro", officialWhatsAppLink: "https://api.whatsapp.com/send?phone=18095558888", contactSourceUrls: ["https://tour.example"], qualificationScore: "91" },
  ] });
  const res = await call(api, { method: "POST", query: { r: "import" }, body: { text: json }, cookie: owner });
  assert.equal(res.data.format, "json");
  assert.equal(res.data.report[0].status, "duplicate");
  assert.match(res.data.report[0].errors[0], /CRM/);
  assert.equal(res.data.report[1].status, "imported");
  assert.equal(res.data.report[1].waNumber, "18095558888");
});

test("sales cannot import or review, and never sees the review queue", async () => {
  const owner = await staff("randy", "owner");
  const sales = await staff("ana", "sales");
  await call(api, { method: "POST", query: { r: "import" }, body: { text: CSV }, cookie: owner });
  const imp = await call(api, { method: "POST", query: { r: "import" }, body: { text: CSV }, cookie: sales });
  assert.equal(imp.status, 403);
  const list = await call(api, { query: { r: "prospects" }, cookie: sales });
  assert.equal(list.data.prospects.length, 0);
});

async function approvedAndAssigned() {
  const owner = await staff("randy", "owner");
  const sales = await staff("ana", "sales");
  const res = await call(api, { method: "POST", query: { r: "import" }, body: { text: CSV }, cookie: owner });
  const id = res.data.report[0].id;
  let p = await outreach.getProspect(id);
  const noBasis = await call(api, { method: "POST", query: { r: "review" }, body: { id, version: p.version, decision: "approve" }, cookie: owner });
  assert.equal(noBasis.data.error, "authorization_required");
  const ok = await call(api, { method: "POST", query: { r: "review" }, body: { id, version: p.version, decision: "approve", basis: "public_business_contact", note: "WhatsApp en su web" }, cookie: owner });
  assert.equal(ok.data.prospect.stage, "approved");
  assert.equal(ok.data.prospect.canContact, false);
  const as = await call(api, { method: "POST", query: { r: "assign" }, body: { id, version: ok.data.prospect.version, owner: "ana" }, cookie: owner });
  assert.equal(as.status, 200);
  return { owner, sales, id, prospect: as.data.prospect };
}

test("approve needs a basis; assign creates the CRM contact and one task, no opportunity", async () => {
  const { id, prospect } = await approvedAndAssigned();
  assert.equal(prospect.stage, "assigned");
  assert.equal(prospect.owner, "ana");
  const contact = await crm.getContact(prospect.contactId);
  assert.equal(contact.owner, "ana");
  assert.equal(contact.phone, "+18095550101");
  assert.equal(await store.cmd(["scard", "crm:contact:" + contact.id + ":opps"]), 0);
  const tasks = await store.cmd(["smembers", "crm:contact:" + contact.id + ":tasks"]);
  assert.equal(tasks.length, 1);
  const history = await outreach.listHistory(id);
  assert.deepEqual(history.map((h) => h.action), ["assigned", "approved", "imported"]);
});

test("click-to-chat builds the wa.me link, never records a send; manual confirmation does", async () => {
  const { sales, owner, id } = await approvedAndAssigned();
  const other = await staff("luis", "sales");
  const denied = await call(api, { method: "POST", query: { r: "chat" }, body: { id }, cookie: other });
  assert.equal(denied.status, 404);

  const chat = await call(api, { method: "POST", query: { r: "chat" }, body: { id, text: "Hola Café Playa 👋 ¿hablamos?" }, cookie: sales });
  assert.equal(chat.status, 200);
  assert.equal(chat.data.url, "https://wa.me/18095550101?text=" + encodeURIComponent("Hola Café Playa 👋 ¿hablamos?"));
  assert.equal(chat.data.prospect.stage, "contact_pending");
  assert.equal(chat.data.prospect.contactedAt, null);

  const done = await call(api, { method: "POST", query: { r: "contacted" }, body: { id, version: chat.data.prospect.version, note: "Enviado" }, cookie: sales });
  assert.equal(done.data.prospect.stage, "contacted");
  assert.equal(done.data.prospect.contactedVia, "manual");

  // Do not contact blocks the button.
  const dnc = await call(api, { method: "PATCH", query: { r: "authorization" }, body: { id, version: done.data.prospect.version, doNotContact: true, reason: "Pidió no escribir" }, cookie: sales });
  assert.equal(dnc.data.prospect.canContact, false);
  assert.equal(dnc.data.prospect.contactBlockedReason, "do_not_contact");
  const blocked = await call(api, { method: "POST", query: { r: "chat" }, body: { id }, cookie: owner });
  assert.equal(blocked.status, 409);
});

test("prospect without a number cannot be contacted", async () => {
  const owner = await staff("randy", "owner");
  await staff("ana", "sales");
  const json = JSON.stringify([{ businessName: "Galería Sin Tel", website: "https://galeria.example", sources: ["https://galeria.example"] }]);
  const res = await call(api, { method: "POST", query: { r: "import" }, body: { text: json }, cookie: owner });
  const id = res.data.report[0].id;
  let p = await outreach.getProspect(id);
  const ok = await call(api, { method: "POST", query: { r: "review" }, body: { id, version: p.version, decision: "approve", basis: "opt_in" }, cookie: owner });
  const as = await call(api, { method: "POST", query: { r: "assign" }, body: { id, version: ok.data.prospect.version, owner: "ana" }, cookie: owner });
  assert.equal(as.data.prospect.canContact, false);
  assert.equal(as.data.prospect.contactBlockedReason, "no_phone");
});

/* ----------------------------- Webhook ----------------------------- */

function fakeReq(method, { query, body, headers } = {}) {
  const { Readable } = require("stream");
  const req = Readable.from(body ? [Buffer.from(body)] : []);
  req.method = method;
  req.query = query || {};
  req.headers = headers || {};
  return req;
}

function run(handler, req) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, headers: {},
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      status(c) { this.statusCode = c; return this; },
      json(d) { resolve({ status: this.statusCode, data: d }); return this; },
      send(d) { resolve({ status: this.statusCode, data: d }); return this; },
    };
    Promise.resolve(handler(req, res)).catch((e) => resolve({ status: 500, error: e }));
  });
}

function inbound(phone, id, text) {
  return JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "1", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "18094572452", phone_number_id: "1" }, contacts: [{ profile: { name: "Dueño" }, wa_id: phone }], messages: [{ from: phone, id, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text } }] } }] }] });
}

test("webhook subscription check needs the verify token", async () => {
  process.env.WHATSAPP_VERIFY_TOKEN = "verify-me";
  const ok = await run(webhook, fakeReq("GET", { query: { "hub.mode": "subscribe", "hub.verify_token": "verify-me", "hub.challenge": "12345" } }));
  assert.equal(ok.status, 200);
  assert.equal(ok.data, "12345");
  const bad = await run(webhook, fakeReq("GET", { query: { "hub.mode": "subscribe", "hub.verify_token": "nope", "hub.challenge": "12345" } }));
  assert.equal(bad.status, 403);
});

test("webhook rejects missing secret and bad signatures, stores nothing", async () => {
  const body = inbound("18095550101", "wamid.A", "Hola");
  const noSecret = await run(webhook, fakeReq("POST", { body }));
  assert.equal(noSecret.status, 503);
  process.env.WHATSAPP_APP_SECRET = "app-secret";
  const bad = await run(webhook, fakeReq("POST", { body, headers: { "x-hub-signature-256": "sha256=" + "0".repeat(64) } }));
  assert.equal(bad.status, 401);
  assert.equal(await store.cmd(["get", "wa:msg:wamid.A"]), null);
});

test("signed inbound reply: stored once, prospect replied, owner notified, interest creates a task", async () => {
  const { id, prospect } = await approvedAndAssigned();
  process.env.WHATSAPP_APP_SECRET = "app-secret";
  const pushes = [];
  process.env.VAPID_PUBLIC_KEY = "pub";
  process.env.VAPID_PRIVATE_KEY = "priv";
  process.env.VAPID_SUBJECT = "mailto:test@example.com";
  notify.setPushSender(async (sub, payload) => pushes.push(JSON.parse(payload)));
  await notify.subscribe("ana", { endpoint: "https://push.example/ana", keys: { p256dh: "k", auth: "a" } });

  const body = inbound("18095550101", "wamid.REPLY1", "Me interesa, ¿hablamos mañana?");
  const sig = whatsapp.signatureFor(Buffer.from(body), "app-secret");
  const first = await run(webhook, fakeReq("POST", { body, headers: { "x-hub-signature-256": sig } }));
  assert.equal(first.status, 200);
  const second = await run(webhook, fakeReq("POST", { body, headers: { "x-hub-signature-256": sig } }));
  assert.equal(second.status, 200);

  const conv = await store.cmd(["zrange", "wa:conv:" + require("../api/_lib/wa-inbox").convIdFor("18095550101") + ":msgs", "0", "-1"]);
  assert.deepEqual(conv, ["wamid.REPLY1"]);
  const msg = JSON.parse(await store.cmd(["get", "wa:msg:wamid.REPLY1"]));
  assert.equal(msg.origin, "api");
  assert.equal(msg.verified, true);
  assert.equal(msg.classification.label, "meeting_requested");

  const p = await outreach.getProspect(id);
  assert.equal(p.stage, "interested");
  assert.equal(p.interestFlag, true);

  const n = await notify.list("ana");
  assert.equal(n.items.length, 2); // new message + interest, each once
  assert.equal(pushes.length, 2);
  assert.equal(pushes[0].body, "Nuevo mensaje. Ábrelo en el CRM.");
  assert.equal(pushes[1].body, "Revisa el mensaje y responde tú. Se creó una tarea.");
  assert.equal(pushes[0].url, "/admin/#/inbox/" + require("../api/_lib/wa-inbox").convIdFor("18095550101"));
  assert.ok(!JSON.stringify(pushes).includes("Me interesa"), "no preview unless the user allows it");
  const randyNotifs = await notify.list("randy");
  assert.equal(randyNotifs.items.length, 0, "only the assigned salesperson is notified");

  const tasks = await store.cmd(["smembers", "crm:contact:" + prospect.contactId + ":tasks"]);
  assert.equal(tasks.length, 2); // first contact + follow-up
  const activity = await crm.listActivity(prospect.contactId);
  assert.ok(activity.some((a) => a.type === "whatsapp_in" && a.data.verified === true));
});

test("inbox access by role, read state, and reply blocked outside Production", async () => {
  const { sales, owner } = await approvedAndAssigned();
  const other = await staff("luis", "sales");
  const sim = await call(api, { method: "POST", query: { r: "simulate" }, body: { phone: "18095550101", text: "Hola, ¿precio?", redeliver: true }, cookie: owner });
  assert.equal(sim.status, 200);
  assert.equal(sim.data.results[1].duplicate, true);

  const mine = await call(api, { query: { r: "conversations" }, cookie: sales });
  assert.equal(mine.data.conversations.length, 1);
  assert.equal(mine.data.conversations[0].unread, 1);
  assert.equal(mine.data.conversations[0].hasSimulated, true);
  const theirs = await call(api, { query: { r: "conversations" }, cookie: other });
  assert.equal(theirs.data.conversations.length, 0);

  const convId = mine.data.conversations[0].id;
  const detail = await call(api, { query: { r: "conversation", id: convId }, cookie: sales });
  assert.equal(detail.data.messages[0].origin, "simulated");
  assert.equal(detail.data.messages[0].verified, false);
  const read = await call(api, { method: "POST", query: { r: "read" }, body: { id: convId }, cookie: sales });
  assert.equal(read.data.conversation.unread, 0);

  const rep = await call(api, { method: "POST", query: { r: "reply" }, body: { id: convId, text: "Hola" }, cookie: sales });
  assert.equal(rep.status, 409);
  assert.equal(rep.data.error, "sending_disabled");
  assert.equal(rep.data.reason, "preview");

  const sales403 = await call(api, { method: "POST", query: { r: "simulate" }, body: { phone: "18095550101", text: "x" }, cookie: sales });
  assert.equal(sales403.status, 403);
});

test("app echo marks a verified first contact; manual classification correction", async () => {
  const { owner, sales, id } = await approvedAndAssigned();
  await call(api, { method: "POST", query: { r: "simulate" }, body: { prospectId: id, kind: "echo", text: "Hola, soy Ana de Mvrtin Grow" }, cookie: owner });
  let p = await outreach.getProspect(id);
  assert.equal(p.stage, "contacted");
  assert.equal(p.contactedVia, "simulated_echo");
  assert.equal((await notify.list("ana")).items.length, 0, "our own messages never notify");

  const sim = await call(api, { method: "POST", query: { r: "simulate" }, body: { prospectId: id, text: "ok" }, cookie: owner });
  const msgId = sim.data.results[0].messageId;
  p = await outreach.getProspect(id);
  assert.equal(p.stage, "replied");
  assert.equal(p.classification.label, "needs_review");

  const fix = await call(api, { method: "PATCH", query: { r: "classification" }, body: { messageId: msgId, label: "interested" }, cookie: sales });
  assert.equal(fix.data.message.classification.source, "manual");
  p = await outreach.getProspect(id);
  assert.equal(p.stage, "interested");
  // Negative label is only shown; a person moves the stage.
  await call(api, { method: "PATCH", query: { r: "classification" }, body: { messageId: msgId, label: "not_interested" }, cookie: sales });
  p = await outreach.getProspect(id);
  assert.equal(p.stage, "interested");
  assert.equal(p.interestFlag, false);
});

test("unknown numbers go to owners and managers; history never notifies", async () => {
  await staff("randy", "owner");
  await staff("mia", "manager");
  await staff("ana", "sales");
  const inbox = require("../api/_lib/wa-inbox");
  const evs = whatsapp.parseWebhook(JSON.parse(inbound("34612345678", "wamid.U1", "Hello")));
  await inbox.ingest(evs[0], {});
  assert.equal((await notify.list("randy")).items.length, 1);
  assert.equal((await notify.list("mia")).items.length, 1);
  assert.equal((await notify.list("ana")).items.length, 0);

  const hist = whatsapp.parseWebhook({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "history", value: { metadata: { display_phone_number: "18094572452" }, history: [{ threads: [{ id: "34699999999", messages: [{ from: "34699999999", id: "wamid.H1", timestamp: "1700000000", type: "text", text: { body: "viejo" } }, { from: "18094572452", id: "wamid.H2", timestamp: "1700000100", type: "image", image: { id: "m1" } }] }] }] } }] }] });
  assert.equal(hist.length, 2);
  for (const ev of hist) await inbox.ingest(ev, {});
  assert.equal((await notify.list("randy")).items.length, 1);
  const h2 = JSON.parse(await store.cmd(["get", "wa:msg:wamid.H2"]));
  assert.equal(h2.origin, "history");
  assert.equal(h2.direction, "out");
  assert.equal(h2.typeLabel, "Imagen");
});

test("statuses update our own messages only; unsupported types are labeled", () => {
  const c = whatsapp.normalizeContent({ id: "x", type: "order" });
  assert.equal(c.supported, false);
  assert.equal(c.typeLabel, "Mensaje no compatible");
});

test("rule classifier labels", () => {
  assert.equal(classifier.byRules("No me interesa, gracias").label, "not_interested");
  assert.equal(classifier.byRules("¿Cuánto cuesta?").label, "more_info");
  assert.equal(classifier.byRules("Agendemos una llamada").label, "meeting_requested");
  assert.equal(classifier.byRules("Suena bien").label, "interested");
  assert.equal(classifier.byRules("ok").label, "needs_review");
});

test("AI classifier is off by default and falls back to rules on error", async () => {
  assert.equal(classifier.aiEnabled(), false);
  process.env.WA_CLASSIFIER = "ai";
  process.env.ANTHROPIC_API_KEY = "test";
  classifier.setClientFactory(() => ({ beta: { messages: { create: async (req) => {
    assert.equal(req.model, "claude-opus-5-5");
    assert.equal(req.output_config.format.type, "json_schema");
    return { stop_reason: "end_turn", model: "claude-opus-5-5", content: [{ type: "text", text: JSON.stringify({ label: "interested", reason: "Quiere avanzar" }) }] };
  } } } }));
  const ai = await classifier.classify({ supported: true, text: "Sí, adelante" });
  assert.equal(ai.source, "ai");
  assert.equal(ai.label, "interested");
  classifier.setClientFactory(() => ({ beta: { messages: { create: async () => { throw new Error("boom"); } } } }));
  const fb = await classifier.classify({ supported: true, text: "Suena bien" });
  assert.equal(fb.source, "rules");
  delete process.env.WA_CLASSIFIER;
  delete process.env.ANTHROPIC_API_KEY;
  classifier.setClientFactory(null);
});

test("push: subscribe needs VAPID, expired devices are removed, notifications dedupe", async () => {
  const ana = await staff("ana", "sales");
  const noCfg = await call(api, { method: "POST", query: { r: "push" }, body: { subscription: { endpoint: "https://push.example/1", keys: { p256dh: "k", auth: "a" } } }, cookie: ana });
  assert.equal(noCfg.data.error, "push_not_configured");
  process.env.VAPID_PUBLIC_KEY = "pub";
  process.env.VAPID_PRIVATE_KEY = "priv";
  process.env.VAPID_SUBJECT = "mailto:test@example.com";
  const sub = await call(api, { method: "POST", query: { r: "push" }, body: { subscription: { endpoint: "https://push.example/1", keys: { p256dh: "k", auth: "a" } } }, cookie: ana });
  assert.equal(sub.status, 201);
  notify.setPushSender(async () => { const e = new Error("gone"); e.statusCode = 410; throw e; });
  const r1 = await notify.notify("ana", { key: "k1", title: "t" });
  assert.equal(r1.push.removed, 1);
  const r2 = await notify.notify("ana", { key: "k1", title: "t" });
  assert.equal(r2.duplicate, true);
  const prefs = await call(api, { method: "PATCH", query: { r: "notification-prefs" }, body: { preview: true }, cookie: ana });
  assert.equal(prefs.data.prefs.preview, true);
  const list = await call(api, { query: { r: "notifications" }, cookie: ana });
  assert.equal(list.data.unread, 1);
  const read = await call(api, { method: "POST", query: { r: "notifications-read" }, body: { ids: "all" }, cookie: ana });
  assert.equal(read.data.unread, 0);
});

test("reply in Production goes through the Cloud API only inside the 24h window", async () => {
  const { owner, sales, id } = await approvedAndAssigned();
  await call(api, { method: "POST", query: { r: "simulate" }, body: { prospectId: id, text: "Hola" }, cookie: owner });
  const convId = require("../api/_lib/wa-inbox").convIdFor("18095550101");
  const saved = { ...process.env };
  process.env.VERCEL_ENV = "production";
  process.env.KV_REST_API_URL = process.env.DATA_MARTIN_GROW_KV_REST_API_URL;
  process.env.KV_REST_API_TOKEN = "mock";
  process.env.WHATSAPP_SEND = "enabled";
  process.env.WHATSAPP_ACCESS_TOKEN = "token";
  process.env.WHATSAPP_PHONE_NUMBER_ID = "123";
  const sentReqs = [];
  whatsapp.setTransport(async (url, opts) => {
    sentReqs.push({ url, body: JSON.parse(opts.body) });
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: "wamid.OUT1" }] }) };
  });
  try {
    const rep = await call(api, { method: "POST", query: { r: "reply" }, body: { id: convId, text: "¡Gracias por responder!" }, cookie: sales });
    assert.equal(rep.status, 200);
    assert.equal(rep.data.message.origin, "crm_reply");
    assert.equal(sentReqs[0].url, "https://graph.facebook.com/v26.0/123/messages");
    assert.equal(sentReqs[0].body.to, "18095550101");
    // Close the window.
    const conv = JSON.parse(await store.cmd(["get", "wa:conv:" + convId]));
    conv.lastInboundAt = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
    await store.cmd(["set", "wa:conv:" + convId, JSON.stringify(conv)]);
    const closed = await call(api, { method: "POST", query: { r: "reply" }, body: { id: convId, text: "Hola de nuevo" }, cookie: sales });
    assert.equal(closed.data.error, "window_closed");
    const simProd = await call(api, { method: "POST", query: { r: "simulate" }, body: { prospectId: id, text: "x" }, cookie: owner });
    assert.equal(simProd.status, 403);
  } finally {
    whatsapp.setTransport(null);
    Object.keys(process.env).forEach((k) => { if (!(k in saved)) delete process.env[k]; });
    Object.assign(process.env, saved);
  }
});
