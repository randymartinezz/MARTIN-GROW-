"use strict";

/* ====================================================================
   WhatsApp Business Platform (Cloud API) — official integration only.

   Configuration (Vercel environment variables, never sent to the browser)
     WHATSAPP_APP_SECRET        Meta app secret: verifies X-Hub-Signature-256
     WHATSAPP_VERIFY_TOKEN      our random string for the GET subscription check
     WHATSAPP_ACCESS_TOKEN      system-user token (only needed to reply)
     WHATSAPP_PHONE_NUMBER_ID   the corporate number's id (only needed to reply)
     WHATSAPP_SEND              "enabled" to allow replies from the CRM
     WHATSAPP_GRAPH_VERSION     default v26.0

   Replying from the CRM is possible only in Production, with WHATSAPP_SEND
   enabled, a token and a phone number id. Preview can never send.

   With Coexistence the same number stays in the WhatsApp Business app.
   Webhook fields handled:
     messages            incoming messages and delivery statuses
     smb_message_echoes  messages the business sent from the app
     history             past messages shared once at onboarding
   Everything else is acknowledged and ignored.
   ==================================================================== */

const crypto = require("crypto");
const salesWhatsApp = require("./sales-whatsapp");

let transport = (url, opts) => fetch(url, opts);

function setTransport(fn) {
  transport = fn || ((url, opts) => fetch(url, opts));
}

function env() {
  const e = process.env;
  return {
    appSecret: e.WHATSAPP_APP_SECRET || "",
    verifyToken: e.WHATSAPP_VERIFY_TOKEN || "",
    accessToken: e.WHATSAPP_ACCESS_TOKEN || "",
    phoneNumberId: e.WHATSAPP_PHONE_NUMBER_ID || "",
    send: e.WHATSAPP_SEND === "enabled",
    graphVersion: /^v\d+\.\d+$/.test(e.WHATSAPP_GRAPH_VERSION || "") ? e.WHATSAPP_GRAPH_VERSION : "v26.0",
  };
}

function isProduction() {
  return process.env.VERCEL_ENV === "production";
}

// Non-secret status for the panel.
function status() {
  const c = env();
  const webhookReady = Boolean(c.appSecret && c.verifyToken);
  const canSend = isProduction() && c.send && Boolean(c.accessToken && c.phoneNumberId);
  let sendBlockedReason = null;
  if (!canSend) {
    if (!isProduction()) sendBlockedReason = "preview";
    else if (!c.send) sendBlockedReason = "disabled";
    else sendBlockedReason = "not_configured";
  }
  return {
    environment: process.env.VERCEL_ENV || "local",
    webhookReady,
    canSend,
    sendBlockedReason,
    simulationAllowed: !isProduction(),
    // The one-time Coexistence contact/history sync needs the token and the
    // number id, in Production only. It does not need WHATSAPP_SEND.
    syncAvailable: isProduction() && Boolean(c.accessToken && c.phoneNumberId),
    // The designated corporate sales number (MG_SALES_WHATSAPP). The Cloud
    // API phone number id, once connected, must belong to this number.
    salesNumber: salesWhatsApp.get().display,
  };
}

function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

// GET ?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...
function verifySubscription(query) {
  const c = env();
  if (!c.verifyToken) return null;
  const q = query || {};
  if (q["hub.mode"] !== "subscribe") return null;
  if (!safeEqual(q["hub.verify_token"] || "", c.verifyToken)) return null;
  const challenge = String(q["hub.challenge"] || "");
  return /^[A-Za-z0-9_-]{1,200}$/.test(challenge) ? challenge : null;
}

function signatureFor(rawBody, secret) {
  return "sha256=" + crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
}

function verifySignature(rawBody, header, secret) {
  if (!secret || typeof header !== "string" || !header.startsWith("sha256=")) return false;
  return safeEqual(signatureFor(rawBody, secret), header);
}

/* ---------------------------- Normalizing ---------------------------- */

const TEXT_TYPES = ["text", "button", "interactive"];
const MEDIA_TYPES = ["image", "video", "audio", "document", "sticker"];
const TYPE_LABELS = {
  image: "Imagen",
  video: "Video",
  audio: "Audio",
  document: "Documento",
  sticker: "Sticker",
  location: "Ubicación",
  contacts: "Contacto compartido",
  reaction: "Reacción",
  unsupported: "Mensaje no compatible",
  unknown: "Mensaje no compatible",
};

