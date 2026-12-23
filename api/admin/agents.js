"use strict";

/* ====================================================================
   /api/admin/agents — Agent Office.

   GET                     the four agents with their published prompt,
                           and the tasks on their desks
   GET ?task=<id>          one task with its result and assignment text
   GET ?prospect= | ?contact=   a lead's tasks with their results
   POST { task, action:"result"|"review", text?, version }
   GET ?history=<agent>    replaced prompt versions (owner, manager)
   POST { agent, action, text, rev }   save (owner, manager)

   With the nightly key (agent-access.js) instead of a session:
   GET                     the pending diagnoses with prompt and text
   POST { task, text, version }   save one that is still pending

   Every CRM account can read and copy a published prompt; only owner
   and manager see drafts, change prompts or notes, and mark a task as
   reviewed. Sales works only on the tasks of their own leads.
   ==================================================================== */

const auth = require("../_lib/auth");
const agents = require("../_lib/agents");
const tasks = require("../_lib/agent-tasks");
const access = require("../_lib/agent-access");
const store = require("../_lib/store");
const { parseBody } = require("../_lib/http");

const EDITORS = ["owner", "manager"];
const VIEWERS = EDITORS.concat("sales");
const STATUS = { version_conflict: 409, task_cancelled: 409, nothing_to_review: 409, already_done: 409, task_not_found: 404, forbidden: 403 };

async function nightly(req, res) {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (!(await access.authenticate(req))) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    const result = req.method === "GET" ? await access.pending() : await access.save(parseBody(req));
    res.status(result.error ? STATUS[result.error] || 400 : 200).json(result);
  } catch (err) {
    res.status(503).json({ error: "store_error" });
  }
}

module.exports = async (req, res) => {
  if (req.method !== "GET" && req.method !== "POST") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  if (access.presented(req)) return nightly(req, res);
  const query = (req.method === "GET" && req.query) || {};
  const body = req.method === "POST" ? parseBody(req) : {};
  const historyOf = query.history;
  const editing = req.method === "POST" && body.task === undefined;
  const session = await auth.requireRole(req, res, editing || historyOf !== undefined ? EDITORS : VIEWERS);
  if (!session) return;
  res.setHeader("Cache-Control", "no-store");
  if (!store.isConfigured()) {
    res.status(503).json({ error: "store_not_configured" });
    return;
  }

  const reply = (result) => res.status(result.error ? STATUS[result.error] || 400 : 200).json(result);

  try {
    if (body.task !== undefined) return reply(await tasks.update(session, String(body.task), body));
    if (query.task !== undefined) return reply(await tasks.open(session, String(query.task)));
    if (query.prospect !== undefined || query.contact !== undefined) {
      return reply({ tasks: await tasks.forLead(session, { prospect: query.prospect && String(query.prospect), contact: query.contact && String(query.contact) }) });
    }
    if (req.method === "GET") {
      if (historyOf === undefined) {
        const canEdit = EDITORS.includes(session.role);
        const [list, queue, nightly] = await Promise.all([agents.list(canEdit), tasks.queue(session), access.status()]);
        res.status(200).json({ canEdit, agents: list, tasks: queue, nightly: nightly.active });
      } else if (!agents.AGENTS.includes(historyOf)) res.status(404).json({ error: "unknown_agent" });
      else res.status(200).json({ versions: await agents.history(historyOf) });
      return;
    }
    if (!agents.AGENTS.includes(body.agent)) {
      res.status(404).json({ error: "unknown_agent" });
      return;
    }
    reply(await agents.update(body.agent, body, session.username));
  } catch (err) {
    res.status(503).json({ error: "store_error" });
  }
};
