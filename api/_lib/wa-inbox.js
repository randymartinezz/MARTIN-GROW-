"use strict";

/* ====================================================================
   WhatsApp inbox: conversations and messages synchronized from the
   official webhook, tied to Astra prospects and CRM contacts.

   Keys
     wa:seen:<wamid>          idempotency marker (90 days): a redelivered
                              webhook never stores a message twice
     wa:msg:<wamid>           message JSON
     wa:conv:<convId>         conversation JSON
     wa:conv:phone:<digits>   -> convId
     wa:conv:<convId>:msgs    zset of wamids, score = message time
     wa:convs                 zset of convIds, score = last activity
     wa:errors                list, newest first, capped: integration
                              errors (no secrets, no message text)
     wa:contact:<digits>      name saved in the WhatsApp Business app
                              (Coexistence contact sync), label only
     wa:connection            last account_update (e.g. disconnected)
     wa:sync                  one-time Coexistence sync state

   Every message records its origin, shown in the panel:
     api        received through the Cloud API webhook (verified)
     app_echo   sent from the WhatsApp Business app (Coexistence echo)
     history    past message shared once at onboarding
     crm_reply  sent from the CRM through the Cloud API
     simulated  Preview-only test event; never exists in Production
   Nothing is ever written that did not come from one of these.
   ==================================================================== */

const crypto = require("crypto");
const store = require("./store");
const crm = require("./crm");
const outreach = require("./outreach");
const whatsapp = require("./whatsapp");
const classifier = require("./wa-classify");
const notify = require("./notify");
const salesWhatsApp = require("./sales-whatsapp");

const SEEN_SECONDS = 90 * 24 * 3600;
const ERROR_CAP = 200;
const WINDOW_MS = 24 * 3600 * 1000;
const CONV_ID = /^wc-[a-f0-9]{20}$/;

function cmd(parts) {
  return store.cmd(parts);
}

function convIdFor(phone) {
  return "wc-" + crypto.createHash("sha256").update("wa:" + phone).digest("hex").slice(0, 20);
}

async function getJson(key) {
  const raw = await cmd(["get", key]);
  return raw ? JSON.parse(raw) : null;
}

async function setJson(key, value) {
  await cmd(["set", key, JSON.stringify(value)]);
}

async function logError(kind, data) {
  const entry = { at: new Date().toISOString(), kind: String(kind).slice(0, 60), data: data || {} };
  await cmd(["lpush", "wa:errors", JSON.stringify(entry)]);
  await cmd(["ltrim", "wa:errors", "0", String(ERROR_CAP - 1)]);
  console.error("whatsapp_" + entry.kind, JSON.stringify(entry.data));
}

async function listErrors(limit) {
  const raw = (await cmd(["lrange", "wa:errors", "0", String((limit || 20) - 1)])) || [];
  return raw.map((r) => JSON.parse(r));
}

/* --------------------------- Conversations --------------------------- */

// Finds the prospect and CRM contact for a number. Exact international
// digits for prospects; the CRM's own last-10-digit index for contacts.
async function resolve(phone) {
  const prospectId = await outreach.prospectIdForNumber(phone);
  const prospect = prospectId ? await outreach.getProspect(prospectId) : null;
  let contactId = prospect && prospect.contactId ? prospect.contactId : null;
  if (!contactId) contactId = (await cmd(["get", "crm:phone:" + phone.slice(-10)])) || null;
  const contact = contactId ? await crm.getContact(contactId) : null;
  return { prospect, contact };
}

async function ensureConversation(phone, profileName, at) {
  const id = convIdFor(phone);
  let conv = await getJson("wa:conv:" + id);
  const { prospect, contact } = await resolve(phone);
  if (!conv) {
    conv = { id, phone, profileName: "", prospectId: null, contactId: null, owner: null, unread: 0, lastAt: 0, lastPreview: "", lastDirection: null, lastInboundAt: null, readAt: null, readBy: null, createdAt: new Date(at).toISOString() };
    await cmd(["set", "wa:conv:phone:" + phone, id, "NX"]);
  }
  if (profileName) conv.profileName = String(profileName).slice(0, 120);
  if (!conv.profileName) conv.profileName = (await cmd(["get", "wa:contact:" + phone])) || "";
  conv.prospectId = prospect ? prospect.id : conv.prospectId;
  conv.contactId = contact ? contact.id : conv.contactId;
  conv.owner = (prospect && prospect.owner) || (contact && contact.owner) || conv.owner || null;
  conv.business = prospect ? prospect.business.name : contact ? contact.company || contact.name : conv.business || "";
  return conv;
}

