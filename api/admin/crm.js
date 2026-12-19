"use strict";

/* ====================================================================
   /api/admin/crm?r=<resource> — Growth CRM. One function for every CRM
   resource, to keep the deployment's function count down.

   Contacts (Phase A)
   GET   r=contacts                  contact summaries, newest activity first
   GET   r=contact&id=<id>           full profile: contact, company, every
                                     application (lead) with its answers and
                                     booking status, opportunities, activity
   PATCH r=contact {id, version, name?, email?, phone?, company?,
                    industry?, instagram?, website?, owner?,
                    dismissDuplicate?}
   POST  r=note {contactId, text}
   GET   r=review                    possible duplicates (owner, manager)
   GET   r=owners                    active staff usernames (for assignment)
   GET   r=backfill                  owner: dry run, writes nothing
   POST  r=backfill {confirm:"VINCULAR"}  owner: next batch (idempotent)

   Pipeline (Phase B)
   GET   r=pipeline                  opportunities + the contact fields the
                                     board needs
   GET   r=overview                  real counts per stage, won/lost,
                                     follow-ups due, recent activity
   POST  r=opp {contactId, title?, stage?, value?, currency?,
                expectedCloseDate?, owner?}
   PATCH r=opp {id, version, stage?, title?, value?, currency?, owner?,
                expectedCloseDate?, lastContactAt?, nextFollowUpAt?,
                lostReason?}

   Access, enforced here for every resource:
     owner, manager  everything above (backfill: owner only)
     sales           only contacts they own or that have a deal they own,
                     and only their own deals; can't reassign owners, can't
                     see the review list, the backfill or other reps' data
     clients         never (separate cookie, see _lib/auth.js)
   ==================================================================== */

const store = require("../_lib/store");
const auth = require("../_lib/auth");
const crm = require("../_lib/crm");
const pipeline = require("../_lib/crm-pipeline");

const STAFF_ROLES = ["owner", "manager", "sales"];
const BACKFILL_BATCH = 40;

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

