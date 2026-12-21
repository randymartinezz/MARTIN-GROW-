"use strict";

/* ====================================================================
   In-app notification center + standards-based Web Push (VAPID).

   Keys
     notif:list:<user>             list, newest first, capped
     notif:read:<user>             set of read ids; notif:readall:<user> = time
     notif:seen:<user>:<key>       dedupe marker (30 days): the same event
                                   never notifies the same person twice
     notif:prefs:<user>            {preview: bool}  message text in push
     push:subs:<user>              set of subscription hashes
     push:sub:<user>:<hash>        subscription JSON {endpoint, keys}

   Web Push needs VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT
   (mailto: or https:). Without them the center still works and push is
   reported as "not configured". On iPhone/iPad, push works only from the
   panel added to the Home Screen (iOS/iPadOS 16.4+), after the person taps
   "Activar notificaciones".
   ==================================================================== */

const crypto = require("crypto");
const store = require("./store");

const LIST_CAP = 200;
const DEDUPE_SECONDS = 30 * 24 * 3600;
const MAX_SUBS = 10;
const USERNAME = /^[a-z0-9._-]{1,64}$/;

let pushSender = null; // tests inject; default is web-push

function setPushSender(fn) {
  pushSender = fn;
}

function cmd(parts) {
  return store.cmd(parts);
}

