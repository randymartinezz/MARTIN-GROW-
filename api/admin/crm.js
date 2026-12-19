"use strict";

/* ====================================================================
   /api/admin/crm?r=<resource> — Growth CRM (Phase A: contacts).
   One function for every CRM resource, to keep the deployment's
   function count down.

   GET   r=contacts                  contact summaries, newest activity first
   GET   r=contact&id=<id>           full profile: contact, company, every
                                     application (lead) with its answers and
                                     booking status, activity history
   GET   r=activity                  recent activity across all contacts
   GET   r=review                    contacts flagged as possible duplicates
   GET   r=owners                    active staff usernames (for assignment)
   PATCH r=contact {id, version, name?, email?, phone?, company?,
                    industry?, instagram?, website?, owner?,
                    dismissDuplicate?}
   POST  r=note {contactId, text}
   GET   r=backfill                  owner: dry run over existing leads,
                                     writes nothing
   POST  r=backfill {confirm:"VINCULAR"}  owner: links the next batch of
                                     existing leads to contacts (repeatable,
                                     idempotent; lead records untouched)

   Access: owner + manager. Client sessions can't reach this at all
   (separate cookie, see _lib/auth.js).
   ==================================================================== */

const store = require("../_lib/store");
const auth = require("../_lib/auth");
const crm = require("../_lib/crm");

const STAFF_ROLES = ["owner", "manager"];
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

module.exports = async (req, res) => {
  const session = await auth.requireRole(req, res, STAFF_ROLES);
  if (!session) return;
  if (!store.isConfigured()) {
    res.status(503).json({ error: "store_not_configured" });
    return;
  }

  const r = (req.query && req.query.r) || "";
  try {
    if (req.method === "GET" && r === "contacts") {
      const [contacts, total, review] = await Promise.all([crm.listContacts(500), crm.countContacts(), crm.listReview()]);
      res.status(200).json({ contacts: contacts.map(summary), total, reviewCount: review.length });
      return;
    }

    if (req.method === "GET" && r === "contact") {
      const contact = await crm.getContact(String(req.query.id || ""));
      if (!contact) {
        res.status(404).json({ error: "not_found" });
        return;
      }
      const [company, leads, activity, duplicates] = await Promise.all([
        contact.companyId ? crm.getCompany(contact.companyId) : null,
        store.getLeadsByIds(contact.leadIds || []),
        crm.listActivity(contact.id, 100),
        Promise.all((contact.possibleDuplicateOf || []).map((id) => crm.getContact(id))),
      ]);
      res.status(200).json({
        contact,
        company,
        // Applications still within their retention window. Answers of
        // expired ones remain in contact.qualification.
        leads,
        activity,
        duplicates: duplicates.filter(Boolean).map(summary),
      });
      return;
    }

    if (req.method === "GET" && r === "activity") {
      res.status(200).json({ activity: await crm.listRecentActivity(30) });
      return;
    }

    if (req.method === "GET" && r === "review") {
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
      const owners = body.owner !== undefined ? await staffUsernames() : [];
      const result = await crm.updateContact(String(body.id || ""), body, body.version, session.username, owners);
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
      const result = await crm.addNote(String(body.contactId || ""), body.text, session.username);
      if (result.error) {
        res.status(result.error === "not_found" ? 404 : 400).json({ error: result.error });
        return;
      }
      res.status(200).json({ entry: result.entry });
      return;
    }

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