function preview(m) {
  const base = m.text || (m.typeLabel ? "[" + m.typeLabel + "]" : "");
  return base.replace(/\s+/g, " ").slice(0, 140);
}

/* ------------------------------ Ingest ------------------------------- */

// Recipients for a new inbound message: the assigned person if active,
// otherwise every active owner and manager.
async function recipients(owner) {
  const users = await store.listUsers();
  const active = users.filter((u) => !u.disabled);
  const assigned = owner && active.find((u) => u.username === owner);
  if (assigned) return [assigned.username];
  return active.filter((u) => u.role === "owner" || u.role === "manager").map((u) => u.username);
}

// One parsed webhook event. options.simulated marks Preview test events.
// Returns { stored, duplicate, convId } — never throws for a bad event.
async function ingest(ev, options) {
  if (ev.kind === "status") return applyStatus(ev);
  if (ev.kind === "contact") return applyContact(ev);
  if (ev.kind === "account") return applyAccount(ev);
  if (ev.kind === "history_error" || ev.kind === "history_progress") return applyHistoryState(ev);
  if (["message", "echo", "history"].indexOf(ev.kind) === -1) return { ignored: true };
  if (!ev.id || !ev.phone) return { ignored: true };

  const first = await cmd(["set", "wa:seen:" + ev.id, "1", "NX", "EX", String(SEEN_SECONDS)]);
  if (first !== "OK") return { duplicate: true };
  try {
    return await storeMessage(ev, options);
  } catch (err) {
    // Release the marker so Meta's retry stores the message instead of
    // treating it as already received.
    await cmd(["del", "wa:seen:" + ev.id]).catch(() => {});
    throw err;
  }
}

// Events in one webhook delivery. Conversations run in parallel (a few
// at a time, so a large history batch fits in the function's time) and
// each conversation's events in order. Returns the number of failures.
async function ingestBatch(events, options) {
  const groups = new Map();
  events.forEach((ev) => {
    // Events without a phone (account, history state) share one ordered group.
    const k = ev.phone || "_account";
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(ev);
  });
  const queue = [...groups.values()];
  let failed = 0;
  async function worker() {
    while (queue.length) {
      const list = queue.shift();
      for (const ev of list) {
        try {
          await ingest(ev, options);
        } catch (err) {
          failed++;
          await logError("ingest_failed", { kind: ev.kind, field: ev.field || null, error: String((err && err.message) || "").slice(0, 80) }).catch(() => {});
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, queue.length) }, worker));
  return { failed, total: events.length };
}

