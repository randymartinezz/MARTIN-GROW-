"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { install, call } = require("./redis-mock");

const mock = install();
const store = require("../api/_lib/store");
const whatsapp = require("../api/_lib/whatsapp");
const inbox = require("../api/_lib/wa-inbox");
const notify = require("../api/_lib/notify");
const api = require("../api/admin/outreach");

async function staff(username, role) {
  await store.saveUser(username, { username, role, passwordHash: "x", disabled: false });
  await store.createSession("tok-" + username, { username, role }, 3600);
  return "mg_admin_session=tok-" + username;
}

function change(field, value, meta) {
  return { object: "whatsapp_business_account", entry: [{ id: "1", changes: [{ field, value: Object.assign({ messaging_product: "whatsapp", metadata: meta || { display_phone_number: "18094572452", phone_number_id: "PNID" } }, value) }] }] };
}

test.beforeEach(() => {
  mock.reset();
  notify.setPushSender(null);
  delete process.env.WHATSAPP_PHONE_NUMBER_ID;
  delete process.env.VAPID_PUBLIC_KEY;
});

test("events for another number are skipped", () => {
  const msg = { messages: [{ from: "18095550101", id: "wamid.X", timestamp: "1700000000", type: "text", text: { body: "hola" } }] };
  assert.equal(whatsapp.parseWebhook(change("messages", msg))[0].kind, "message");
  const other = whatsapp.parseWebhook(change("messages", msg, { display_phone_number: "18095559999", phone_number_id: "OTHER" }));
  assert.deepEqual(other, [{ kind: "ignored", field: "messages", reason: "other_number" }]);
  process.env.WHATSAPP_PHONE_NUMBER_ID = "PNID";
  assert.equal(whatsapp.parseWebhook(change("messages", msg))[0].kind, "message");
  assert.equal(whatsapp.parseWebhook(change("messages", msg, { display_phone_number: "18094572452", phone_number_id: "OTHER" }))[0].kind, "ignored");
});

test("contact sync labels conversations without creating CRM records", async () => {
  const evs = whatsapp.parseWebhook(change("smb_app_state_sync", { state_sync: [{ type: "contact", contact: { full_name: "Laura Gómez", phone_number: "18095550101" }, action: "add", metadata: { timestamp: "1700000000" } }] }));
  assert.deepEqual(evs, [{ kind: "contact", phone: "18095550101", action: "add", name: "Laura Gómez" }]);
  await inbox.ingestBatch(evs);
  const msg = whatsapp.parseWebhook(change("messages", { messages: [{ from: "18095550101", id: "wamid.C1", timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "Hola" } }] }));
  await inbox.ingestBatch(msg);
  const conv = JSON.parse(await store.cmd(["get", "wa:conv:" + inbox.convIdFor("18095550101")]));
  assert.equal(conv.profileName, "Laura Gómez");
  assert.equal(conv.contactId, null);
  assert.deepEqual(await store.cmd(["smembers", "crm:contacts"]), []);
});

test("account_update is stored and owners are told once", async () => {
  await staff("randy", "owner");
  await staff("ana", "sales");
  const evs = whatsapp.parseWebhook(change("account_update", { event: "PARTNER_REMOVED", disconnection_info: { reason: "PRIMARY_INACTIVITY" } }));
  assert.equal(evs[0].kind, "account");
  await inbox.ingestBatch(evs);
  const st = await inbox.syncState();
  assert.equal(st.connection.event, "PARTNER_REMOVED");
  assert.equal(st.connection.reason, "PRIMARY_INACTIVITY");
  assert.equal((await notify.list("randy", 10)).items.length, 1);
  assert.equal((await notify.list("ana", 10)).items.length, 0);
});

test("declined history and history progress are recorded", async () => {
  const evs = whatsapp.parseWebhook(change("history", { history: [{ errors: [{ code: 2593109, title: "History sharing declined" }] }, { metadata: { phase: 1, chunk_order: 2, progress: 40 }, threads: [] }] }));
  await inbox.ingestBatch(evs);
  const st = await inbox.syncState();
  assert.equal(st.sync.historyDeclined, true);
  assert.equal(st.sync.historyProgress.progress, 40);
});

test("a failed store releases the idempotency marker so Meta's retry is kept", async () => {
  const evs = whatsapp.parseWebhook(change("messages", { messages: [{ from: "18095550101", id: "wamid.F1", timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "Hola" } }] }));
  const realFetch = global.fetch;
  let failOnce = true;
  global.fetch = async (url, opts) => {
    const parts = JSON.parse(opts.body);
    if (failOnce && parts[0] === "set" && String(parts[1]).startsWith("wa:msg:")) { failOnce = false; return { ok: false, status: 500, text: async () => "boom", json: async () => ({}) }; }
    return realFetch(url, opts);
  };
  try {
    const r1 = await inbox.ingestBatch(evs);
    assert.equal(r1.failed, 1);
    assert.equal(await store.cmd(["get", "wa:seen:wamid.F1"]), null);
    const r2 = await inbox.ingestBatch(evs);
    assert.equal(r2.failed, 0);
    assert.ok(await store.cmd(["get", "wa:msg:wamid.F1"]));
  } finally {
    global.fetch = realFetch;
  }
});

