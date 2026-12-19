"use strict";

/* ====================================================================
   Growth CRM — Phase C: follow-up tasks. Deliberately simple: no
   automations, reminders or sequences — a task is a to-do with an owner
   and a due date, optionally tied to a contact and/or an opportunity.

   Keys
     crm:task:<id>               task JSON
     crm:tasks:open              zset of open task ids, score = due date
                                 (ms, end of day UTC-agnostic: YYYY-MM-DD
                                 parsed at 00:00Z; no due date = far future)
     crm:tasks:done              zset of completed task ids, score = completed ms
     crm:contact:<id>:tasks      set of a contact's task ids
   ==================================================================== */

const store = require("./store");
const crm = require("./crm");

const ID_PATTERN = /^[a-z0-9-]{1,64}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const NO_DUE_SCORE = 32503680000000; // year 3000
const DONE_LIST_CAP = 200;

function cmd(parts) {
  return store.cmd(parts);
}

function genId() {
  return "t-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
}

function dueScore(due) {
  return due ? Date.parse(due + "T00:00:00Z") : NO_DUE_SCORE;
}

function cleanText(v, max, multiline) {
  if (typeof v !== "string") return null;
  const s = v.slice(0, max);
  return (multiline ? s : s.replace(/[\r\n]+/g, " ")).trim();
}

function parseDate(v) {
  if (v === null || v === "" || v === undefined) return { ok: true, value: null };
  return typeof v === "string" && DATE.test(v) && !isNaN(Date.parse(v + "T00:00:00Z")) ? { ok: true, value: v } : { ok: false };
}

async function getTask(id) {
  if (!ID_PATTERN.test(id || "")) return null;
  const raw = await cmd(["get", "crm:task:" + id]);
  return raw ? JSON.parse(raw) : null;
}

async function saveTask(task) {
  await cmd(["set", "crm:task:" + task.id, JSON.stringify(task)]);
  if (task.status === "open") {
    await cmd(["zadd", "crm:tasks:open", String(dueScore(task.dueDate)), task.id]);
    await cmd(["zrem", "crm:tasks:done", task.id]);
  } else {
    await cmd(["zrem", "crm:tasks:open", task.id]);
    await cmd(["zadd", "crm:tasks:done", String(Date.parse(task.completedAt) || Date.now()), task.id]);
  }
}

// fields: title (required), notes, owner, dueDate, contactId, oppId
async function createTask(fields, by) {
  const title = cleanText(fields.title, 200);
  if (!title) return { error: "invalid_title" };
  const due = parseDate(fields.dueDate);
  if (!due.ok) return { error: "invalid_date" };
  let contactId = null;
  if (fields.contactId) {
    const c = await crm.getContact(String(fields.contactId));
    if (!c) return { error: "contact_not_found" };
    contactId = c.id;
  }
  let oppId = null;
  if (fields.oppId) {
    const pipeline = require("./crm-pipeline");
    const o = await pipeline.getOpp(String(fields.oppId));
    if (!o || (contactId && o.contactId !== contactId)) return { error: "opp_not_found" };
    oppId = o.id;
    contactId = contactId || o.contactId;
  }
  const now = new Date().toISOString();
  const task = {
    id: genId(),
    title,
    notes: cleanText(fields.notes, 4000, true) || "",
    owner: fields.owner || null,
    dueDate: due.value,
    status: "open",
    contactId,
    oppId,
    createdAt: now,
    createdBy: by,
    updatedAt: now,
    updatedBy: by,
    completedAt: null,
    completedBy: null,
    version: 1,
  };
  await saveTask(task);
  if (contactId) {
    await cmd(["sadd", "crm:contact:" + contactId + ":tasks", task.id]);
    await crm.logActivity(contactId, "task_created", by, { taskId: task.id, title, dueDate: task.dueDate, owner: task.owner, oppId });
  }
  return { task };
}

