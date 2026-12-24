"use strict";

/* ====================================================================
   Persistent store for booking idempotency, rate limiting, and secure
   lead storage — backed by Upstash Redis's REST API (plain fetch, no
   SDK/build step). Works with either:
     - Vercel KV (Storage tab → Create Database → KV) which auto-injects
       KV_REST_API_URL / KV_REST_API_TOKEN into the project, or
     - A standalone Upstash Redis database (UPSTASH_REDIS_REST_URL /
       UPSTASH_REDIS_REST_TOKEN), which is what Vercel KV itself runs on.

   Without either configured, every function here degrades to a no-op
   (idempotency/rate-limit checks pass open, lead storage is skipped)
   rather than breaking the booking flow — but that means NONE of the
   protections requirement #4 asked for are actually active. This is
   flagged clearly in CONFIGURATION.md: provisioning one of these is a
   required step, not optional hardening, for production use.
   ==================================================================== */

/* Preview isolation. Preview and Production used to share one Redis
   database, because the integration's KV_* variables are set for both.
   Every deployment that is not Production (VERCEL_ENV "preview" or
   "development") now reads ONLY the DATA_MARTIN_GROW_-prefixed
   variables of the separate "martin-grow-preview" Upstash database
   (PREVIEW_ accepted too), and never falls back to the unprefixed
   (Production) ones. Production reads ONLY the unprefixed ones, so the
   preview database's variables existing in Production changes nothing. With no Preview database connected,
   the store is simply "not configured" there and every feature degrades
   the same way it does with no store at all — a preview can never read
   or write real leads, clients or accounts. Local runs with no
   VERCEL_ENV (tests, scripts) are treated as non-production too. */
function isProduction() {
  return process.env.VERCEL_ENV === "production";
}

function base() {
  const env = process.env;
  const url = isProduction()
    ? env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL
    : env.DATA_MARTIN_GROW_KV_REST_API_URL || env.PREVIEW_KV_REST_API_URL;
  const token = isProduction()
    ? env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN
    : env.DATA_MARTIN_GROW_KV_REST_API_TOKEN || env.PREVIEW_KV_REST_API_TOKEN;
  return url && token ? { url: url.replace(/\/+$/, ""), token } : null;
}

// Non-secret description of which database this deployment uses, for
// the isolation check (api/admin/me.js). The host is not a credential;
// the token is never returned.
function describe() {
  const b = base();
  let host = null;
  if (b) {
    try {
      host = new URL(b.url).host;
    } catch (err) {
      host = "invalid_url";
    }
  }
  return { environment: process.env.VERCEL_ENV || "local", database: isProduction() ? "production" : "preview", configured: Boolean(b), host };
}

function isConfigured() {
  return Boolean(base());
}