async function storeMessage(ev, options) {
  const simulated = Boolean(options && options.simulated);
  const conv = await ensureConversation(ev.phone, ev.kind === "message" ? ev.profileName : "", ev.at);
  const origin = simulated ? "simulated" : ev.kind === "message" ? "api" : ev.kind === "echo" ? "app_echo" : "history";
  const msg = {
    id: ev.id,
    convId: conv.id,
    direction: ev.direction,
    origin,
    verified: !simulated,
    type: ev.type,
    typeLabel: ev.typeLabel || null,
    text: ev.text || "",
    supported: ev.supported !== false,
    mediaId: ev.mediaId || null,
    at: new Date(ev.at).toISOString(),
    status: ev.direction === "out" ? "sent" : null,
    classification: null,
  };
  await setJson("wa:msg:" + msg.id, msg);
  await cmd(["zadd", "wa:conv:" + conv.id + ":msgs", String(ev.at), msg.id]);

  const isNewest = ev.at >= (conv.lastAt || 0);
  if (isNewest) {
    conv.lastAt = ev.at;
    conv.lastPreview = preview(msg);
    conv.lastDirection = msg.direction;
  }
  const live = ev.kind !== "history"; // history never notifies or counts as unread
  if (msg.direction === "in") {
    if (!conv.lastInboundAt || ev.at > Date.parse(conv.lastInboundAt)) conv.lastInboundAt = msg.at;
    if (live) conv.unread = (conv.unread || 0) + 1;
  }
  if (simulated) conv.hasSimulated = true;
  await setJson("wa:conv:" + conv.id, conv);
  await cmd(["zadd", "wa:convs", String(conv.lastAt), conv.id]);

  if (!live) return { stored: true, convId: conv.id, messageId: msg.id };

  const label = simulated ? " (simulación)" : "";
  if (msg.direction === "out") {
    if (conv.prospectId) await outreach.onOutboundEcho(conv.prospectId, msg.at, simulated);
    if (conv.contactId) await crm.logActivity(conv.contactId, "whatsapp_out", "whatsapp", { text: preview(msg), messageId: msg.id, origin, verified: !simulated, note: "Enviado desde la app WhatsApp Business" + label });
    return { stored: true, convId: conv.id, messageId: msg.id };
  }

  // Incoming message.
  if (conv.prospectId) await outreach.onInbound(conv.prospectId, msg.at, simulated);
  if (conv.contactId) await crm.logActivity(conv.contactId, "whatsapp_in", "whatsapp", { text: preview(msg), messageId: msg.id, origin, verified: !simulated });

  const who = conv.business || conv.profileName || "+" + conv.phone;
  const people = await recipients(conv.owner);
  for (const u of people) {
    await notify.notify(u, {
      type: "whatsapp_message",
      key: "wa:" + msg.id,
      title: "WhatsApp: " + who + label,
      body: "Nuevo mensaje. Ábrelo en el CRM.",
      preview: preview(msg),
      url: "/admin/#/inbox/" + conv.id,
      convId: conv.id,
      prospectId: conv.prospectId,
    });
  }

  // Classification of the real received message.
  const cls = await classifier.classify(msg);
  msg.classification = Object.assign({ messageId: msg.id, at: new Date().toISOString(), by: "sistema" }, cls);
  await setJson("wa:msg:" + msg.id, msg);
  if (conv.prospectId) await onClassified(conv, msg, msg.classification, "whatsapp");
  return { stored: true, convId: conv.id, messageId: msg.id, classification: cls.label };
}

// Positive label: flag the prospect, one follow-up task per message,
// notify the owner. Runs for automatic and corrected classifications.
async function onClassified(conv, msg, cls, by) {
  const result = await outreach.applyClassification(conv.prospectId, cls, by);
  if (!result || !result.positive) return;
  const p = result.prospect;
  const first = await cmd(["set", "wa:followup:" + msg.id, "1", "NX", "EX", String(SEEN_SECONDS)]);
  if (first !== "OK") return;
  const tasks = require("./crm-tasks");
  if (p.contactId) {
    await tasks.createTask(
      {
        title: classifier.LABEL_TEXT[cls.label] + ": responder a " + p.business.name,
        notes: "Mensaje recibido por WhatsApp" + (msg.origin === "simulated" ? " (simulación de Preview)" : "") + ":\n«" + preview(msg) + "»\n\nRevisa la conversación en /admin/#/inbox/" + conv.id + " antes de responder. Clasificación: " + (cls.source === "ai" ? "IA" : cls.source === "manual" ? "corregida a mano" : "reglas") + ".",
        owner: p.owner || null,
        dueDate: tasks.localToday(),
        contactId: p.contactId,
      },
      by
    );
  }
  const people = await recipients(p.owner);
  for (const u of people) {
    await notify.notify(u, {
      type: "prospect_interest",
      key: "interest:" + msg.id,
      title: classifier.LABEL_TEXT[cls.label] + ": " + p.business.name,
      body: "Revisa el mensaje y responde tú. Se creó una tarea.",
      preview: preview(msg),
      url: "/admin/#/inbox/" + conv.id,
      convId: conv.id,
      prospectId: p.id,
    });
  }
}

