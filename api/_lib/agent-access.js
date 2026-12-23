"use strict";

/* ====================================================================
   Agent Office — access for the nightly diagnosis.

   Every night a scheduled Claude task, on the owner's own plan, does the
   pending diagnoses and saves them. It signs in with a key that can do
   two things only:
     GET  /api/admin/agents   the pending diagnoses, with their text
     POST /api/admin/agents   save the result of one that is still pending
   It reaches nothing else in the CRM, can't replace a saved result and
   can't mark work as reviewed.

   Rules
     - Only an owner creates the key. It is shown once and stored only as
       a SHA-256 hash. Creating another one replaces it.
     - Revoking it, or disabling or demoting its owner, ends it at once.
     - Separate per database: a Preview key does not work in Production.

   Key
     agents:access   { hash, by, createdAt, lastUsedAt }
   ==================================================================== */

const crypto = require("crypto");
const store = require("./store");
const integrations = require("./integrations");
const agents = require("./agents");
const tasks = require("./agent-tasks");

const KEY = "agents:access";
const PER_RUN = 10;
// How the CRM names this work, and what it may read to prepare it.
const NIGHTLY = { username: "Claude", role: "manager" };

const sha = (v) => crypto.createHash("sha256").update(v).digest();

async function read() {
  const raw = await store.cmd(["get", KEY]);
  return raw ? JSON.parse(raw) : null;
}

async function status() {
  const a = await read();
  return a ? { active: true, by: a.by, createdAt: a.createdAt, lastUsedAt: a.lastUsedAt } : { active: false };
}

async function create(by) {
  const key = "mga_" + crypto.randomBytes(32).toString("base64url");
  await store.cmd(["set", KEY, JSON.stringify({ hash: sha(key).toString("hex"), by, createdAt: new Date().toISOString(), lastUsedAt: null })]);
  await integrations.audit(by, "claude", "access_created");
  return { key };
}

async function revoke(by) {
  await store.cmd(["del", KEY]);
  await integrations.audit(by, "claude", "access_revoked");
  return { revoked: true };
}

const presented = (req) => /^Bearer\s+(mga_[A-Za-z0-9_-]{43})$/.exec(String((req.headers && req.headers.authorization) || "").trim());

async function authenticate(req) {
  const m = presented(req);
  const access = m && (await read());
  if (!access || !crypto.timingSafeEqual(sha(m[1]), Buffer.from(access.hash, "hex"))) return false;
  const owner = await store.getUser(access.by);
  if (!owner || owner.disabled || owner.role !== "owner") return false;
  access.lastUsedAt = new Date().toISOString();
  // XX: a key revoked in this instant does not come back.
  await store.cmd(["set", KEY, JSON.stringify(access), "XX"]);
  return true;
}

async function pending() {
  const [record, work] = await Promise.all([agents.read("business"), tasks.pendingDiagnoses(NIGHTLY, PER_RUN)]);
  return Object.assign({ prompt: record.prompt.text }, work);
}

async function save(input) {
  const id = String(input.task || "");
  if (!/^business-/.test(id)) return { error: "task_not_found" };
  const r = await tasks.update(NIGHTLY, id, { action: "result", text: input.text, version: input.version, onlyPending: true });
  return r.error ? r : { saved: true, task: r.task.id, status: r.task.status };
}

module.exports = { status, create, revoke, presented, authenticate, pending, save };