async function cmd(parts) {
  const b = base();
  if (!b) throw new Error("store_not_configured");
  // Command goes in the JSON body (Upstash REST: POST [cmd, ...args]).
  // Putting values in the URL path breaks once a project record grows
  // past the URL/header size limit, and the save fails.
  const res = await fetch(b.url, {
    method: "POST",
    headers: { Authorization: "Bearer " + b.token, "Content-Type": "application/json" },
    body: JSON.stringify(parts.map((p) => String(p))),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error("store_error: " + res.status + " " + text);
  }
  const data = await res.json();
  return data.result;
}

// Reserves `key` exactly once for `ttlSeconds`. Returns true the first
// time (caller should proceed), false on every subsequent call while
// the key is still reserved (caller should treat it as a duplicate).
async function reserveOnce(key, ttlSeconds) {
  const result = await cmd(["set", key, "1", "NX", "EX", String(ttlSeconds)]);
  return result === "OK";
}

// Idempotent-response cache: stores the JSON result of a request under
// its idempotency key, so a retry with the same key gets back the
// exact same outcome instead of re-running the booking logic (and
// instead of a bare duplicate rejection with no useful response body).
async function getIdempotentResult(key) {
  const result = await cmd(["get", "idem:" + key]);
  return result ? JSON.parse(result) : null;
}
async function setIdempotentResult(key, value, ttlSeconds) {
  await cmd(["set", "idem:" + key, JSON.stringify(value), "EX", String(ttlSeconds)]);
}

// Fixed-window rate limit: increments bucketKey, setting its expiry
// only on the first increment of the window. Returns the new count —
// caller compares against its own limit.
async function incrementRateLimit(bucketKey, windowSeconds) {
  const count = await cmd(["incr", "rl:" + bucketKey]);
  if (count === 1) {
    await cmd(["expire", "rl:" + bucketKey, String(windowSeconds)]);
  }
  return count;
}

// Secure lead record with an explicit retention window (default 400
// days) — the authoritative, access-controlled copy of a lead; the
// Sheets row and notification email are convenience views of the same
// data, not the system of record.
async function saveLead(id, lead, ttlDays) {
  const ttlSeconds = Math.max(1, Math.round((ttlDays || 400) * 86400));
  await cmd(["set", "lead:" + id, JSON.stringify(lead), "EX", String(ttlSeconds)]);
}

// Reads back a previously saved lead by id — used to amend a lead
// record (e.g. once Calendly confirms the appointment) instead of
// creating a second, duplicate record for the same application.
async function getLead(id) {
  const result = await cmd(["get", "lead:" + id]);
  return result ? JSON.parse(result) : null;
}

/* ====================================================================
   Lead index + admin dashboard support. A sorted set keyed by receipt
   time lets the admin list/paginate leads without a Redis SCAN (which
   Upstash's REST API doesn't expose safely for this), and a separate
   set of confirmed-lead ids keeps the "scheduled" metric O(1) instead
   of requiring every lead body to be fetched just to count them.
   ==================================================================== */

async function addLeadToIndex(id, timestampMs) {
  await cmd(["zadd", "leads:index", String(timestampMs), id]);
}

async function countLeads() {
  return Number((await cmd(["zcard", "leads:index"])) || 0);
}

async function countLeadsSince(timestampMs) {
  return Number((await cmd(["zcount", "leads:index", String(timestampMs), "+inf"])) || 0);
}

// Newest-first page of lead ids.
async function listLeadIds(offset, count) {
  if (count <= 0) return [];
  const result = await cmd(["zrevrange", "leads:index", String(offset), String(offset + count - 1)]);
  return result || [];
}

async function getLeadsByIds(ids) {
  const leads = await Promise.all(ids.map((id) => getLead(id)));
  return ids.map((id, i) => (leads[i] ? Object.assign({ id }, leads[i]) : null)).filter(Boolean);
}

async function markLeadConfirmed(id) {
  await cmd(["sadd", "leads:confirmed", id]);
}

async function unmarkLeadConfirmed(id) {
  await cmd(["srem", "leads:confirmed", id]);
}

async function countConfirmedLeads() {
  return Number((await cmd(["scard", "leads:confirmed"])) || 0);
}

/* ====================================================================
   Admin accounts + sessions — same Redis, separate key namespace
   (admin:*) from lead data. Session deletion is immediate/complete
   logout (no JWT-style unrevokable tokens).
   ==================================================================== */

async function getUser(username) {
  const result = await cmd(["get", "admin:user:" + username.toLowerCase()]);
  return result ? JSON.parse(result) : null;
}

async function saveUser(username, user) {
  await cmd(["set", "admin:user:" + username.toLowerCase(), JSON.stringify(user)]);
  await cmd(["sadd", "admin:users", username.toLowerCase()]);
}

async function listUsers() {
  const usernames = await cmd(["smembers", "admin:users"]);
  if (!usernames || !usernames.length) return [];
  const users = await Promise.all(usernames.map((u) => getUser(u)));
  return users.filter(Boolean);
}

async function ownerExists() {
  return (await cmd(["get", "admin:owner_created"])) === "1";
}

async function markOwnerCreated() {
  await cmd(["set", "admin:owner_created", "1"]);
}

async function createSession(token, data, ttlSeconds) {
  await cmd(["set", "admin:session:" + token, JSON.stringify(data), "EX", String(ttlSeconds)]);
}

async function getSession(token) {
  const result = await cmd(["get", "admin:session:" + token]);
  return result ? JSON.parse(result) : null;
}

// Resolves to true only if the session still exists.
async function extendSession(token, ttlSeconds) {
  return Number(await cmd(["expire", "admin:session:" + token, String(ttlSeconds)])) === 1;
}

async function deleteSession(token) {
  await cmd(["del", "admin:session:" + token]);
}

// Calendly webhook signing key — stored in Redis rather than a Vercel
// env var, so registering it never needs the Vercel CLI (and so it
// works even when CALENDLY_API_TOKEN is a Vercel "Sensitive" variable,
// which is readable by a running function but not exportable/pullable
// by the CLI). See api/admin/connect-calendly.js.
async function getCalendlyWebhookSigningKey() {
  return cmd(["get", "calendly:webhook_signing_key"]);
}

async function setCalendlyWebhookSigningKey(key) {
  await cmd(["set", "calendly:webhook_signing_key", key]);
}

/* ====================================================================
   Client portal — separate key namespace (client:* / project:*) from
   both leads and admin accounts, so a client session/account can never
   collide with admin:* keys even by accident. One JSON blob per
   project (same flat style as lead:<id>) — no separate milestones
   table, matching the existing "simple record" pattern.
   ==================================================================== */

async function getProject(clientId) {
  const result = await cmd(["get", "project:" + clientId]);
  return result ? JSON.parse(result) : null;
}

async function saveProject(clientId, project) {
  await cmd(["set", "project:" + clientId, JSON.stringify(project)]);
}

// Removes a project record and its index entries. Callers must make
// sure no client account still points at it (see api/admin/project.js).
async function deleteProject(clientId) {
  await cmd(["del", "project:" + clientId]);
  await cmd(["srem", "projects:index", clientId]);
  await cmd(["del", "project:" + clientId + ":accounts"]);
}

async function addClientIdToIndex(clientId) {
  await cmd(["sadd", "projects:index", clientId]);
}

async function listClientIds() {
  return (await cmd(["smembers", "projects:index"])) || [];
}

async function getClientUser(username) {
  const result = await cmd(["get", "client:user:" + username.toLowerCase()]);
  return result ? JSON.parse(result) : null;
}

async function saveClientUser(username, user) {
  await cmd(["set", "client:user:" + username.toLowerCase(), JSON.stringify(user)]);
}

async function addClientAccountToProject(clientId, username) {
  await cmd(["sadd", "project:" + clientId + ":accounts", username.toLowerCase()]);
}

async function listClientAccountsForProject(clientId) {
  return (await cmd(["smembers", "project:" + clientId + ":accounts"])) || [];
}

async function createClientSession(token, data, ttlSeconds) {
  await cmd(["set", "client:session:" + token, JSON.stringify(data), "EX", String(ttlSeconds)]);
}

async function getClientSession(token) {
  const result = await cmd(["get", "client:session:" + token]);
  return result ? JSON.parse(result) : null;
}

async function deleteClientSession(token) {
  await cmd(["del", "client:session:" + token]);
}

module.exports = {
  cmd,
  isConfigured,
  isProduction,
  describe,
  reserveOnce,
  getIdempotentResult,
  setIdempotentResult,
  incrementRateLimit,
  saveLead,
  getLead,
  addLeadToIndex,
  countLeads,
  countLeadsSince,
  listLeadIds,
  getLeadsByIds,
  markLeadConfirmed,
  unmarkLeadConfirmed,
  countConfirmedLeads,
  getUser,
  saveUser,
  listUsers,
  ownerExists,
  markOwnerCreated,
  createSession,
  getSession,
  extendSession,
  deleteSession,
  getCalendlyWebhookSigningKey,
  setCalendlyWebhookSigningKey,
  getProject,
  saveProject,
  deleteProject,
  addClientIdToIndex,
  listClientIds,
  getClientUser,
  saveClientUser,
  addClientAccountToProject,
  listClientAccountsForProject,
  createClientSession,
  getClientSession,
  deleteClientSession,
};