function summary(c) {
  return {
    id: c.id,
    name: c.name,
    email: c.email,
    phone: c.phone,
    company: c.company,
    industry: c.industry,
    owner: c.owner,
    applications: (c.leadIds || []).length,
    possibleDuplicate: (c.possibleDuplicateOf || []).length > 0,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

async function staffUsernames() {
  const users = await store.listUsers();
  return users.filter((u) => !u.disabled && STAFF_ROLES.indexOf(u.role) !== -1).map((u) => u.username);
}

const isSales = (session) => session.role === "sales";

// Sales reps see a contact when they own it or own one of its deals.
async function canSeeContact(session, contact, opps) {
  if (!isSales(session)) return true;
  if (contact.owner === session.username) return true;
  const list = opps || (await pipeline.listOppsForContact(contact.id));
  return list.some((o) => o.owner === session.username);
}

function scopeOpps(session, opps) {
  return isSales(session) ? opps.filter((o) => o.owner === session.username) : opps;
}

function deny(res) {
  // 404, not 403: a rep shouldn't learn which other records exist.
  res.status(404).json({ error: "not_found" });
}

module.exports = async (req, res) => {
  const session = await auth.requireRole(req, res, STAFF_ROLES);
  if (!session) return;
  if (!store.isConfigured()) {
    res.status(503).json({ error: "store_not_configured" });
    return;
  }

  const r = (req.query && req.query.r) || "";
  try {
    /* ------------------------------ Contacts ---------------------------- */
    if (req.method === "GET" && r === "contacts") {
      let [contacts, total, review] = await Promise.all([
        crm.listContacts(500),
        crm.countContacts(),
        isSales(session) ? [] : crm.listReview(),
      ]);
      if (isSales(session)) {
        const mine = new Set(scopeOpps(session, await pipeline.listOpps()).map((o) => o.contactId));
        contacts = contacts.filter((c) => c.owner === session.username || mine.has(c.id));
        total = contacts.length;
      }
      res.status(200).json({ contacts: contacts.map(summary), total, reviewCount: review.length });
      return;
    }

    if (req.method === "GET" && r === "contact") {
      const contact = await crm.getContact(String(req.query.id || ""));
      const opps = contact ? await pipeline.listOppsForContact(contact.id) : [];
      if (!contact || !(await canSeeContact(session, contact, opps))) return deny(res);
      const [company, leads, activity, duplicates] = await Promise.all([
        contact.companyId ? crm.getCompany(contact.companyId) : null,
        store.getLeadsByIds(contact.leadIds || []),
        crm.listActivity(contact.id, 100),
        isSales(session) ? [] : Promise.all((contact.possibleDuplicateOf || []).map((id) => crm.getContact(id))),
      ]);
      res.status(200).json({
        contact,
        company,
        // Applications still within their retention window. Answers of
        // expired ones remain in contact.qualification.
        leads,
        opportunities: opps,
        activity,
        duplicates: duplicates.filter(Boolean).map(summary),
      });
      return;
    }

    if (req.method === "GET" && r === "review") {
      if (isSales(session)) return deny(res);
      res.status(200).json({ contacts: (await crm.listReview()).map(summary) });
      return;
    }

    if (req.method === "GET" && r === "owners") {
      res.status(200).json({ owners: await staffUsernames() });
      return;
    }

    if (req.method === "PATCH" && r === "contact") {
      const body = parseBody(req);
      if (body.version === undefined) {
        res.status(400).json({ error: "version_required" });
        return;
      }
      const contact = await crm.getContact(String(body.id || ""));
      if (!contact || !(await canSeeContact(session, contact))) return deny(res);
      if (isSales(session) && (body.owner !== undefined && (body.owner || null) !== contact.owner)) {
        res.status(403).json({ error: "owner_change_forbidden" });
        return;
      }
      if (isSales(session)) delete body.dismissDuplicate;
      const owners = body.owner !== undefined ? await staffUsernames() : [];
      const result = await crm.updateContact(contact.id, body, body.version, session.username, owners);
      if (result.error) {
        const status = { not_found: 404, version_conflict: 409, email_in_use: 409 }[result.error] || 400;
        res.status(status).json({ error: result.error, contact: result.error === "version_conflict" ? result.contact : undefined });
        return;
      }
      res.status(200).json({ contact: result.contact, unchanged: !!result.unchanged });
      return;
    }

    if (req.method === "POST" && r === "note") {
      const body = parseBody(req);
      const contact = await crm.getContact(String(body.contactId || ""));
      if (!contact || !(await canSeeContact(session, contact))) return deny(res);
      const result = await crm.addNote(contact.id, body.text, session.username);
      if (result.error) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.status(200).json({ entry: result.entry });
      return;
    }

    /* ------------------------------ Pipeline ---------------------------- */
    if (req.method === "GET" && r === "pipeline") {
      const opps = scopeOpps(session, await pipeline.listOpps());
      const contactIds = Array.from(new Set(opps.map((o) => o.contactId)));
      const contacts = await Promise.all(contactIds.map((id) => crm.getContact(id)));
      const byId = {};
      contacts.filter(Boolean).forEach((c) => {
        byId[c.id] = { id: c.id, name: c.name, company: c.company, email: c.email, phone: c.phone };
      });
      res.status(200).json({
        stages: pipeline.STAGES,
        currencies: pipeline.CURRENCIES,
        opportunities: opps.map((o) => Object.assign({}, o, { contact: byId[o.contactId] || null })),
      });
      return;
    }

    if (req.method === "GET" && r === "overview") {
      const opps = scopeOpps(session, await pipeline.listOpps());
      let activity = await crm.listRecentActivity(isSales(session) ? 100 : 20);
      if (isSales(session)) {
        const mine = new Set(opps.map((o) => o.contactId));
        activity = activity.filter((a) => mine.has(a.contactId)).slice(0, 20);
      }
      const names = {};
      await Promise.all(
        Array.from(new Set(activity.map((a) => a.contactId))).map(async (id) => {
          const c = await crm.getContact(id);
          if (c) names[id] = c.name || c.email || c.company || "";
        })
      );
      res.status(200).json({
        scope: isSales(session) ? "mine" : "all",
        summary: pipeline.summarize(opps),
        activity: activity.map((a) => Object.assign({}, a, { contactName: names[a.contactId] || "" })),
      });
      return;
    }

    if (req.method === "POST" && r === "opp") {
      const body = parseBody(req);
      const contact = await crm.getContact(String(body.contactId || ""));
      if (!contact || !(await canSeeContact(session, contact))) return deny(res);
      if (isSales(session)) body.owner = session.username;
      else if (body.owner !== undefined && body.owner !== null && body.owner !== "") {
        const owners = await staffUsernames();
        if (owners.indexOf(String(body.owner).toLowerCase()) === -1) {
          res.status(400).json({ error: "invalid_owner" });
          return;
        }
        body.owner = String(body.owner).toLowerCase();
      } else body.owner = null;
      const result = await pipeline.createOpp(contact.id, body, session.username);
      if (result.error) {
        res.status(result.error === "open_opportunity_exists" ? 409 : 400).json(result);
        return;
      }
      res.status(200).json({ opp: result.opp });
      return;
    }

    if (req.method === "PATCH" && r === "opp") {
      const body = parseBody(req);
      if (body.version === undefined) {
        res.status(400).json({ error: "version_required" });
        return;
      }
      const opp = await pipeline.getOpp(String(body.id || ""));
      if (!opp || (isSales(session) && opp.owner !== session.username)) return deny(res);
      if (isSales(session) && body.owner !== undefined && (body.owner || null) !== opp.owner) {
        res.status(403).json({ error: "owner_change_forbidden" });
        return;
      }
      const owners = body.owner !== undefined ? await staffUsernames() : [];
      const result = await pipeline.updateOpp(opp.id, body, body.version, session.username, owners);
      if (result.error) {
        const status = { not_found: 404, version_conflict: 409, open_opportunity_exists: 409 }[result.error] || 400;
        res.status(status).json({ error: result.error, opp: result.error === "version_conflict" ? result.opp : undefined });
        return;
      }
      res.status(200).json({ opp: result.opp, unchanged: !!result.unchanged });
      return;
    }

    /* ------------------------------ Backfill ---------------------------- */
    if (r === "backfill") {
      if (session.role !== "owner") {
        res.status(403).json({ error: "forbidden" });
        return;
      }
      if (req.method === "GET") {
        res.status(200).json({ plan: await crm.backfillPlan(), store: store.describe().database });
        return;
      }
      if (req.method === "POST") {
        const body = parseBody(req);
        if (body.confirm !== "VINCULAR") {
          res.status(400).json({ error: "confirmation_required" });
          return;
        }
        res.status(200).json({ result: await crm.backfillRun(session.username, BACKFILL_BATCH) });
        return;
      }
    }

    res.status(r ? 405 : 400).json({ error: r ? "method_not_allowed" : "resource_required" });
  } catch (err) {
    console.error("crm request failed", r, err && err.message);
    res.status(503).json({ error: "crm_unavailable" });
  }
};
