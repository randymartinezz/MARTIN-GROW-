"use strict";

/* ====================================================================
   /api/admin/prospecting?r=<resource> — Prospección (Apollo.io).
   One function for every resource, to keep the function count down.

   GET   r=overview                  metrics, sending mode, campaigns,
                                     sync state (syncs first when the last
                                     run is older than 10 minutes)
   GET   r=prospects                 prospect list
   GET   r=prospect&id=<id>          prospect, company, full history
   POST  r=prospects {items:[...]}   add / import (pending approval)
   PATCH r=prospect {id, version, action: update|approve|reject, ...}
   POST  r=campaign {name, copy, sequenceId?, sequenceName?,
                     emailAccountId?, dailyLimit?, defaultOwner?}
   PATCH r=campaign {id, version, action: update|approve_copy, ...}
   GET   r=apollo                    sequences and mailboxes (read only)
   POST  r=enroll {campaignId, prospectIds}
   POST  r=sync                      sync now
   POST  r=simulate {id, event, text?}   Preview only
   POST  r=activation {action:"activate", confirm:"ACTIVAR"} owner only
   POST  r=activation {action:"deactivate"}
   POST  r=stop_all {confirm:"DETENER"}  stop every active prospect
   GET   r=cron  (Authorization: Bearer CRON_SECRET)  scheduled sync

   Access
     owner, manager  everything (activation: owner only)
     sales           only prospects assigned to them, read only except
                     their next action
   ==================================================================== */

const crypto = require("crypto");
const auth = require("../_lib/auth");
const store = require("../_lib/store");
const pros = require("../_lib/prospecting");
const apollo = require("../_lib/apollo");

const STAFF_ROLES = ["owner", "manager", "sales"];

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

async function staffUsernames() {
  const users = await store.listUsers();
  return users.filter((u) => !u.disabled && STAFF_ROLES.indexOf(u.role) !== -1).map((u) => u.username);
}