test("large history batch is stored completely, without notifications or unread", async () => {
  await staff("randy", "owner");
  const threads = [];
  for (let t = 0; t < 20; t++) {
    const phone = "1809555" + String(1000 + t);
    const messages = [];
    for (let i = 0; i < 10; i++) messages.push({ from: i % 2 ? "18094572452" : phone, id: "wamid.H" + t + "_" + i, timestamp: String(1700000000 + i), type: "text", text: { body: "m" + i } });
    threads.push({ id: phone, messages });
  }
  const evs = whatsapp.parseWebhook(change("history", { history: [{ metadata: { phase: 0, chunk_order: 1, progress: 100 }, threads }] }));
  const r = await inbox.ingestBatch(evs);
  assert.equal(r.failed, 0);
  assert.equal(await store.cmd(["zcard", "wa:convs"]), 20);
  const conv = JSON.parse(await store.cmd(["get", "wa:conv:" + inbox.convIdFor("18095551000")]));
  assert.equal(conv.unread, 0);
  assert.equal(conv.lastPreview, "m9");
  assert.equal((await notify.list("randy", 10)).items.length, 0);
});

test("one-time sync: owner only, Production only, once per kind", async () => {
  const owner = await staff("randy", "owner");
  const manager = await staff("mia", "manager");
  const blocked = await call(api, { method: "POST", query: { r: "wa-sync" }, body: { kind: "contacts" }, cookie: owner });
  assert.equal(blocked.data.error, "sync_unavailable");
  const saved = { ...process.env };
  process.env.VERCEL_ENV = "production";
  process.env.KV_REST_API_URL = process.env.DATA_MARTIN_GROW_KV_REST_API_URL;
  process.env.KV_REST_API_TOKEN = "mock";
  process.env.WHATSAPP_ACCESS_TOKEN = "token";
  process.env.WHATSAPP_PHONE_NUMBER_ID = "PNID";
  const reqs = [];
  whatsapp.setTransport(async (url, opts) => {
    reqs.push({ url, body: JSON.parse(opts.body) });
    return { ok: true, status: 200, json: async () => ({ request_id: "req-1" }) };
  });
  try {
    assert.equal(whatsapp.status().canSend, false); // sending stays off
    const mgr = await call(api, { method: "POST", query: { r: "wa-sync" }, body: { kind: "contacts" }, cookie: manager });
    assert.equal(mgr.status, 403);
    const ok = await call(api, { method: "POST", query: { r: "wa-sync" }, body: { kind: "contacts" }, cookie: owner });
    assert.equal(ok.status, 200);
    assert.equal(reqs[0].url, "https://graph.facebook.com/v26.0/PNID/smb_app_data");
    assert.deepEqual(reqs[0].body, { messaging_product: "whatsapp", sync_type: "smb_app_state_sync" });
    const again = await call(api, { method: "POST", query: { r: "wa-sync" }, body: { kind: "contacts" }, cookie: owner });
    assert.equal(again.data.error, "sync_already_requested");
    assert.equal(reqs.length, 1);
  } finally {
    whatsapp.setTransport(null);
    Object.keys(process.env).forEach((k) => { if (!(k in saved)) delete process.env[k]; });
    Object.assign(process.env, saved);
  }
});

test("push payload stays valid JSON when the text is long", async () => {
  process.env.VAPID_PUBLIC_KEY = "pub";
  process.env.VAPID_PRIVATE_KEY = "priv";
  process.env.VAPID_SUBJECT = "mailto:test@example.com";
  const got = [];
  notify.setPushSender(async (sub, payload) => got.push(payload));
  await notify.subscribe("randy", { endpoint: "https://push.example/r", keys: { p256dh: "k", auth: "a" } });
  await notify.pushToUser("randy", { title: "x".repeat(500), body: "y".repeat(5000), url: "/admin/" });
  const p = JSON.parse(got[0]);
  assert.equal(p.body.length, 600);
  assert.equal(p.url, "/admin/");
  delete process.env.VAPID_PRIVATE_KEY;
  delete process.env.VAPID_SUBJECT;
});

test("push carries the notification id and a CRM-only link", async () => {
  process.env.VAPID_PUBLIC_KEY = "pub";
  process.env.VAPID_PRIVATE_KEY = "priv";
  process.env.VAPID_SUBJECT = "mailto:test@example.com";
  const got = [];
  notify.setPushSender(async (sub, payload) => got.push(JSON.parse(payload)));
  await notify.subscribe("randy", { endpoint: "https://push.example/r", keys: { p256dh: "k", auth: "a" } });
  const r = await notify.notify("randy", { type: "test", title: "t", body: "b", url: "https://evil.example/" });
  assert.equal(got[0].id, r.notification.id);
  assert.equal(got[0].url, "/admin/");
  delete process.env.VAPID_PRIVATE_KEY;
  delete process.env.VAPID_SUBJECT;
});
