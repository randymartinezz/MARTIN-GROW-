"use strict";

/* ====================================================================
   /api/admin/agents — Agent Office.

   GET                     the four agents with their published prompt
   GET ?history=<agent>    replaced prompt versions (owner, manager)
   POST { agent, action, text, rev }   save (owner, manager)

   Every CRM account can read and copy a published prompt; only owner
   and manager see drafts or change anything.
   ==================================================================== */

const auth = require("../_lib/auth");
const agents = require("../_lib/agents");
const store = require("../_lib/store");
const { parseBody } = require("../_lib/http");

const EDITORS = ["owner", "manager"];
const VIEWERS = EDITORS.concat("sales");

module.exports = async (req, res) => {
  if (req.method !== "GET" && req.method !== "POST") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  const historyOf = req.method === "GET" ? req.query && req.query.history : undefined;
  const session = await auth.requireRole(req, res, req.method === "POST" || historyOf !== undefined ? EDITORS : VIEWERS);
  if (!session) return;
  res.setHeader("Cache-Control", "no-store");
  if (!store.isConfigured()) {
    res.status(503).json({ error: "store_not_configured" });
    return;
  }

  try {
    if (req.method === "GET") {
      if (historyOf === undefined) {
        const canEdit = EDITORS.includes(session.role);
        res.status(200).json({ canEdit, agents: await agents.list(canEdit) });
      } else if (!agents.AGENTS.includes(historyOf)) res.status(404).json({ error: "unknown_agent" });
      else res.status(200).json({ versions: await agents.history(historyOf) });
      return;
    }
    const body = parseBody(req);
    if (!agents.AGENTS.includes(body.agent)) {
      res.status(404).json({ error: "unknown_agent" });
      return;
    }
    const result = await agents.update(body.agent, body, session.username);
    res.status(result.error === "version_conflict" ? 409 : result.error ? 400 : 200).json(result);
  } catch (err) {
    res.status(503).json({ error: "store_error" });
  }
};
