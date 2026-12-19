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
   GET   r=concepts                  concepts (expense names) already used
   PATCH r=categories {version, categories:[{id?, name, archived?}]}  gastos
   GET   r=audit                     owner

   Phase 2 — revenue and summary
   GET   r=summary&month=             8 figures + 6-month history       ver
   GET   r=payments&month=            payments of the month        ver|ingresos
   GET   r=receivables                won deals: contract, collected,
                                      balance                      ver|ingresos
   GET   r=deals                      deals a payment can go to        ingresos
   POST  r=payment {oppId, type, amount, currency, fxRate?, fxDate?, date,
                    method, reference?, notes?}                       ingresos
   PATCH r=payment {id, version, ...fields} or {id, version, archived}
   PATCH r=contract {oppId, fxRate, fxDate}  rate of a DOP contract  ingresos

   Phase 3 — budget and projections
   GET   r=budget&month=              planned vs actual per category
                                                         ver|proyecciones
   PATCH r=budget {month, version, amounts:{category: amount}}  planificar
   GET   r=projections&month=         break-even inputs, targets,
                                      month-end estimate         proyecciones
   PATCH r=target {month, revenue, profit}                        planificar
   PATCH r=rates {commissionPct, processingPct}                   planificar
   GET   r=profitability              per project              ver|proyecciones

   Clients (commercial terms and financial profile)
   GET   r=client&oppId=              terms, contract, payments, balance,
                                      % paid, condition     ver|ingresos
   GET   r=clients                    the same per client project
                                                            ver|ingresos
   PATCH r=terms {oppId, version, price, discountType, discount |
                  discountPct, downPayment, condition, conditionDate?,
                  conditionNote?, clientNumber?, service?}      ingresos
   GET   r=undated                    payments with the date to confirm
   GET   r=register[&client=]         ingresos+planificar: dry run
   POST  r=register {client, confirm:"REGISTRAR"}   ingresos+planificar:
                                      idempotent
                                      registration of an existing client

   Stripe (read-only import, see _lib/finance-stripe.js)
   GET   r=stripe                     key status, last sync, items to
                                      assign, recent imports  ver|ingresos
   POST  r=stripe {action:"sync", from?} import new transactions ingresos
   POST  r=stripe {action:"assign", txnId, oppId, type?}        ingresos
   POST  r=stripe {action:"ignore", txnId, ignored}             ingresos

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
const rev = require("../_lib/finance-revenue");
const commercial = require("../_lib/finance-commercial");
const register = require("../_lib/finance-register");
const stripe = require("../_lib/finance-stripe");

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
        permissions: { owner: !!can.owner, ver: !!can.ver, gastos: !!can.gastos, ingresos: !!can.ingresos, proyecciones: !!can.proyecciones, planificar: !!can.planificar },
        categories: settings.categories,
        settingsVersion: settings.version,
        commissionPct: settings.commissionPct,
        processingPct: settings.processingPct,
        currentMonth: fin.currentMonth(),
        commercialDefaults: commercial.DEFAULTS,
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

    if (r === "concepts" && req.method === "GET") {
      if (!can.ver && !can.gastos) return deny();
      res.status(200).json({ concepts: await fin.listConcepts() });
      return;
    }

    if (r === "categories" && req.method === "PATCH") {
      if (!can.gastos) return deny();
      const result = await fin.updateCategories(body.categories, body.version, by);
      if (result.error) return fail(res, result);
      res.status(200).json({ categories: result.settings.categories, settingsVersion: result.settings.version });
      return;
    }

    const month = (req.query && req.query.month) || fin.currentMonth();
    const needMonth = () => {
      if (fin.isMonth(month)) return true;
      res.status(400).json({ error: "invalid_month" });
      return false;
    };

    if (r === "summary" && req.method === "GET") {
      if (!can.ver) return deny();
      if (!needMonth()) return;
      res.status(200).json(await rev.summary(month, by));
      return;
    }

    if (r === "payments" && req.method === "GET") {
      if (!can.ver && !can.ingresos) return deny();
      if (!needMonth()) return;
      const undated = await rev.undatedPayments();
      res.status(200).json({ month, payments: await rev.paymentsInMonth(month), undated: undated.filter((p) => !p.archived).length });
      return;
    }

    if (r === "receivables" && req.method === "GET") {
      if (!can.ver && !can.ingresos) return deny();
      res.status(200).json({ deals: await rev.receivables() });
      return;
    }

    if (r === "deals" && req.method === "GET") {
      if (!can.ingresos) return deny();
      res.status(200).json({ deals: await rev.payableDeals() });
      return;
    }

    if (r === "payment" && (req.method === "POST" || req.method === "PATCH")) {
      if (!can.ingresos) return deny();
      const keys = ["oppId", "type", "amount", "currency", "fxRate", "fxDate", "date", "dateUnknown", "method", "reference", "notes"];
      const result = req.method === "POST"
        ? await rev.createPayment(pick(body, keys), by)
        : await rev.updatePayment(body.id, pick(body, keys.filter((k) => k !== "oppId" && k !== "reference").concat(["archived"])), body.version, by);
      if (result.error) {
        res.status(result.error === "duplicate_reference" ? 409 : STATUS_FOR[result.error] || 400).json({ error: result.error, balanceUsdCents: result.balanceUsdCents });
        return;
      }
      res.status(200).json(result);
      return;
    }

    if (r === "stripe") {
      if (req.method === "GET") {
        if (!can.ver && !can.ingresos) return deny();
        res.status(200).json(await stripe.overview());
        return;
      }
      if (req.method === "POST") {
        if (!can.ingresos) return deny();
        let result;
        if (body.action === "sync") result = await stripe.sync(by, body.from);
        else if (body.action === "assign") result = await stripe.assign(body.txnId, body.oppId, body.type, by);
        else if (body.action === "ignore") result = await stripe.ignore(body.txnId, body.ignored !== false, by);
        else result = { error: "invalid_action" };
        if (result.error) {
          const code = { not_found: 404, sync_in_progress: 409, already_settled: 409, duplicate_reference: 409, stripe_not_configured: 503, live_key_outside_production: 403 }[result.error] || 400;
          res.status(code).json({ error: result.error, balanceUsdCents: result.balanceUsdCents });
          return;
        }
        res.status(200).json(result);
        return;
      }
    }

    if (r === "undated" && req.method === "GET") {
      if (!can.ver && !can.ingresos) return deny();
      const list = (await rev.undatedPayments()).filter((p) => !p.archived);
      res.status(200).json({ payments: list });
      return;
    }

    if (r === "client" && req.method === "GET") {
      if (!can.ver && !can.ingresos) return deny();
      const result = await commercial.clientProfile(req.query.oppId);
      if (result.error) return fail(res, result);
      res.status(200).json(result);
      return;
    }

    if (r === "clients" && req.method === "GET") {
      if (!can.ver && !can.ingresos) return deny();
      res.status(200).json({ clients: await commercial.clientsSummary() });
      return;
    }

    if (r === "terms" && req.method === "PATCH") {
      if (!can.ingresos) return deny();
      const result = await commercial.setTerms(body.oppId, body, body.version, by);
      if (result.error) {
        res.status(STATUS_FOR[result.error] || 400).json({ error: result.error, collectedUsdCents: result.collectedUsdCents });
        return;
      }
      res.status(200).json({ opp: result.opp, unchanged: !!result.unchanged });
      return;
    }

    if (r === "register") {
      // Owner, or an account trusted with both income and planning
      // (seretusol by default).
      if (!(can.ingresos && can.planificar)) return deny();
      const key = String((req.query && req.query.client) || body.client || "");
      if (req.method === "GET") {
        if (!key) {
          const plans = [];
          for (const k of Object.keys(register.CLIENTS)) plans.push(await register.plan(k));
          res.status(200).json({ plans, store: store.describe().database });
          return;
        }
        const p = await register.plan(key);
        if (p.error) return fail(res, p);
        res.status(200).json({ plan: p });
        return;
      }
      if (req.method === "POST") {
        if (body.confirm !== "REGISTRAR") {
          res.status(400).json({ error: "confirmation_required" });
          return;
        }
        const result = await register.run(key, by);
        if (result.error) {
          res.status(result.error === "registration_in_progress" ? 409 : 400).json({ error: result.error, plan: result.plan });
          return;
        }
        res.status(200).json(result);
        return;
      }
    }

    if (r === "contract" && req.method === "PATCH") {
      if (!can.ingresos) return deny();
      const result = await rev.setContractRate(body.oppId, body, by);
      if (result.error) return fail(res, result);
      res.status(200).json(result);
      return;
    }

    if (r === "budget") {
      if (req.method === "GET") {
        if (!can.ver && !can.proyecciones && !can.planificar) return deny();
        if (!needMonth()) return;
        res.status(200).json(await rev.budgetView(month, by));
        return;
      }
      if (req.method === "PATCH") {
        if (!can.planificar) return deny();
        const result = await rev.setBudget(body.month, body.amounts, body.version, by);
        if (result.error) return fail(res, result);
        res.status(200).json(result);
        return;
      }
    }

    if (r === "projections" && req.method === "GET") {
      if (!can.proyecciones && !can.planificar) return deny();
      if (!needMonth()) return;
      res.status(200).json(await rev.projections(month, by));
      return;
    }

    if (r === "target" && req.method === "PATCH") {
      if (!can.planificar) return deny();
      const result = await rev.setTarget(body.month, body, by);
      if (result.error) return fail(res, result);
      res.status(200).json(result);
      return;
    }

    if (r === "rates" && req.method === "PATCH") {
      if (!can.planificar) return deny();
      const result = await rev.setRates(body, by);
      if (result.error) return fail(res, result);
      res.status(200).json({ commissionPct: result.settings.commissionPct, processingPct: result.settings.processingPct });
      return;
    }

    if (r === "profitability" && req.method === "GET") {
      if (!can.ver && !can.proyecciones) return deny();
      res.status(200).json({ projects: await rev.projectProfitability() });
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
