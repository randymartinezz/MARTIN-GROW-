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

function vapid() {
  const e = process.env;
  const pub = e.VAPID_PUBLIC_KEY || "";
  const priv = e.VAPID_PRIVATE_KEY || "";
  const subject = e.VAPID_SUBJECT || "";
  const ok = Boolean(pub && priv && /^(mailto:|https:\/\/)/.test(subject));
  return { ok, publicKey: ok ? pub : null, privateKey: priv, subject };
}

function pushConfig() {
  const v = vapid();
  return { configured: v.ok, publicKey: v.publicKey };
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
  await cmd(["set", "push:sub:" + username + ":" + h, JSON.stringify(Object.assign(s, { ua: String(userAgent || "").slice(0, 160), at: new Date().toISOString() }))]);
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

async function defaultSender(sub, payload, options) {
  const webpush = require("web-push");
  return webpush.sendNotification(sub, payload, options);
}

// Sends to every device of one user. Expired subscriptions (404/410) are
// removed. Returns { sent, failed, removed, configured }.
async function pushToUser(username, message) {
  const v = vapid();
  if (!v.ok) return { configured: false, sent: 0, failed: 0, removed: 0 };
  const subs = await listSubscriptions(username);
  const send = pushSender || defaultSender;
  let sent = 0;
  let failed = 0;
  let removed = 0;
  // Push services cap payloads at 4 KB: shorten the text, never the JSON.
  const payload = JSON.stringify(Object.assign({}, message, {
    title: String(message.title || "").slice(0, 120),
    body: String(message.body || "").slice(0, 600),
  }));
  for (const s of subs) {
    try {
      await send({ endpoint: s.endpoint, keys: s.keys }, payload, {
        TTL: 24 * 3600,
        urgency: "high",
        topic: message.tag ? String(message.tag).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) : undefined,
        vapidDetails: { subject: v.subject, publicKey: v.publicKey, privateKey: v.privateKey },
      });
      sent++;
    } catch (err) {
      const code = err && err.statusCode;
      if (code === 404 || code === 410) {
        await cmd(["del", "push:sub:" + username + ":" + s.id]);
        await cmd(["srem", "push:subs:" + username, s.id]);
        removed++;
      } else {
        failed++;
        console.error("push_failed", JSON.stringify({ user: username, status: code || null }));
      }
    }
  }
  return { configured: true, sent, failed, removed };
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
