"use strict";

/* ====================================================================
   /api/admin/finance?r=<resource> — Finanzas (internal, confidential).

   GET   r=me                        the caller's finance permissions,
                                     categories and the current month
   GET   r=expenses&month=YYYY-MM    expenses of the month (recurring
                                     records generated first, once),
                                     totals in USD cents, upcoming
                                     recurring not yet generated
   POST  r=expense {name, amount, currency, fxRate?, fxDate?, category,
                    vendor?, date, dueDate?, status, paidAt?, kind,
                    projectId?, receiptUrl?, notes?, description?}
   PATCH r=expense {id, version, ...same fields}  or {id, version, archived}
   GET   r=recurring                 recurring templates
   POST  r=recurring {frequency, startMonth, endMonth?, dayOfMonth?,
                      name, amount, currency, ..., kind, category}
   PATCH r=recurring {id, version, from?, ...fields, endMonth?, archived?}
   GET   r=projects                  client projects, for linking
   PATCH r=categories {version, categories:[{id?, name, archived?}]}  owner
   GET   r=audit                     owner

   Access, enforced here on every call:
     owner      everything
     others     only what the owner granted (user.finance):
                ver     read expenses
                gastos  read and manage expenses and recurring templates
     clients    never (separate cookie); nothing here is public
   ==================================================================== */

const store = require("../_lib/store");
const auth = require("../_lib/auth");
const fin = require("../_lib/finance");

const STATUS_FOR = {
  not_found: 404,
  version_conflict: 409,
  archived: 409,
};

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

function fail(res, r) {
  res.status(STATUS_FOR[r.error] || 400).json({ error: r.error });
}

function pick(body, keys) {
  const out = {};
  keys.forEach((k) => { if (Object.prototype.hasOwnProperty.call(body, k)) out[k] = body[k]; });
  return out;
}

const EXPENSE_INPUT = ["name", "description", "amount", "currency", "fxRate", "fxDate", "category", "vendor", "date",
  "dueDate", "status", "paidAt", "kind", "projectId", "receiptUrl", "notes"];
const TEMPLATE_INPUT = ["name", "description", "amount", "currency", "fxRate", "fxDate", "category", "vendor", "kind",
  "projectId", "notes", "dayOfMonth", "frequency", "startMonth", "endMonth"];

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const session = await auth.requireRole(req, res, ["owner", "manager", "sales"]);
  if (!session) return;
  if (!store.isConfigured()) {
    res.status(503).json({ error: "store_not_configured" });
    return;
  }
  const user = await store.getUser(session.username);
  const can = fin.access(user);
  if (!can.any) {
    res.status(403).json({ error: "forbidden" });
    return;
  }
  const by = session.username;
  const r = (req.query && req.query.r) || "";
  const body = req.method === "GET" ? {} : parseBody(req);
  const deny = () => res.status(403).json({ error: "forbidden" });

  try {
    if (r === "me" && req.method === "GET") {
      const settings = await fin.getSettings();
      res.status(200).json({
        permissions: { owner: !!can.owner, ver: !!can.ver, gastos: !!can.gastos, ingresos: !!can.ingresos, proyecciones: !!can.proyecciones },
        categories: settings.categories,
        settingsVersion: settings.version,
        currentMonth: fin.currentMonth(),
      });
      return;
    }

    if (r === "expenses" && req.method === "GET") {
      if (!can.ver && !can.gastos) return deny();
      const month = req.query.month || fin.currentMonth();
      if (!fin.isMonth(month)) {
        res.status(400).json({ error: "invalid_month" });
        return;
      }
      await fin.ensureRecurring(month, by);
      const all = await fin.listExpensesInMonth(month);
      const includeArchived = req.query.archived === "1";
      const expenses = all.filter((e) => includeArchived || !e.archived)
        .sort((a, b) => (a.date === b.date ? (a.createdAt < b.createdAt ? 1 : -1) : a.date < b.date ? 1 : -1));
      res.status(200).json({
        month,
        expenses,
        archivedCount: all.filter((e) => e.archived).length,
        totals: fin.totals(all),
        upcoming: await fin.upcomingRecurring(month),
      });
      return;
    }

    if (r === "expense" && (req.method === "POST" || req.method === "PATCH")) {
      if (!can.gastos) return deny();
      const result = req.method === "POST"
        ? await fin.createExpense(pick(body, EXPENSE_INPUT), by)
        : await fin.updateExpense(body.id, pick(body, EXPENSE_INPUT.concat(["archived"])), body.version, by);
      if (result.error) return fail(res, result);
      res.status(200).json(result);
      return;
    }

    if (r === "recurring") {
      if (req.method === "GET") {
        if (!can.ver && !can.gastos) return deny();
        res.status(200).json({ templates: await fin.listTemplates(), currentMonth: fin.currentMonth() });
        return;
      }
      if (!can.gastos) return deny();
      if (req.method === "POST") {
        const result = await fin.createTemplate(pick(body, TEMPLATE_INPUT), by);
        if (result.error) return fail(res, result);
        res.status(200).json(result);
        return;
      }
      if (req.method === "PATCH") {
        const input = pick(body, TEMPLATE_INPUT.concat(["archived", "from"]));
        delete input.frequency;
        delete input.startMonth;
        const result = await fin.updateTemplate(body.id, input, body.version, by);
        if (result.error) return fail(res, result);
        res.status(200).json(result);
        return;
      }
    }

    if (r === "projects" && req.method === "GET") {
      if (!can.ver && !can.gastos) return deny();
      const ids = await store.listClientIds();
      const projects = await Promise.all(ids.map((id) => store.getProject(id)));
      res.status(200).json({
        projects: ids.map((id, i) => ({ clientId: id, name: (projects[i] && projects[i].businessName) || id })).filter((p, i) => projects[i]),
      });
      return;
    }

    if (r === "categories" && req.method === "PATCH") {
      if (!can.owner) return deny();
      const result = await fin.updateCategories(body.categories, body.version, by);
      if (result.error) return fail(res, result);
      res.status(200).json({ categories: result.settings.categories, settingsVersion: result.settings.version });
      return;
    }

    if (r === "audit" && req.method === "GET") {
      if (!can.owner) return deny();
      res.status(200).json({ entries: await fin.listAudit(200) });
      return;
    }

    res.status(404).json({ error: "unknown_resource" });
  } catch (err) {
    res.status(503).json({ error: "store_error" });
  }
};