function digits(v) {
  return String(v || "").replace(/\D/g, "").slice(0, 15);
}

function tsMs(v) {
  const n = Number(v);
  return isFinite(n) && n > 0 ? n * 1000 : Date.now();
}

// One Cloud API message object -> { id, type, text, supported, mediaId }.
function normalizeContent(m) {
  const type = String(m.type || "unknown");
  let text = "";
  let supported = true;
  let mediaId = null;
  if (type === "text") text = (m.text && m.text.body) || "";
  else if (type === "button") text = (m.button && (m.button.text || m.button.payload)) || "";
  else if (type === "interactive") {
    const i = m.interactive || {};
    text = (i.button_reply && i.button_reply.title) || (i.list_reply && i.list_reply.title) || "";
  } else if (MEDIA_TYPES.indexOf(type) !== -1) {
    const media = m[type] || {};
    text = media.caption || "";
    mediaId = media.id || null;
  } else if (type === "location") {
    const l = m.location || {};
    text = [l.name, l.address].filter(Boolean).join(" · ");
  } else if (type === "reaction") text = (m.reaction && m.reaction.emoji) || "";
  else supported = false;
  return {
    id: String(m.id || ""),
    type,
    typeLabel: TEXT_TYPES.indexOf(type) !== -1 ? null : TYPE_LABELS[type] || TYPE_LABELS.unknown,
    text: String(text).slice(0, 4096),
    supported,
    mediaId,
  };
}

// True when the event belongs to the corporate number: same phone number
// id when WHATSAPP_PHONE_NUMBER_ID is set, otherwise the same digits as
// the corporate sales number (MG_SALES_WHATSAPP).
function isOwnNumber(phoneNumberId, business) {
  const c = env();
  if (c.phoneNumberId && phoneNumberId) return String(phoneNumberId) === String(c.phoneNumberId);
  if (business) return business === salesWhatsApp.get().number;
  return true;
}

// Webhook body -> flat list of events. Unknown shapes are skipped, never
// guessed at.
function parseWebhook(body) {
  const events = [];
  if (!body || body.object !== "whatsapp_business_account" || !Array.isArray(body.entry)) return events;
  body.entry.forEach((entry) => {
    (entry.changes || []).forEach((change) => {
      const field = change.field;
      const v = change.value || {};
      const business = digits(v.metadata && v.metadata.display_phone_number);
      const phoneNumberId = (v.metadata && v.metadata.phone_number_id) || null;
      // Only the corporate sales number is synchronized. If the Meta app
      // ever receives events for another number, they are skipped.
      if (!isOwnNumber(phoneNumberId, business)) {
        events.push({ kind: "ignored", field: String(field || ""), reason: "other_number" });
        return;
      }
      if (field === "messages") {
        const names = {};
        (v.contacts || []).forEach((c) => {
          if (c && c.wa_id) names[digits(c.wa_id)] = (c.profile && c.profile.name) || "";
        });
        (v.messages || []).forEach((m) => {
          const from = digits(m.from);
          if (!from || !m.id) return;
          events.push(Object.assign(normalizeContent(m), { kind: "message", direction: "in", phone: from, profileName: names[from] || "", at: tsMs(m.timestamp), business, phoneNumberId }));
        });
        (v.statuses || []).forEach((s) => {
          if (!s || !s.id) return;
          events.push({ kind: "status", id: String(s.id), status: String(s.status || ""), phone: digits(s.recipient_id), at: tsMs(s.timestamp), errors: (s.errors || []).map((e) => ({ code: e.code, title: e.title })) });
        });
      } else if (field === "smb_message_echoes") {
        (v.message_echoes || []).forEach((m) => {
          const to = digits(m.to);
          if (!to || !m.id) return;
          events.push(Object.assign(normalizeContent(m), { kind: "echo", direction: "out", phone: to, at: tsMs(m.timestamp), business, phoneNumberId }));
        });
      } else if (field === "history") {
        (v.history || []).forEach((h) => {
          // The business declined to share its history (code 2593109) or
          // Meta reported another history error.
          (h.errors || []).forEach((e) => {
            events.push({ kind: "history_error", code: Number(e && e.code) || null, title: String((e && e.title) || "").slice(0, 120) });
          });
          if (h.metadata) {
            events.push({ kind: "history_progress", phase: Number(h.metadata.phase), chunk: Number(h.metadata.chunk_order), progress: Number(h.metadata.progress) });
          }
          (h.threads || []).forEach((t) => {
            const customer = digits(t.id);
            if (!customer) return;
            (t.messages || []).forEach((m) => {
              if (!m.id) return;
              const from = digits(m.from);
              const direction = from && from === customer ? "in" : "out";
              events.push(Object.assign(normalizeContent(m), { kind: "history", direction, phone: customer, at: tsMs(m.timestamp), business, phoneNumberId }));
            });
          });
        });
      } else if (field === "smb_app_state_sync") {
        // Contacts saved in the WhatsApp Business app: only the name is
        // kept, to label conversations. Nothing is created in the CRM.
        (v.state_sync || []).forEach((st) => {
          if (!st || st.type !== "contact" || !st.contact) return;
          const phone = digits(st.contact.phone_number);
          if (!phone) return;
          events.push({ kind: "contact", phone, action: st.action === "remove" ? "remove" : "add", name: String(st.contact.full_name || st.contact.first_name || "").slice(0, 120) });
        });
      } else if (field === "account_update") {
        // Connection changes, e.g. the number was disconnected from the
        // app after ~14 days without opening WhatsApp Business.
        const info = v.disconnection_info || v.ban_info || {};
        events.push({ kind: "account", event: String(v.event || "").slice(0, 60), reason: String(info.reason || v.reason || "").slice(0, 60), at: Date.now() });
      } else {
        events.push({ kind: "ignored", field: String(field || "") });
      }
    });
  });
  return events;
}

