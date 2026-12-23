"use strict";

/* ====================================================================
   /api/admin/integrations?r=<resource> — Configuración → Integraciones.
   Owner and Manager, except where noted. Never returns a credential:
   only whether each one is set.

   GET   r=center                  status card data per service
   GET   r=templates               WhatsApp templates   (all staff)
   POST  r=templates {action: create|update|archive, version, id?,
                      name?, category?, body?, archived?}
   GET   r=links&type=project&id=  WhatsApp group / Dropbox folder links
   PATCH r=links {type:"project", id, whatsappGroupUrl?, dropboxUrl?}
                                   (contact links: /api/admin/crm?r=links)
   POST  r=chatgpt {action:"revoke", grantId}   disconnects one of the
                                   caller's own ChatGPT connections
   POST  r=agents {action:"create"|"revoke"}   the nightly diagnosis key
                                   (owner; create returns it once)
   GET   r=audit[&service=]        integration activity history
   ==================================================================== */

const store = require("../_lib/store");
const auth = require("../_lib/auth");
const integrations = require("../_lib/integrations");
const comms = require("../_lib/int-comms");
const stripe = require("../_lib/finance-stripe");
const feed = require("../_lib/calendar-feed");
const mcp = require("../_lib/mcp-auth");
const agentAccess = require("../_lib/agent-access");
const salesWhatsApp = require("../_lib/sales-whatsapp");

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

async function calendlyWebhookSet() {
  if (process.env.CALENDLY_WEBHOOK_SIGNING_KEY) return true;
  try {
    return Boolean(await store.getCalendlyWebhookSigningKey());
  } catch (e) {
    return false;
  }
}

async function center(username) {
  const log = await integrations.listAudit(300);
  const last = (service) => {
    const e = log.find((x) => x.service === service);
    return e ? { at: e.at, by: e.by, action: e.action } : null;
  };
  const st = stripe.status();
  const sState = await stripe.getState();
  const templates = await comms.getTemplates();
  return {
    environment: store.describe().database,
    stripe: {
      kind: "api",
      configured: st.configured,
      mode: st.mode,
      blocked: st.blocked,
      lastSyncAt: sState.lastSyncAt,
      lastError: sState.lastError,
    },
    googleCalendar: {
      kind: "feed",
      viaCalendly: Boolean(process.env.CALENDLY_API_TOKEN),
      myFeed: await feed.status(username),
      last: last("google_calendar"),
    },
    calendly: {
      kind: "api",
      api: Boolean(process.env.CALENDLY_API_TOKEN),
      webhook: await calendlyWebhookSet(),
      eventUrl: Boolean(process.env.CALENDLY_EVENT_URL),
    },
    whatsapp: {
      kind: "link",
      // The single corporate sales number (MG_SALES_WHATSAPP). The Cloud
      // API is not connected: no inbox sync or sending from here yet.
      salesNumber: salesWhatsApp.get(),
      cloudApi: false,
      templates: templates.list.filter((t) => !t.archived).length,
      last: last("whatsapp"),
    },
    chatgpt: Object.assign({ kind: "api" }, await mcp.status(username)),
    claude: Object.assign({ kind: "api" }, await agentAccess.status()),
    dropbox: { kind: "link", last: last("dropbox") },
  };
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const r = (req.query && req.query.r) || "";
  const roles = r === "templates" && req.method === "GET" ? ["owner", "manager", "sales"] : ["owner", "manager"];
  const session = await auth.requireRole(req, res, roles);
  if (!session) return;
  if (!store.isConfigured()) {
    res.status(503).json({ error: "store_not_configured" });
    return;
  }
  const by = session.username;
  try {
    if (r === "center" && req.method === "GET") {
      res.status(200).json(await center(by));
      return;
    }
    if (r === "templates") {
      if (req.method === "GET") {
        const t = await comms.getTemplates();
        res.status(200).json({ version: t.version, templates: t.list.filter((x) => !x.archived || session.role !== "sales"), categories: comms.CATEGORIES });
        return;
      }
      if (req.method === "POST") {
        const body = parseBody(req);
        const result = await comms.saveTemplate(body.action, body, body.version, by);
        if (result.error) {
          res.status(result.error === "version_conflict" ? 409 : result.error === "not_found" ? 404 : 400).json({ error: result.error });
          return;
        }
        res.status(200).json({ version: result.templates.version, templates: result.templates.list });
        return;
      }
    }
    if (r === "links") {
      const q = req.method === "GET" ? req.query || {} : parseBody(req);
      if (q.type !== "project" || !(await store.getProject(String(q.id || "")))) {
        res.status(404).json({ error: "not_found" });
        return;
      }
      if (req.method === "GET") {
        res.status(200).json({ links: await comms.getLinks("project", q.id) });
        return;
      }
      if (req.method === "PATCH") {
        const result = await comms.setLinks("project", q.id, q, by);
        if (result.error) {
          res.status(400).json({ error: result.error });
          return;
        }
        res.status(200).json({ links: result.links });
        return;
      }
    }
    if (r === "chatgpt" && req.method === "POST") {
      const body = parseBody(req);
      if (body.action !== "revoke") {
        res.status(400).json({ error: "invalid_action" });
        return;
      }
      const result = await mcp.revoke(by, body.grantId, by);
      if (result.error) {
        res.status(404).json({ error: result.error });
        return;
      }
      res.status(200).json(result);
      return;
    }
    if (r === "agents" && req.method === "POST") {
      const { action } = parseBody(req);
      if (session.role !== "owner") res.status(403).json({ error: "forbidden" });
      else if (action === "create") res.status(200).json(await agentAccess.create(by));
      else if (action === "revoke") res.status(200).json(await agentAccess.revoke(by));
      else res.status(400).json({ error: "invalid_action" });
      return;
    }
    if (r === "audit" && req.method === "GET") {
      res.status(200).json({ entries: await integrations.listAudit(200, req.query.service || null) });
      return;
    }
    res.status(400).json({ error: "invalid_request" });
  } catch (err) {
    res.status(500).json({ error: "server_error" });
  }
};