function cronAuthorized(req) {
  const secret = process.env.CRON_SECRET || "";
  const header = String((req.headers && req.headers.authorization) || "");
  if (!secret || !header.startsWith("Bearer ")) return false;
  const a = Buffer.from(header.slice(7));
  const b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function summary(p) {
  return {
    id: p.id,
    businessName: p.businessName,
    website: p.website,
    industry: p.industry,
    location: p.location,
    contactName: p.contactName,
    role: p.role,
    email: p.email,
    emailVerified: p.emailVerified,
    score: p.score,
    source: p.source,
    status: p.status,
    owner: p.owner,
    nextAction: p.nextAction,
    nextActionDate: p.nextActionDate,
    campaignId: p.outreach.campaignId,
    sequenceName: p.outreach.sequenceName,
    lastSentAt: p.outreach.lastSentAt,
    response: p.response ? { class: p.response.class, label: p.response.label, at: p.response.at } : null,
    simulated: p.simulated,
    updatedAt: p.updatedAt,
    version: p.version,
  };
}

const ERROR_STATUS = {
  not_found: 404,
  version_conflict: 409,
  duplicate_contact: 409,
  contact_in_crm: 409,
  company_in_crm: 409,
  suppressed: 409,
  already_enrolled: 409,
  cannot_activate: 409,
  forbidden: 403,
  not_available_in_production: 403,
};

function fail(res, r) {
  res.status(ERROR_STATUS[r.error] || 400).json(r);
}

module.exports = async (req, res) => {
  const r = (req.query && req.query.r) || "";

  // Scheduled sync (Vercel Cron) — no staff session, a shared secret.
  if (r === "cron") {
    if (!cronAuthorized(req)) return res.status(401).json({ error: "unauthorized" });
    if (!store.isConfigured()) return res.status(503).json({ error: "store_not_configured" });
    const out = await pros.sync("cron", {});
    return res.status(200).json({ applied: out.applied || 0, skipped: out.skipped || null });
  }

  const session = await auth.requireRole(req, res, STAFF_ROLES);
  if (!session) return;
  if (!store.isConfigured()) return res.status(503).json({ error: "store_not_configured" });
  const role = session.role;
  const by = session.username;
  const manager = role === "owner" || role === "manager";
  const body = req.method === "GET" ? {} : parseBody(req);

  try {
    if (req.method === "GET" && r === "overview") {
      if (manager) await pros.sync(by, {}); // no-op unless due and Apollo is configured
      const [mode, metrics, campaigns, syncState] = await Promise.all([pros.sendingMode(), pros.metrics(), pros.listCampaigns(), pros.getSyncState()]);
      return res.status(200).json({
        mode: { mode: mode.mode, live: mode.live, canActivate: mode.canActivate, missing: mode.missing, apolloConfigured: mode.apolloConfigured, activation: mode.activation, production: store.isProduction() },
        metrics: manager ? metrics : null,
        campaigns,
        sync: syncState,
        statuses: pros.STATUSES,
        replyClasses: Object.keys(pros.REPLY).map((k) => ({ id: k, label: pros.REPLY[k].label })),
        simEvents: store.isProduction() ? [] : pros.SIM_EVENTS,
        pilotMax: pros.PILOT_MAX_CONTACTS,
        owners: await staffUsernames(),
      });
    }

    if (req.method === "GET" && r === "prospects") {
      let list = await pros.listProspects();
      if (!manager) list = list.filter((p) => p.owner === by);
      return res.status(200).json({ prospects: list.map(summary) });
    }

    if (req.method === "GET" && r === "prospect") {
      const p = await pros.getProspect(String(req.query.id || ""));
      if (!p || (!manager && p.owner !== by)) return res.status(404).json({ error: "not_found" });
      const [company, events] = await Promise.all([pros.getCompany(p.companyId), pros.listEvents(p.id)]);
      return res.status(200).json({ prospect: p, company, events });
    }

    if (req.method === "PATCH" && r === "prospect") {
      if (!manager) {
        const own = await pros.getProspect(String(body.id || ""));
        if (!own || own.owner !== by) return res.status(404).json({ error: "not_found" });
      }
      const out = await pros.updateProspect(String(body.id || ""), body.action || "update", body.fields || {}, body.version, by, role, await staffUsernames());
      if (out.error) return fail(res, out);
      return res.status(200).json({ prospect: out.prospect });
    }

    if (!manager) return res.status(404).json({ error: "not_found" });

    if (req.method === "POST" && r === "prospects") {
      const out = await pros.importProspects(body.items, by, await staffUsernames());
      if (out.error) return fail(res, out);
      return res.status(200).json(out);
    }

    if (req.method === "POST" && r === "campaign") {
      const out = await pros.saveCampaign(null, body, null, by, await staffUsernames());
      if (out.error) return fail(res, out);
      return res.status(200).json(out);
    }

    if (req.method === "PATCH" && r === "campaign") {
      const out = body.action === "approve_copy"
        ? await pros.approveCopy(String(body.id || ""), body.version, by)
        : await pros.saveCampaign(String(body.id || ""), body, body.version, by, await staffUsernames());
      if (out.error) return fail(res, out);
      return res.status(200).json(out);
    }

    if (req.method === "GET" && r === "apollo") {
      if (!apollo.isConfigured()) return res.status(200).json({ configured: false, sequences: [], emailAccounts: [] });
      try {
        const [sequences, emailAccounts] = await Promise.all([apollo.searchSequences(""), apollo.listEmailAccounts()]);
        return res.status(200).json({ configured: true, sequences, emailAccounts });
      } catch (err) {
        return res.status(502).json({ error: "apollo_unavailable", status: err.status || null });
      }
    }

    if (req.method === "POST" && r === "enroll") {
      const out = await pros.enroll(String(body.campaignId || ""), body.prospectIds, by);
      if (out.error) return fail(res, out);
      return res.status(200).json(out);
    }

    if (req.method === "POST" && r === "sync") {
      const out = await pros.sync(by, { force: true });
      return res.status(200).json(out);
    }

    if (req.method === "POST" && r === "simulate") {
      const out = await pros.simulate(String(body.id || ""), String(body.event || ""), by, body.text);
      if (out.error) return fail(res, out);
      return res.status(200).json(out);
    }

    if (req.method === "POST" && r === "activation") {
      if (body.action === "deactivate") return res.status(200).json(await pros.setActivation(false, by));
      if (role !== "owner") return res.status(403).json({ error: "forbidden" });
      if (body.action !== "activate" || body.confirm !== "ACTIVAR") return res.status(400).json({ error: "confirmation_required" });
      const out = await pros.setActivation(true, by);
      if (out.error) return fail(res, out);
      return res.status(200).json(out);
    }

    if (req.method === "POST" && r === "stop_all") {
      if (body.confirm !== "DETENER") return res.status(400).json({ error: "confirmation_required" });
      return res.status(200).json(await pros.stopAll(by));
    }

    return res.status(404).json({ error: "not_found" });
  } catch (err) {
    console.error("prospecting error", err && err.message);
    return res.status(500).json({ error: "server_error" });
  }
};