async function applyStatus(ev) {
  const msg = await getJson("wa:msg:" + ev.id);
  if (!msg) return { ignored: true };
  const order = ["sent", "delivered", "read"];
  if (ev.status === "failed") {
    msg.status = "failed";
    msg.errors = ev.errors || [];
    await logError("delivery_failed", { messageId: ev.id, codes: (ev.errors || []).map((e) => e.code) });
  } else if (order.indexOf(ev.status) > order.indexOf(msg.status)) msg.status = ev.status;
  else return { unchanged: true };
  await setJson("wa:msg:" + msg.id, msg);
  return { updated: true };
}

// A contact from the WhatsApp Business app: its name labels the
// conversation. No CRM contact or prospect is created from it.
async function applyContact(ev) {
  if (ev.action === "remove") {
    await cmd(["del", "wa:contact:" + ev.phone]);
    return { updated: true };
  }
  if (!ev.name) return { ignored: true };
  await cmd(["set", "wa:contact:" + ev.phone, ev.name]);
  const id = await cmd(["get", "wa:conv:phone:" + ev.phone]);
  const conv = id ? await getJson("wa:conv:" + id) : null;
  if (conv && !conv.profileName) {
    conv.profileName = ev.name;
    await setJson("wa:conv:" + conv.id, conv);
  }
  return { updated: true };
}

// A connection change of the number. Owners are told once per event.
async function applyAccount(ev) {
  const entry = { event: ev.event, reason: ev.reason, at: new Date(ev.at || Date.now()).toISOString() };
  await setJson("wa:connection", entry);
  await logError("account_update", { event: ev.event, reason: ev.reason });
  const users = (await store.listUsers()).filter((u) => !u.disabled && u.role === "owner");
  for (const u of users) {
    await notify.notify(u.username, {
      type: "whatsapp_account",
      key: "acct:" + ev.event + ":" + entry.at,
      title: "WhatsApp: cambio en la conexión del número",
      body: (ev.event || "Actualización") + (ev.reason ? " (" + ev.reason + ")" : "") + ". Revisa la bandeja.",
      url: "/admin/#/inbox",
    });
  }
  return { updated: true };
}

async function applyHistoryState(ev) {
  const sync = (await getJson("wa:sync")) || {};
  if (ev.kind === "history_error") {
    sync.historyError = { code: ev.code, title: ev.title, at: new Date().toISOString() };
    if (ev.code === 2593109) sync.historyDeclined = true;
  } else {
    sync.historyProgress = { phase: ev.phase, chunk: ev.chunk, progress: ev.progress, at: new Date().toISOString() };
  }
  await setJson("wa:sync", sync);
  return { updated: true };
}

async function syncState() {
  const [sync, connection] = await Promise.all([getJson("wa:sync"), getJson("wa:connection")]);
  return { sync: sync || {}, connection: connection || null };
}

// Owner only, Production only, once each: asks Meta for the contacts or
// the history of the WhatsApp Business app (Coexistence, within 24 hours
// of onboarding). A failed request can be tried again.
async function requestSync(session, kind) {
  if (session.role !== "owner") return { error: "forbidden" };
  const syncType = kind === "contacts" ? "smb_app_state_sync" : kind === "history" ? "history" : null;
  if (!syncType) return { error: "invalid_sync_type" };
  if (!whatsapp.status().syncAvailable) return { error: "sync_unavailable" };
  const claimed = await cmd(["set", "wa:sync:lock:" + kind, session.username, "NX"]);
  if (claimed !== "OK") return { error: "sync_already_requested" };
  const res = await whatsapp.requestSync(syncType);
  if (res.error) {
    await cmd(["del", "wa:sync:lock:" + kind]);
    await logError("sync_failed", { kind, error: res.error, code: res.code || null });
    return res;
  }
  const sync = (await getJson("wa:sync")) || {};
  sync[kind] = { requestedAt: new Date().toISOString(), by: session.username, requestId: res.requestId };
  await setJson("wa:sync", sync);
  return { ok: true, sync };
}

/* ------------------------------- Read -------------------------------- */

