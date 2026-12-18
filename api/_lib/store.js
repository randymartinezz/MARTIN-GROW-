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

function base() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/+$/, ""), token } : null;
}

function isConfigured() {
  return Boolean(base());
}

async function cmd(parts) {
  const b = base();
  if (!b) throw new Error("store_not_configured");
  const path = parts.map((p) => encodeURIComponent(String(p))).join("/");
  const res = await fetch(b.url + "/" + path, {
    headers: { Authorization: "Bearer " + b.token },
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

module.exports = {
  isConfigured,
  reserveOnce,
  getIdempotentResult,
  setIdempotentResult,
  incrementRateLimit,
  saveLead,
  getLead,
};
