"use strict";

/* ====================================================================
   /api/admin/cfo — CFO Intelligence, in Finanzas (see _lib/cfo.js).

   GET  ?month=YYYY-MM   the month's report, the latest questions and
                         whether answers inside the CRM are on
   POST {action:"prepare", question, month}   text to paste into Claude
   POST {action:"ask", question, month}       answer from Claude, when on
   POST {action:"expenses", month, complete}  the month's expenses are
                         complete (needs "gastos")

   Needs the finance permission "ver" on the account, read from its
   record on every call. No action here moves money or edits a record.
   ==================================================================== */

const store = require("../_lib/store");
const auth = require("../_lib/auth");
const fin = require("../_lib/finance");
const cfo = require("../_lib/cfo");

const STATUS_FOR = { ai_off: 409, daily_limit: 429, ai_failed: 502, ai_refused: 502 };

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const session = await auth.requireRole(req, res, ["owner", "manager", "sales"]);
  if (!session) return;
  const send = (status, body) => { res.status(status).json(body); };
  if (!store.isConfigured()) return send(503, { error: "store_not_configured" });
  if (req.method !== "GET" && req.method !== "POST") return send(405, { error: "method_not_allowed" });

  try {
    const can = fin.access(await store.getUser(session.username));
    if (!can.ver) return send(403, { error: "forbidden" });
    let body = req.method === "POST" ? req.body : {};
    if (typeof body === "string") {
      try { body = JSON.parse(body); } catch (e) { body = {}; }
    }
    body = body || {};
    const month = (req.method === "GET" ? req.query && req.query.month : body.month) || fin.currentMonth();
    if (!fin.isMonth(month) || fin.monthIndex(month) > fin.monthIndex(fin.currentMonth())) return send(400, { error: "invalid_month" });

    if (req.method === "GET") return send(200, { report: await cfo.report(month), log: await cfo.log(), ai: cfo.aiEnabled(), canConfirm: Boolean(can.gastos) });

    if (body.action === "expenses") {
      if (!can.gastos) return send(403, { error: "forbidden" });
      const r = await fin.confirmExpenses(month, body.complete === true, session.username);
      return send(r.error ? 400 : 200, r);
    }
    if (body.action !== "prepare" && body.action !== "ask") return send(400, { error: "invalid_action" });
    const question = cfo.cleanQuestion(body.question);
    if (!question) return send(400, { error: "empty_question" });
    const r = await cfo[body.action](question, month, session.username);
    return send(r.error ? STATUS_FOR[r.error] || 400 : 200, r);
  } catch (err) {
    console.error("cfo_error", err && err.message);
    return send(503, { error: "store_error" });
  }
};