function canSeeConv(session, conv) {
  if (session.role === "owner" || session.role === "manager") return true;
  return Boolean(conv.owner) && conv.owner === session.username;
}

function convView(conv) {
  return Object.assign({}, conv, { windowOpen: Boolean(conv.lastInboundAt && Date.now() - Date.parse(conv.lastInboundAt) < WINDOW_MS) });
}

async function listConversations(session, opts) {
  const ids = (await cmd(["zrevrange", "wa:convs", "0", "499"])) || [];
  const convs = (await Promise.all(ids.map((id) => getJson("wa:conv:" + id)))).filter(Boolean);
  const q = String((opts && opts.q) || "").toLowerCase().trim();
  const qDigits = q.replace(/\D/g, "");
  const unreadOnly = opts && opts.unread;
  const visible = convs.filter((c) => canSeeConv(session, c)).filter((c) => !unreadOnly || c.unread > 0).filter((c) => {
    if (!q) return true;
    const hay = [c.business, c.profileName, c.lastPreview].join(" ").toLowerCase();
    return hay.includes(q) || (qDigits.length >= 4 && c.phone.includes(qDigits));
  });
  const prospects = await Promise.all(visible.map((c) => (c.prospectId ? outreach.getProspect(c.prospectId) : null)));
  return visible.map((c, i) => {
    const p = prospects[i];
    return Object.assign(convView(c), p ? { prospect: { id: p.id, stage: p.stage, stageLabel: outreach.STAGE_LABELS[p.stage], score: p.score, interestFlag: p.interestFlag, classification: p.classification } } : { prospect: null });
  });
}

async function getConversation(session, id) {
  if (!CONV_ID.test(String(id || ""))) return { error: "not_found" };
  const conv = await getJson("wa:conv:" + id);
  if (!conv || !canSeeConv(session, conv)) return { error: "not_found" };
  const ids = (await cmd(["zrange", "wa:conv:" + id + ":msgs", "-300", "-1"])) || [];
  const messages = (await Promise.all(ids.map((m) => getJson("wa:msg:" + m)))).filter(Boolean);
  const p = conv.prospectId ? await outreach.getProspect(conv.prospectId) : null;
  return { conversation: convView(conv), messages, prospect: p && outreach.canSee(session, p) ? outreach.view(session, p) : null };
}

async function markRead(session, id) {
  const r = await getConversation(session, id);
  if (r.error) return r;
  const conv = await getJson("wa:conv:" + id);
  conv.unread = 0;
  conv.readAt = new Date().toISOString();
  conv.readBy = session.username;
  await setJson("wa:conv:" + id, conv);
  return { conversation: convView(conv) };
}

async function unreadCount(session) {
  const list = await listConversations(session, {});
  return list.reduce((n, c) => n + (c.unread > 0 ? 1 : 0), 0);
}

/* ------------------------------ Actions ------------------------------ */

// Reply from the CRM. Only through the Cloud API, only inside the 24-hour
// window opened by the prospect's last message, and only by the assigned
// person or an owner/manager. Never in Preview.
async function reply(session, id, text) {
  const r = await getConversation(session, id);
  if (r.error) return r;
  const conv = r.conversation;
  const body = String(text || "").trim().slice(0, 4096);
  if (!body) return { error: "empty_message" };
  if (r.prospect && r.prospect.doNotContact) return { error: "do_not_contact" };
  if (!conv.windowOpen) return { error: "window_closed" };
  const sent = await whatsapp.sendText(conv.phone, body);
  if (sent.error) {
    if (sent.error !== "sending_disabled") await logError("send_failed", { convId: id, status: sent.status || null, code: sent.code || null });
    return sent;
  }
  await cmd(["set", "wa:seen:" + sent.id, "1", "NX", "EX", String(SEEN_SECONDS)]);
  const now = Date.now();
  const msg = { id: sent.id, convId: id, direction: "out", origin: "crm_reply", verified: true, type: "text", typeLabel: null, text: body, supported: true, mediaId: null, at: new Date(now).toISOString(), status: "accepted", by: session.username, classification: null };
  await setJson("wa:msg:" + msg.id, msg);
  await cmd(["zadd", "wa:conv:" + id + ":msgs", String(now), msg.id]);
  const c = await getJson("wa:conv:" + id);
  c.lastAt = now;
  c.lastPreview = preview(msg);
  c.lastDirection = "out";
  await setJson("wa:conv:" + id, c);
  await cmd(["zadd", "wa:convs", String(now), id]);
  if (c.contactId) await crm.logActivity(c.contactId, "whatsapp_out", session.username, { text: preview(msg), messageId: msg.id, origin: "crm_reply", verified: true });
  return { message: msg };
}

