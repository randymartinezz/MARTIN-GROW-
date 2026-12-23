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

   Follow-ups and meetings (Phase C)
   GET   r=tasks&view=open|overdue|done   tasks (sales: only their own)
   POST  r=task {title, notes?, owner?, dueDate?, contactId?, oppId?}
   PATCH r=task {id, version, title?, notes?, owner?, dueDate?, status?}
   PATCH r=meeting {uuid, notes?, followUpStatus?}   the meeting's contact
                                     is resolved server-side from Calendly
                                     (lead id, then exact email)
   r=contact also returns the contact's tasks and Calendly meetings.

   Won deal -> onboarding (Phase D; owner, manager only)
   PATCH r=payment {id, version, status, note?}   payment status recorded by
                                     hand; never changes the sales stage
   GET   r=onboarding                existing client projects (for linking)
   POST  r=onboarding {oppId, version, action:"save", scope?,
                       agreedStartDate?, scopeConfirmed?, requirementsReceived?}
   POST  r=onboarding {oppId, version, action:"create", clientId,
                       businessName?, template?, username?, password?}
   POST  r=onboarding {oppId, version, action:"link", clientId}
   Creating or linking needs a won deal with scope, agreed start date and
   both confirmations; one project per deal and one deal per project.

   Refinement
   GET   r=overview&period=month|30d|quarter|year|all
                                     adds executive figures: open pipeline
                                     value, closed sales value in the
                                     period, active deals (see
                                     pipeline.executiveSummary)
   POST  r=contact {name?, company?, email?, phone?, industry?, website?}
                                     contact added by hand (same duplicate
                                     rules; 409 email_exists + contactId)
   POST  r=appointment {contactId, start, durationMinutes?, title?,
                        owner?, meetUrl?, notes?}        owner, manager
   PATCH r=appointment {id, version, action, ...}        owner, manager
                                     action: update | reschedule | cancel |
                                     complete | reopen. Internal only: no
                                     email, invite or Calendly call.

   Access, enforced here for every resource:
     owner, manager  everything above (backfill: owner only)
     sales           only contacts they own or that have a deal they own,
                     and only their own deals; can't reassign owners, can't
                     see the review list, the backfill or other reps' data
     clients         never (separate cookie, see _lib/auth.js)
   ==================================================================== */

const comms = require("../_lib/int-comms");
const outreach = require("../_lib/outreach");
const store = require("../_lib/store");
const auth = require("../_lib/auth");
const crm = require("../_lib/crm");
const pipeline = require("../_lib/crm-pipeline");
const tasks = require("../_lib/crm-tasks");
const meetings = require("../_lib/crm-meetings");
const calendly = require("../_lib/calendly");
const onboarding = require("../_lib/crm-onboarding");
const appointments = require("../_lib/crm-appointments");

const STAFF_ROLES = ["owner", "manager", "sales"];
const BACKFILL_BATCH = 40;

// Periods for the executive overview, in the agency's time zone
// (America/Santo_Domingo, UTC-4 all year). "all" has no start.
const PERIODS = ["month", "30d", "quarter", "year", "all"];
function periodStart(period) {
  const today = tasks.localToday();
  const [y, m] = today.split("-").map(Number);
  const pad = (n) => String(n).padStart(2, "0");
  if (period === "month") return y + "-" + pad(m) + "-01";
  if (period === "quarter") return y + "-" + pad(Math.floor((m - 1) / 3) * 3 + 1) + "-01";
  if (period === "year") return y + "-01-01";
  if (period === "30d") {
    const d = new Date(Date.parse(today + "T12:00:00Z") - 29 * 86400000);
    return d.toISOString().slice(0, 10);
  }
  return null;
}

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

// The contact's Calendly meetings (exact invitee email, or booked from one
// of their applications), with our notes.
// Never fails the profile: reports why meetings are missing instead.
async function contactMeetings(contact, leads) {
  // Bookings Calendly itself confirmed for this contact's applications: the
  // visitor may have typed a different email in Calendly.
  const known = Array.from(new Set(leads
    .filter((l) => l.serverVerified)
    .map((l) => (/\/scheduled_events\/([A-Za-z0-9-]{8,64})$/.exec(l.calendlyEventUri || "") || [])[1])
    .filter(Boolean)));
  if (!contact.email && !known.length) return { status: "no_email", events: [] };
  if (!calendly.token()) return { status: "not_configured", events: [] };
  try {
    const r = await calendly.eventsForInvitee(contact.email, known);
    const notes = await meetings.getMeetings(r.events.map((e) => e.uuid));
    return {
      status: "ok",
      events: r.events.map((e, i) => Object.assign({}, e, {
        notes: notes[i] ? notes[i].notes : "",
        followUpStatus: notes[i] ? notes[i].followUpStatus : null,
      })),
    };
  } catch (err) {
    return { status: "unavailable", events: [] };
  }
}

