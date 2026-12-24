"use strict";

/* ====================================================================
   /api/admin/me — the signed-in staff member's own account.

   GET    username, role, profile (displayName, email, avatar), the store
          label, and for owner/manager which integrations are configured
          (booleans only: never a key, token or address). The panel calls
          it on every load, so it also renews the session.
   PATCH  { nightMode: { on, intensity 0-100 } }  the caller's own
          display preference, stored on their account
   PATCH  { displayName?, email?, avatar? }  edits only the caller's own
          profile. avatar is a small data:image URL (the browser resizes
          it to 160 px before upload) or null to remove it. Username,
          role and password are not editable here (passwords go through
          /api/admin/change-password; roles through /api/admin/users).
   ==================================================================== */

const auth = require("../_lib/auth");
const fin = require("../_lib/finance");
const store = require("../_lib/store");

const AVATAR_MAX_CHARS = 90000; // ~65 KB image
const AVATAR_PATTERN = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const EMAIL_PATTERN = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,190}\.[a-z]{2,}$/i;

// Display preferences of the account (e.g. Modo nocturno).
function prefsOf(user) {
  const n = (user && user.prefs && user.prefs.nightMode) || {};
  return { nightMode: { on: n.on === true, intensity: typeof n.intensity === "number" ? n.intensity : 100 } };
}

function profileOf(user) {
  return {
    displayName: (user && user.displayName) || "",
    email: (user && user.email) || "",
    avatar: (user && user.avatar) || null,
  };
}

// The webhook's signing key normally lives in Redis (written by
// /api/admin/connect-calendly), not in a Vercel env var, so both places
// count, the same way api/calendly-webhook.js reads it. Only a boolean
// leaves this function; the key itself is never returned.
async function integrations() {
  let calendlyWebhook = Boolean(process.env.CALENDLY_WEBHOOK_SIGNING_KEY);
  if (!calendlyWebhook && store.isConfigured()) {
    try {
      calendlyWebhook = Boolean(await store.getCalendlyWebhookSigningKey());
    } catch (e) {
      calendlyWebhook = false;
    }
  }
  return {
    calendlyApi: Boolean(process.env.CALENDLY_API_TOKEN),
    calendlyWebhook,
    leadEmail: Boolean(process.env.RESEND_API_KEY && process.env.LEAD_NOTIFY_EMAIL),
  };
}

function parseBody(req) {
  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch (e) {
      body = {};
    }
  }
  return body || {};
}

module.exports = async (req, res) => {
  if (req.method !== "GET" && req.method !== "PATCH") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  const session = await auth.requireRole(req, res, ["owner", "manager", "sales"]);
  if (!session) return;
  const user = await store.getUser(session.username);

  if (req.method === "GET") {
    const out = { username: session.username, role: session.role, profile: profileOf(user), prefs: prefsOf(user), store: store.describe() };
    if (session.role !== "sales") out.integrations = await integrations();
    // Which parts of Finanzas this account may open (booleans only).
    const f = fin.access(user);
    out.finance = { any: !!f.any, owner: !!f.owner, ver: !!f.ver, gastos: !!f.gastos, ingresos: !!f.ingresos, proyecciones: !!f.proyecciones, planificar: !!f.planificar };
    await auth.renewSession(req, res);
    res.status(200).json(out);
    return;
  }

  if (!user) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  const body = parseBody(req);
  if (body.nightMode !== undefined) {
    const n = body.nightMode || {};
    const intensity = Number(n.intensity);
    if (typeof n.on !== "boolean" || !Number.isInteger(intensity) || intensity < 0 || intensity > 100) {
      return res.status(400).json({ error: "invalid_preference" });
    }
    user.prefs = Object.assign({}, user.prefs || {}, { nightMode: { on: n.on, intensity } });
    await store.saveUser(user.username, user);
    res.status(200).json({ prefs: prefsOf(user) });
    return;
  }
  if (body.displayName !== undefined) {
    if (typeof body.displayName !== "string") return res.status(400).json({ error: "invalid_name" });
    user.displayName = body.displayName.replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 80);
  }
  if (body.email !== undefined) {
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    if (email && (email.length > 254 || !EMAIL_PATTERN.test(email))) return res.status(400).json({ error: "invalid_email" });
    user.email = email;
  }
  if (body.avatar !== undefined) {
    if (body.avatar === null || body.avatar === "") user.avatar = null;
    else if (typeof body.avatar !== "string" || body.avatar.length > AVATAR_MAX_CHARS || !AVATAR_PATTERN.test(body.avatar)) {
      return res.status(400).json({ error: "invalid_avatar" });
    } else user.avatar = body.avatar;
  }
  user.updatedAt = new Date().toISOString();
  await store.saveUser(user.username, user);
  res.status(200).json({ profile: profileOf(user) });
};
