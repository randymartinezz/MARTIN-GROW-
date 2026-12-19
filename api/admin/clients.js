"use strict";

/* ====================================================================
   GET  /api/admin/clients                  — list projects (owner+manager)
   POST /api/admin/clients { clientId, businessName?, startDate?,
                              deliveryDate?, username, password }
        — owner + manager. If clientId is new, creates the project (phase
        defaults to "discover", empty milestones/approvals/updates)
        plus its first client account. If clientId already exists,
        businessName/startDate/deliveryDate are ignored and this just
        attaches another account to that project — covers Verano
        Desert's two partner accounts with one endpoint.
        Optional `template` (see _lib/project-templates.js) seeds a new
        project with its timeline, phases, milestones and first updates.
   GET  /api/admin/clients?templates=1      — list available templates
   ==================================================================== */

const store = require("../_lib/store");
const auth = require("../_lib/auth");
const model = require("../_lib/project-model");
const templates = require("../_lib/project-templates");
const { buildProject } = require("../_lib/project-create");

const CLIENT_ID_PATTERN = /^[a-z0-9-]{2,64}$/;
const USERNAME_PATTERN = /^[a-z0-9_.-]{3,32}$/;

function sanitize(v, max) {
  if (typeof v !== "string") return "";
  return v.slice(0, max || 200).trim();
}

module.exports = async (req, res) => {
  if (!store.isConfigured()) {
    res.status(503).json({ error: "store_not_configured" });
    return;
  }

  if (req.method === "GET") {
    const session = await auth.requireRole(req, res, ["owner", "manager"]);
    if (!session) return;

    if (req.query && req.query.templates) {
      res.status(200).json({ templates: templates.listTemplates() });
      return;
    }

    const clientIds = await store.listClientIds();
    const projects = await Promise.all(clientIds.map((id) => store.getProject(id)));
    const clients = await Promise.all(
      clientIds.map(async (id, i) => {
        const p = projects[i];
        if (!p) return null;
        const accounts = await store.listClientAccountsForProject(id);
        const metrics = model.computeMetrics(p);
        return {
          clientId: id,
          businessName: p.businessName,
          fromCrm: Boolean(p.crm && p.crm.opportunityId),
          phase: p.phase,
          status: p.status || "in_progress",
          verifiedProgressPercent: metrics.verifiedProgressPercent,
          metrics,
          startDate: p.startDate,
          deliveryDate: p.deliveryDate,
          accounts,
        };
      })
    );
    res.status(200).json({ clients: clients.filter(Boolean) });
    return;
  }

  if (req.method === "POST") {
    const session = await auth.requireRole(req, res, ["owner", "manager"]);
    if (!session) return;

    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch (e) {
        body = {};
      }
    }
    body = body || {};

    const clientId = sanitize(body.clientId, 64).toLowerCase();
    const username = sanitize(body.username, 32).toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";

    if (!clientId || !CLIENT_ID_PATTERN.test(clientId)) {
      res.status(400).json({ error: "invalid_client_id" });
      return;
    }
    if (!username || !USERNAME_PATTERN.test(username)) {
      res.status(400).json({ error: "invalid_username" });
      return;
    }
    if (password.length < 10) {
      res.status(400).json({ error: "weak_password" });
      return;
    }

    const existingAccount = await store.getClientUser(username);
    if (existingAccount) {
      res.status(409).json({ error: "user_exists" });
      return;
    }

    let project = await store.getProject(clientId);
    if (!project) {
      const built = buildProject(clientId, body, session.username);
      if (built.error) {
        res.status(400).json({ error: built.error });
        return;
      }
      project = built.project;
      await store.saveProject(clientId, project);
      await store.addClientIdToIndex(clientId);
    }

    const passwordHash = await auth.hashPassword(password);
    await store.saveClientUser(username, { username, passwordHash, clientId, disabled: false, createdAt: new Date().toISOString() });
    await store.addClientAccountToProject(clientId, username);

    res.status(200).json({ clientId, username, created: true });
    return;
  }

  res.status(405).json({ error: "method_not_allowed" });
};