// Resolves which contact a Calendly meeting belongs to, from Calendly
// itself (never from what the browser says).
async function meetingContact(uuid) {
  const apiToken = calendly.token();
  if (!apiToken) return { error: "calendly_not_configured" };
  const data = await calendly.calendlyFetch("https://api.calendly.com/scheduled_events/" + encodeURIComponent(uuid) + "/invitees?count=5", apiToken);
  const list = data.collection || [];
  const inv = list.find((x) => x.status === "active") || list[0] || null;
  if (!inv) return { contactId: null };
  const utm = inv.tracking && typeof inv.tracking.utm_content === "string" ? inv.tracking.utm_content.trim() : "";
  return meetings.resolveContact(utm, inv.email);
}

function taskView(t, names) {
  return Object.assign({}, t, { contactName: t.contactId ? names[t.contactId] || "" : "" });
}

async function contactNames(ids) {
  const names = {};
  await Promise.all(
    Array.from(new Set(ids.filter(Boolean))).map(async (id) => {
      const c = await crm.getContact(id);
      if (c) names[id] = c.name || c.email || c.company || "";
    })
  );
  return names;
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
      const leads = await store.getLeadsByIds(contact.leadIds || []);
      const [company, activity, duplicates, contactTasks, booked, manual, links] = await Promise.all([
        contact.companyId ? crm.getCompany(contact.companyId) : null,
        crm.listActivity(contact.id, 100),
        isSales(session) ? [] : Promise.all((contact.possibleDuplicateOf || []).map((id) => crm.getContact(id))),
        tasks.listTasksForContact(contact.id),
        contactMeetings(contact, leads),
        isSales(session) ? [] : appointments.listForContact(contact.id),
        comms.getLinks("contact", contact.id),
      ]);
      const waNumber = comms.waNumber(contact.phone);
      const whatsappBlocked = await outreach.contactBlock(waNumber, activity);
      res.status(200).json({
        contact,
        company,
        // Applications still within their retention window. Answers of
        // expired ones remain in contact.qualification.
        leads,
        opportunities: opps,
        tasks: contactTasks,
        meetings: booked.events,
        meetingsStatus: booked.status,
        appointments: manual,
        activity,
        duplicates: duplicates.filter(Boolean).map(summary),
        // WhatsApp (wa.me number) and the contact's group / Dropbox links.
        // Closed when its Astra prospect may not be contacted.
        whatsapp: whatsappBlocked ? null : waNumber,
        whatsappBlocked,
        links,
      });
      return;
    }

    /* ---------------- WhatsApp follow-ups and links ------------------- */
    // A follow-up sent from the person's own WhatsApp, registered by hand
    // (nothing is sent from here).
    if (req.method === "POST" && r === "whatsapp") {
      const body = parseBody(req);
      const contact = await crm.getContact(String(body.contactId || ""));
      if (!contact || !(await canSeeContact(session, contact))) return deny(res);
      const templates = await comms.getTemplates();
      const tpl = body.templateId ? templates.list.find((t) => t.id === body.templateId) : null;
      const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";
      const entry = await crm.logActivity(contact.id, "whatsapp_followup", session.username, { template: tpl ? tpl.name : null, category: tpl ? tpl.category : null, note });
      res.status(200).json({ entry });
      return;
    }

    if (req.method === "PATCH" && r === "links") {
      if (isSales(session)) return deny(res);
      const body = parseBody(req);
      const contact = await crm.getContact(String(body.contactId || ""));
      if (!contact) return deny(res);
      const result = await comms.setLinks("contact", contact.id, body, session.username);
      if (result.error) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.status(200).json({ links: result.links });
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

    if (req.method === "POST" && r === "contact") {
      const body = parseBody(req);
      const result = await crm.createManualContact(Object.assign({}, body, { owner: isSales(session) ? session.username : null }), session.username);
      if (result.error) {
        // A sales rep only learns the email exists, not whose contact it is.
        const existing = result.error === "email_exists" && !isSales(session) ? result.contactId : undefined;
        res.status(result.error === "email_exists" ? 409 : 400).json({ error: result.error, contactId: existing });
        return;
      }
      res.status(200).json({ contact: summary(result.contact) });
      return;
    }

    /* --------------------------- Manual meetings -------------------------- */
    if (r === "appointment") {
      if (isSales(session)) {
        res.status(403).json({ error: "forbidden" });
        return;
      }
      const body = parseBody(req);
      const owners = await staffUsernames();
      const ERR = { not_found: 404, contact_not_found: 404, version_conflict: 409, duplicate_meeting: 409 };
      let result;
      if (req.method === "POST") result = await appointments.createAppointment(body, session.username, owners);
      else if (req.method === "PATCH") {
        if (body.version === undefined) {
          res.status(400).json({ error: "version_required" });
          return;
        }
        result = await appointments.updateAppointment(String(body.id || ""), body, body.version, session.username, owners);
      } else {
        res.status(405).json({ error: "method_not_allowed" });
        return;
      }
      if (result.error) {
        res.status(ERR[result.error] || 400).json({ error: result.error, appointment: result.error === "version_conflict" ? result.appointment : undefined });
        return;
      }
      res.status(200).json({ appointment: result.appointment, unchanged: !!result.unchanged });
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
      let open = await tasks.listOpenTasks();
      if (isSales(session)) open = open.filter((t) => t.owner === session.username);
      const period = PERIODS.indexOf(req.query.period) !== -1 ? req.query.period : "month";
      const sinceMs = periodStart(period) ? Date.parse(periodStart(period) + "T00:00:00-04:00") : 0;
      // Collected and still owed on the deals won in the period, only for
      // accounts with access to Finanzas (same records as Finanzas).
      const finAccess = require("../_lib/finance").access(await store.getUser(session.username));
      const wonPosition = finAccess.ver || finAccess.ingresos
        ? await require("../_lib/finance-commercial").wonDealsPosition(opps, sinceMs)
        : null;
      res.status(200).json({
        wonPosition,
        scope: isSales(session) ? "mine" : "all",
        period,
        periodStart: periodStart(period),
        executive: pipeline.executiveSummary(opps, periodStart(period) ? Date.parse(periodStart(period) + "T00:00:00-04:00") : 0),
        summary: pipeline.summarize(opps),
        tasks: tasks.taskSummary(open, tasks.localToday()),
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
      body.source = "manual";
      // Set only by the confirmed-contact transition, never from the form.
      delete body.contactChannel;
      delete body.astraProspectId;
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
        const status = { not_found: 404, version_conflict: 409, open_opportunity_exists: 409, deal_has_project: 409 }[result.error] || 400;
        res.status(status).json({ error: result.error, opp: result.error === "version_conflict" ? result.opp : undefined });
        return;
      }
      res.status(200).json({ opp: result.opp, unchanged: !!result.unchanged });
      return;
    }

    /* ----------------------------- Follow-ups ---------------------------- */
    if (req.method === "GET" && r === "tasks") {
      const view = String(req.query.view || "open");
      let list = view === "done" ? await tasks.listDoneTasks(tasks.DONE_LIST_CAP) : await tasks.listOpenTasks();
      if (isSales(session)) list = list.filter((t) => t.owner === session.username);
      if (view === "overdue") {
        const today = tasks.localToday();
        list = list.filter((t) => t.dueDate && t.dueDate < today);
      }
      const names = await contactNames(list.map((t) => t.contactId));
      res.status(200).json({ tasks: list.map((t) => taskView(t, names)), today: tasks.localToday() });
      return;
    }

    if (req.method === "POST" && r === "task") {
      const body = parseBody(req);
      if (body.contactId) {
        const contact = await crm.getContact(String(body.contactId));
        if (!contact || !(await canSeeContact(session, contact))) return deny(res);
      }
      if (body.oppId) {
        const opp = await pipeline.getOpp(String(body.oppId));
        if (!opp || (isSales(session) && opp.owner !== session.username)) return deny(res);
      }
      if (isSales(session)) body.owner = session.username;
      else if (body.owner) {
        const owners = await staffUsernames();
        body.owner = String(body.owner).toLowerCase();
        if (owners.indexOf(body.owner) === -1) {
          res.status(400).json({ error: "invalid_owner" });
          return;
        }
      } else body.owner = session.username;
      const result = await tasks.createTask(body, session.username);
      if (result.error) {
        res.status(/not_found/.test(result.error) ? 404 : 400).json({ error: result.error });
        return;
      }
      res.status(200).json({ task: result.task });
      return;
    }

    if (req.method === "PATCH" && r === "task") {
      const body = parseBody(req);
      if (body.version === undefined) {
        res.status(400).json({ error: "version_required" });
        return;
      }
      const task = await tasks.getTask(String(body.id || ""));
      if (!task || (isSales(session) && task.owner !== session.username)) return deny(res);
      if (isSales(session) && body.owner !== undefined && (body.owner || null) !== task.owner) {
        res.status(403).json({ error: "owner_change_forbidden" });
        return;
      }
      const owners = body.owner !== undefined ? await staffUsernames() : [];
      const result = await tasks.updateTask(task.id, body, body.version, session.username, owners);
      if (result.error) {
        res.status(result.error === "version_conflict" ? 409 : 400).json({ error: result.error, task: result.error === "version_conflict" ? result.task : undefined });
        return;
      }
      res.status(200).json({ task: result.task, unchanged: !!result.unchanged });
      return;
    }

    if (req.method === "PATCH" && r === "meeting") {
      const body = parseBody(req);
      const uuid = String(body.uuid || "");
      if (!/^[A-Za-z0-9-]{8,64}$/.test(uuid)) {
        res.status(400).json({ error: "invalid_meeting" });
        return;
      }
      const existing = await meetings.getMeeting(uuid);
      let contactId = existing && existing.contactId;
      if (!contactId) {
        const resolved = await meetingContact(uuid);
        if (resolved.error) {
          res.status(503).json({ error: resolved.error });
          return;
        }
        contactId = resolved.contactId;
      }
      if (isSales(session)) {
        const contact = contactId ? await crm.getContact(contactId) : null;
        if (!contact || !(await canSeeContact(session, contact))) return deny(res);
      }
      const result = await meetings.saveMeetingNotes(uuid, contactId, body, session.username);
      if (result.error) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.status(200).json({ meeting: result.meeting });
      return;
    }

    /* ----------------------- Won deal -> onboarding ---------------------- */
    if (r === "payment" || r === "onboarding") {
      if (isSales(session)) {
        res.status(403).json({ error: "forbidden" });
        return;
      }
      const ERR = {
        not_found: 404,
        project_not_found: 404,
        version_conflict: 409,
        client_id_exists: 409,
        user_exists: 409,
        project_linked_to_other_deal: 409,
        onboarding_already_linked: 409,
      };
      const reply = (result) => {
        if (result.error) {
          res.status(ERR[result.error] || 400).json({ error: result.error, opp: result.error === "version_conflict" ? result.opp : undefined });
          return;
        }
        res.status(200).json(result);
      };
      if (req.method === "PATCH" && r === "payment") {
        const body = parseBody(req);
        if (body.version === undefined) {
          res.status(400).json({ error: "version_required" });
          return;
        }
        return reply(await onboarding.setPayment(String(body.id || ""), body.status, body.note, body.version, session.username));
      }
      if (req.method === "GET" && r === "onboarding") {
        const ids = await store.listClientIds();
        const projects = [];
        for (const id of ids) {
          const p = await store.getProject(id);
          if (p) projects.push({ clientId: id, businessName: p.businessName || id, linkedOpportunityId: (p.crm && p.crm.opportunityId) || null });
        }
        res.status(200).json({ projects });
        return;
      }
      if (req.method === "POST" && r === "onboarding") {
        const body = parseBody(req);
        if (body.version === undefined) {
          res.status(400).json({ error: "version_required" });
          return;
        }
        const id = String(body.oppId || "");
        if (body.action === "save") return reply(await onboarding.saveOnboarding(id, body, body.version, session.username));
        if (body.action === "create") return reply(await onboarding.createProjectForOpp(id, body, body.version, session.username));
        if (body.action === "link") return reply(await onboarding.linkProjectToOpp(id, body.clientId, body.version, session.username));
        res.status(400).json({ error: "invalid_action" });
        return;
      }
    }

    /* ------------------------------ Backfill ----------------------------- */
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