// fields: title, notes, owner, dueDate, status ("open" | "done")
async function updateTask(id, fields, expectedVersion, by, validOwners) {
  const task = await getTask(id);
  if (!task) return { error: "not_found" };
  if (Number(expectedVersion) !== Number(task.version)) return { error: "version_conflict", task };
  const changed = [];
  if (fields.title !== undefined) {
    const t = cleanText(fields.title, 200);
    if (!t) return { error: "invalid_title" };
    if (t !== task.title) { task.title = t; changed.push("title"); }
  }
  if (fields.notes !== undefined) {
    const n = cleanText(fields.notes, 4000, true) || "";
    if (n !== task.notes) { task.notes = n; changed.push("notes"); }
  }
  if (fields.dueDate !== undefined) {
    const d = parseDate(fields.dueDate);
    if (!d.ok) return { error: "invalid_date" };
    if (d.value !== task.dueDate) { task.dueDate = d.value; changed.push("dueDate"); }
  }
  let ownerChange = null;
  if (fields.owner !== undefined) {
    const o = fields.owner === null || fields.owner === "" ? null : String(fields.owner).toLowerCase();
    if (o !== null && validOwners.indexOf(o) === -1) return { error: "invalid_owner" };
    if (o !== task.owner) { ownerChange = { from: task.owner, to: o }; task.owner = o; }
  }
  let statusChange = null;
  if (fields.status !== undefined) {
    if (["open", "done"].indexOf(fields.status) === -1) return { error: "invalid_status" };
    if (fields.status !== task.status) {
      statusChange = fields.status;
      task.status = fields.status;
      task.completedAt = fields.status === "done" ? new Date().toISOString() : null;
      task.completedBy = fields.status === "done" ? by : null;
    }
  }
  if (!changed.length && !ownerChange && !statusChange) return { task, unchanged: true };
  task.updatedAt = new Date().toISOString();
  task.updatedBy = by;
  task.version = (task.version || 1) + 1;
  await saveTask(task);
  if (task.contactId) {
    if (statusChange) await crm.logActivity(task.contactId, statusChange === "done" ? "task_completed" : "task_reopened", by, { taskId: task.id, title: task.title });
    if (ownerChange) await crm.logActivity(task.contactId, "task_owner_changed", by, { taskId: task.id, title: task.title, from: ownerChange.from, to: ownerChange.to });
    if (changed.length) await crm.logActivity(task.contactId, "task_updated", by, { taskId: task.id, title: task.title, fields: changed });
  }
  return { task };
}

async function listOpenTasks() {
  const ids = (await cmd(["zrange", "crm:tasks:open", "0", "-1"])) || [];
  return (await Promise.all(ids.map(getTask))).filter(Boolean);
}

async function listDoneTasks(limit) {
  const ids = (await cmd(["zrevrange", "crm:tasks:done", "0", String((limit || 50) - 1)])) || [];
  return (await Promise.all(ids.map(getTask))).filter(Boolean);
}

async function listTasksForContact(contactId) {
  const ids = (await cmd(["smembers", "crm:contact:" + contactId + ":tasks"])) || [];
  const tasks = (await Promise.all(ids.map(getTask))).filter(Boolean);
  return tasks.sort((a, b) => (a.status !== b.status ? (a.status === "open" ? -1 : 1) : dueScore(a.dueDate) - dueScore(b.dueDate)));
}

function localToday(tz) {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz || "America/Santo_Domingo" }).format(new Date());
  } catch (err) {
    return new Date().toISOString().slice(0, 10);
  }
}

function taskSummary(openTasks, today) {
  let overdue = 0;
  let dueToday = 0;
  openTasks.forEach((t) => {
    if (!t.dueDate) return;
    if (t.dueDate < today) overdue++;
    else if (t.dueDate === today) dueToday++;
  });
  return { open: openTasks.length, overdue, dueToday };
}

module.exports = {
  DONE_LIST_CAP,
  getTask,
  createTask,
  updateTask,
  listOpenTasks,
  listDoneTasks,
  listTasksForContact,
  localToday,
  taskSummary,
};
