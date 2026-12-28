"use strict";

/* ====================================================================
   Agent Office — master prompts and operational notes of the internal
   agents. The agents run on their own platforms (ChatGPT, Claude); the
   CRM keeps their prompts and does not run them, except the CFO, which
   works in Finanzas (cfo.js). Their work queue is in
   agent-tasks.js.

   Keys (additive, own namespace)
     agents:<key>           { rev, prompt, draft, notes } (see blank)
     agents:<key>:history   list, newest first: replaced prompt versions

   An agent is configured only once somebody publishes a master prompt.
   A draft never replaces the published version. Randy's own first
   versions ship in agent-prompts.js; an agent without one is "pending".
   `rev` changes on every save, so two people editing at once can't
   overwrite each other without noticing.
   ==================================================================== */

const store = require("./store");
const FIRST = require("./agent-prompts");

const AGENTS = ["sales", "business", "content", "video", "cfo"];
const PROMPT_MAX = 60000;
const NOTES_MAX = 8000;
const HISTORY_CAP = 30;

const recordKey = (key) => "agents:" + key;
const historyKey = (key) => "agents:" + key + ":history";
const blank = () => ({ rev: 0, prompt: null, draft: null, notes: null });

async function read(key) {
  const raw = await store.cmd(["get", recordKey(key)]);
  const record = Object.assign(blank(), raw ? JSON.parse(raw) : null);
  record.prompt = record.prompt || FIRST[key] || null;
  return record;
}

// Drafts are only for the people who can edit them.
function view(key, record, canEdit) {
  const out = { key, rev: record.rev, status: record.prompt ? "ready" : "pending", prompt: record.prompt, notes: record.notes };
  if (canEdit) out.draft = record.draft;
  return out;
}

async function list(canEdit) {
  const records = await Promise.all(AGENTS.map(read));
  return AGENTS.map((key, i) => view(key, records[i], canEdit));
}

async function history(key) {
  return ((await store.cmd(["lrange", historyKey(key), "0", String(HISTORY_CAP - 1)])) || []).map((x) => JSON.parse(x));
}

// Line endings are unified; the rest of the text is kept as written.
function textOf(value) {
  return typeof value === "string" ? value.replace(/\r\n?/g, "\n") : null;
}

/* action: "publish" (new version), "draft", "discard_draft" or "notes". */
async function update(key, input, by) {
  const text = textOf(input.text);
  const needsText = input.action === "publish" || input.action === "draft";
  if (!needsText && input.action !== "notes" && input.action !== "discard_draft") return { error: "invalid_action" };
  if (needsText && (!text || !text.trim())) return { error: "empty_prompt" };
  if (needsText && text.length > PROMPT_MAX) return { error: "too_long" };
  if (input.action === "notes" && text === null) return { error: "invalid_notes" };
  if (input.action === "notes" && text.length > NOTES_MAX) return { error: "too_long" };

  // Two saves at the same instant would both pass the rev check.
  const lock = "agents:" + key + ":lock";
  if (!(await store.reserveOnce(lock, 10))) return { error: "version_conflict" };
  try {
    return await write(key, input, text, by);
  } finally {
    await store.cmd(["del", lock]);
  }
}

async function write(key, input, text, by) {
  const record = await read(key);
  if (Number(input.rev) !== record.rev) return { error: "version_conflict" };
  const at = Date.now();
  if (input.action === "publish") {
    if (record.prompt && record.prompt.text === text) return { error: "no_changes" };
    if (record.prompt) {
      await store.cmd(["lpush", historyKey(key), JSON.stringify(record.prompt)]);
      await store.cmd(["ltrim", historyKey(key), "0", String(HISTORY_CAP - 1)]);
    }
    record.prompt = { version: (record.prompt ? record.prompt.version : 0) + 1, text, at, by };
    record.draft = null;
  } else if (input.action === "draft") record.draft = { text, at, by };
  else if (input.action === "discard_draft") record.draft = null;
  else record.notes = text.trim() ? { text, at, by } : null;
  record.rev += 1;
  await store.cmd(["set", recordKey(key), JSON.stringify(record)]);
  return { agent: view(key, record, true) };
}

module.exports = { AGENTS, PROMPT_MAX, NOTES_MAX, read, list, history, update };