/* ------------------------------- Send -------------------------------- */

// Free-form text reply. Only valid inside the 24-hour customer service
// window; the caller checks the window. Returns { id } or { error }.
async function sendText(to, text) {
  const s = status();
  if (!s.canSend) return { error: "sending_disabled", reason: s.sendBlockedReason };
  const c = env();
  let res;
  try {
    res = await transport("https://graph.facebook.com/" + c.graphVersion + "/" + encodeURIComponent(c.phoneNumberId) + "/messages", {
      method: "POST",
      headers: { Authorization: "Bearer " + c.accessToken, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: digits(to), type: "text", text: { preview_url: false, body: String(text).slice(0, 4096) } }),
    });
  } catch (err) {
    return { error: "network_error" };
  }
  let data = {};
  try {
    data = await res.json();
  } catch (err) {
    data = {};
  }
  if (!res.ok) {
    const e = (data && data.error) || {};
    // Only the code and Meta's short title; never the token or the body.
    return { error: "graph_error", status: res.status, code: e.code || null, title: String(e.message || "").slice(0, 200) };
  }
  const id = data.messages && data.messages[0] && data.messages[0].id;
  return id ? { id: String(id) } : { error: "graph_no_id" };
}

// Coexistence, once per onboarding and within 24 hours of it: asks Meta
// to send the app's contacts ("smb_app_state_sync") or its chat history
// ("history") to the webhook. Same guards as sending.
async function requestSync(syncType) {
  if (["smb_app_state_sync", "history"].indexOf(syncType) === -1) return { error: "invalid_sync_type" };
  const s = status();
  if (!s.syncAvailable) return { error: "sync_unavailable" };
  const c = env();
  let res;
  try {
    res = await transport("https://graph.facebook.com/" + c.graphVersion + "/" + encodeURIComponent(c.phoneNumberId) + "/smb_app_data", {
      method: "POST",
      headers: { Authorization: "Bearer " + c.accessToken, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", sync_type: syncType }),
    });
  } catch (err) {
    return { error: "network_error" };
  }
  let data = {};
  try {
    data = await res.json();
  } catch (err) {
    data = {};
  }
  if (!res.ok) {
    const e = (data && data.error) || {};
    return { error: "graph_error", status: res.status, code: e.code || null, title: String(e.message || "").slice(0, 200) };
  }
  return { ok: true, requestId: data.request_id ? String(data.request_id) : null };
}

module.exports = {
  TYPE_LABELS,
  requestSync,
  isOwnNumber,
  phoneNumberId: () => env().phoneNumberId,
  setTransport,
  status,
  verifySubscription,
  verifySignature,
  signatureFor,
  parseWebhook,
  normalizeContent,
  sendText,
  digits,
};