// Environment values as pasted: surrounding spaces, line breaks and quotes
// are removed (a common copy/paste problem in the Vercel dashboard).
function envValue(name) {
  return String(process.env[name] || "").trim().replace(/^["']|["']$/g, "").trim();
}

function b64urlBytes(v) {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(v)) return null;
  return Buffer.from(v.replace(/=+$/, ""), "base64url");
}

// Checks the VAPID settings without ever returning a key. problems lists
// short codes; keyId is a non-secret fingerprint of the public key, used
// to tell whether a device subscribed with the current key.
function vapidCheck() {
  const pub = envValue("VAPID_PUBLIC_KEY");
  const priv = envValue("VAPID_PRIVATE_KEY");
  const subject = envValue("VAPID_SUBJECT");
  const problems = [];
  const pubBytes = pub ? b64urlBytes(pub) : null;
  const privBytes = priv ? b64urlBytes(priv) : null;
  if (!pub) problems.push("public_key_missing");
  else if (!pubBytes || pubBytes.length !== 65 || pubBytes[0] !== 4) problems.push("public_key_format");
  if (!priv) problems.push("private_key_missing");
  else if (!privBytes || privBytes.length !== 32) problems.push("private_key_format");
  if (!subject) problems.push("subject_missing");
  else if (!/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/.test(subject) && !/^https:\/\/[^\s]+$/.test(subject)) problems.push("subject_format");
  if (!problems.length) {
    try {
      const ecdh = crypto.createECDH("prime256v1");
      ecdh.setPrivateKey(privBytes);
      if (!ecdh.getPublicKey().equals(pubBytes)) problems.push("keys_do_not_match");
    } catch (err) {
      problems.push("private_key_format");
    }
  }
  const keyId = pubBytes ? crypto.createHash("sha256").update(pubBytes).digest("hex").slice(0, 8) : null;
  return { ok: problems.length === 0, problems, keyId, publicKey: problems.length ? null : pub, privateKey: priv, subject };
}

function vapid() {
  return vapidCheck();
}

function pushConfig() {
  const v = vapidCheck();
  return { configured: v.ok, publicKey: v.publicKey, keyId: v.keyId, problems: v.problems };
}

async function getPrefs(username) {
  const raw = await cmd(["get", "notif:prefs:" + username]);
  const p = raw ? JSON.parse(raw) : {};
  return { preview: p.preview === true };
}

async function setPrefs(username, prefs) {
  const p = { preview: prefs && prefs.preview === true };
  await cmd(["set", "notif:prefs:" + username, JSON.stringify(p)]);
  return p;
}

/* ------------------------------- Push -------------------------------- */

function subHash(endpoint) {
  return crypto.createHash("sha256").update(endpoint).digest("hex").slice(0, 32);
}

function validSubscription(sub) {
  if (!sub || typeof sub !== "object") return null;
  let u;
  try {
    u = new URL(String(sub.endpoint || ""));
  } catch (err) {
    return null;
  }
  if (u.protocol !== "https:") return null;
  const keys = sub.keys || {};
  if (typeof keys.p256dh !== "string" || typeof keys.auth !== "string") return null;
  if (keys.p256dh.length > 200 || keys.auth.length > 100) return null;
  return { endpoint: u.toString(), keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

async function subscribe(username, sub, userAgent) {
  const s = validSubscription(sub);
  if (!s) return { error: "invalid_subscription" };
  const ids = (await cmd(["smembers", "push:subs:" + username])) || [];
  const h = subHash(s.endpoint);
  if (ids.indexOf(h) === -1 && ids.length >= MAX_SUBS) return { error: "too_many_devices" };
  await cmd(["set", "push:sub:" + username + ":" + h, JSON.stringify(Object.assign(s, { ua: String(userAgent || "").slice(0, 160), at: new Date().toISOString(), keyId: vapidCheck().keyId }))]);
  await cmd(["sadd", "push:subs:" + username, h]);
  return { ok: true, id: h };
}

async function unsubscribe(username, endpoint) {
  if (typeof endpoint !== "string" || !endpoint) return { error: "invalid_subscription" };
  const h = subHash(endpoint);
  await cmd(["del", "push:sub:" + username + ":" + h]);
  await cmd(["srem", "push:subs:" + username, h]);
  return { ok: true };
}

async function listSubscriptions(username) {
  const ids = (await cmd(["smembers", "push:subs:" + username])) || [];
  const subs = await Promise.all(ids.map(async (h) => {
    const raw = await cmd(["get", "push:sub:" + username + ":" + h]);
    return raw ? Object.assign(JSON.parse(raw), { id: h }) : null;
  }));
  return subs.filter(Boolean);
}

// web-push 4 is an ES module. A dynamic import loads it from this CommonJS
// file on every Node version Vercel runs; require() fails on older ones.
let webPushModule = null;
async function loadWebPush() {
  if (!webPushModule) {
    const mod = await import("web-push");
    webPushModule = mod.sendNotification ? mod : mod.default;
  }
  return webPushModule;
}

async function defaultSender(sub, payload, options) {
  const webpush = await loadWebPush();
  return webpush.sendNotification(sub, payload, options);
}

// Push service answer -> short, non-sensitive category.
function categorize(err) {
  const status = err && err.statusCode ? Number(err.statusCode) : null;
  if (!status) {
    const msg = String((err && err.message) || "");
    if (err && (err.code === "ERR_REQUIRE_ESM" || /Cannot find module|import/.test(msg))) return { status, category: "library_not_loaded" };
    if (/vapid|subject|private key|public key/i.test(msg)) return { status, category: "vapid_rejected_locally" };
    if (err && /ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ECONNREFUSED/.test(String(err.code || msg))) return { status, category: "network_error" };
    return { status, category: "send_error" };
  }
  if (status === 404 || status === 410) return { status, category: "subscription_expired" };
  if (status === 401 || status === 403) return { status, category: "vapid_rejected" };
  if (status === 400) return { status, category: "bad_request" };
  if (status === 413) return { status, category: "payload_too_large" };
  if (status === 429) return { status, category: "rate_limited" };
  if (status >= 500) return { status, category: "push_service_unavailable" };
  return { status, category: "push_service_error" };
}

// Short reason from the push service, with anything that looks like a URL
// or a token removed.
function safeReason(err) {
  const raw = String((err && (err.body || err.message)) || "");
  return raw.replace(/https?:\/\/\S+/g, "[url]").replace(/[A-Za-z0-9_-]{24,}/g, "[…]").replace(/\s+/g, " ").trim().slice(0, 140);
}

function browserName(ua) {
  ua = String(ua || "");
  if (/Edg\//.test(ua)) return "Edge";
  if (/Chrome\//.test(ua)) return "Chrome";
  if (/Firefox\//.test(ua)) return "Firefox";
  if (/Safari\//.test(ua)) return "Safari";
  return "Navegador";
}

// Sends to every device of one user. Expired subscriptions (404/410) and
// subscriptions made with a previous VAPID key are removed. Returns
// { configured, sent, failed, removed, results } — results hold only the
// push service host, status and category per device, never the endpoint.
async function pushToUser(username, message) {
  const v = vapidCheck();
  if (!v.ok) return { configured: false, problems: v.problems, sent: 0, failed: 0, removed: 0, results: [] };
  const subs = await listSubscriptions(username);
  const send = pushSender || defaultSender;
  let sent = 0;
  let failed = 0;
  let removed = 0;
  const results = [];
  // Push services cap payloads at 4 KB: shorten the text, never the JSON.
  const payload = JSON.stringify(Object.assign({}, message, {
    title: String(message.title || "").slice(0, 120),
    body: String(message.body || "").slice(0, 600),
  }));
  const drop = async (s) => {
    await cmd(["del", "push:sub:" + username + ":" + s.id]);
    await cmd(["srem", "push:subs:" + username, s.id]);
    removed++;
  };
  for (const s of subs) {
    let host = "";
    try {
      host = new URL(s.endpoint).host;
    } catch (err) {
      host = "";
    }
    const device = browserName(s.ua);
    if (s.keyId && v.keyId && s.keyId !== v.keyId) {
      await drop(s);
      results.push({ device, host, status: null, category: "subscribed_with_old_key" });
      continue;
    }
    try {
      await send({ endpoint: s.endpoint, keys: s.keys }, payload, {
        TTL: 24 * 3600,
        urgency: "high",
        topic: message.tag ? String(message.tag).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) : undefined,
        vapidDetails: { subject: v.subject, publicKey: v.publicKey, privateKey: v.privateKey },
      });
      sent++;
      results.push({ device, host, status: 201, category: "sent" });
    } catch (err) {
      const c = categorize(err);
      if (c.category === "subscription_expired") await drop(s);
      else failed++;
      const entry = { device, host, status: c.status, category: c.category, reason: safeReason(err) };
      results.push(entry);
      console.error("push_failed", JSON.stringify({ user: username, device, host, status: c.status, category: c.category, reason: entry.reason }));
    }
  }
  return { configured: true, keyId: v.keyId, sent, failed, removed, results };
}

/* ------------------------------ Center ------------------------------- */

// fields: type, key (dedupe), title, body, preview (message text, only
// pushed when the user allows previews), url, convId, prospectId
async function notify(username, fields) {
  if (!USERNAME.test(username || "")) return { skipped: "invalid_user" };
  const key = String(fields.key || "").slice(0, 200);
  if (key) {
    const first = await cmd(["set", "notif:seen:" + username + ":" + key, "1", "NX", "EX", String(DEDUPE_SECONDS)]);
    if (first !== "OK") return { duplicate: true };
  }
  const n = {
    id: "n-" + Date.now().toString(36) + "-" + crypto.randomBytes(3).toString("hex"),
    type: String(fields.type || "info"),
    title: String(fields.title || "").slice(0, 120),
    body: String(fields.body || "").slice(0, 200),
    preview: fields.preview ? String(fields.preview).slice(0, 140) : "",
    url: typeof fields.url === "string" && fields.url.startsWith("/admin/") ? fields.url : "/admin/",
    convId: fields.convId || null,
    prospectId: fields.prospectId || null,
    at: new Date().toISOString(),
    read: false,
  };
  await cmd(["lpush", "notif:list:" + username, JSON.stringify(n)]);
  await cmd(["ltrim", "notif:list:" + username, "0", String(LIST_CAP - 1)]);
  const prefs = await getPrefs(username);
  let push = { configured: false, sent: 0 };
  try {
    push = await pushToUser(username, {
      title: n.title,
      body: prefs.preview && n.preview ? n.preview : n.body,
      url: n.url,
      id: n.id,
      tag: n.convId || n.id,
    });
  } catch (err) {
    console.error("push_error", JSON.stringify({ user: username }));
  }
  return { notification: n, push };
}

async function list(username, limit) {
  const raw = (await cmd(["lrange", "notif:list:" + username, "0", String((limit || 50) - 1)])) || [];
  const readUpTo = await cmd(["get", "notif:readall:" + username]);
  const readIds = new Set((await cmd(["smembers", "notif:read:" + username])) || []);
  const items = raw.map((r) => JSON.parse(r)).map((n) => Object.assign(n, { read: readIds.has(n.id) || Boolean(readUpTo && n.at <= readUpTo) }));
  return { items, unread: items.filter((n) => !n.read).length };
}

async function markRead(username, ids) {
  if (ids === "all") {
    await cmd(["set", "notif:readall:" + username, new Date().toISOString()]);
    await cmd(["del", "notif:read:" + username]);
  } else if (Array.isArray(ids)) {
    for (const id of ids.slice(0, 100)) if (/^n-[a-z0-9-]{1,40}$/.test(String(id))) await cmd(["sadd", "notif:read:" + username, String(id)]);
  }
  return list(username);
}

module.exports = {
  setPushSender,
  vapidCheck,
  categorize,
  pushConfig,
  getPrefs,
  setPrefs,
  subscribe,
  unsubscribe,
  listSubscriptions,
  pushToUser,
  notify,
  list,
  markRead,
};