// Manual correction of a message's classification.
async function correctClassification(session, messageId, label) {
  if (classifier.LABELS.indexOf(label) === -1) return { error: "invalid_label" };
  const msg = await getJson("wa:msg:" + String(messageId || "").slice(0, 200));
  if (!msg || msg.direction !== "in") return { error: "not_found" };
  const r = await getConversation(session, msg.convId);
  if (r.error) return r;
  if (r.prospect && !outreach.canWork(session, r.prospect)) return { error: "forbidden" };
  const previous = msg.classification ? msg.classification.label : null;
  msg.classification = { label, source: "manual", reason: "Corregido por " + session.username + (previous ? " (antes: " + previous + ")" : ""), messageId: msg.id, at: new Date().toISOString(), by: session.username };
  await setJson("wa:msg:" + msg.id, msg);
  const conv = await getJson("wa:conv:" + msg.convId);
  if (conv.prospectId) await onClassified(conv, msg, msg.classification, session.username);
  return { message: msg };
}

/* ----------------------------- Simulation ---------------------------- */

// Preview only: builds a Cloud API-shaped payload and runs it through the
// same parser and ingest code as a real webhook, marked "simulated".
function simulatedPayload(kind, phone, text, profileName) {
  const id = "wamid.SIM" + crypto.randomBytes(12).toString("hex");
  const ts = String(Math.floor(Date.now() / 1000));
  const metadata = { display_phone_number: salesWhatsApp.get().number, phone_number_id: whatsapp.phoneNumberId() || "SIMULATED" };
  if (kind === "echo") {
    return { object: "whatsapp_business_account", entry: [{ id: "SIM", changes: [{ field: "smb_message_echoes", value: { messaging_product: "whatsapp", metadata, message_echoes: [{ from: metadata.display_phone_number, to: phone, id, timestamp: ts, type: "text", text: { body: text } }] } }] }] };
  }
  return { object: "whatsapp_business_account", entry: [{ id: "SIM", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata, contacts: [{ profile: { name: profileName || "" }, wa_id: phone }], messages: [{ from: phone, id, timestamp: ts, type: "text", text: { body: text } }] } }] }] };
}

async function simulate(session, body) {
  if (!whatsapp.status().simulationAllowed) return { error: "simulation_disabled" };
  if (session.role !== "owner" && session.role !== "manager") return { error: "forbidden" };
  const kind = body.kind === "echo" ? "echo" : "message";
  let phone = null;
  if (body.prospectId) {
    const p = await outreach.getProspect(String(body.prospectId));
    if (!p || !p.waNumber) return { error: "prospect_without_number" };
    phone = p.waNumber;
  } else phone = outreach.intlPhone(String(body.phone || ""));
  if (!phone) return { error: "invalid_phone" };
  const text = String(body.text || "").trim().slice(0, 1000);
  if (!text) return { error: "empty_message" };
  const payload = simulatedPayload(kind, phone, text, String(body.profileName || "").slice(0, 80));
  const events = whatsapp.parseWebhook(payload);
  const results = [];
  for (const ev of events) results.push(await ingest(ev, { simulated: true }));
  // Same payload again proves idempotency without a second message.
  if (body.redeliver) for (const ev of events) results.push(await ingest(ev, { simulated: true }));
  return { results };
}

module.exports = {
  convIdFor,
  ingest,
  ingestBatch,
  syncState,
  requestSync,
  listConversations,
  getConversation,
  markRead,
  unreadCount,
  reply,
  correctClassification,
  simulate,
  simulatedPayload,
  logError,
  listErrors,
  WINDOW_MS,
};
