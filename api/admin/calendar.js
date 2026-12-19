"use strict";

/* ====================================================================
   GET /api/admin/calendar?start=<ISO>&end=<ISO> — real Calendly events
   in a date window, plus meetings created by hand in the panel
   (source "manual", see _lib/crm-appointments.js). The Resumen page and
   the Calendario page both read this one endpoint.

   Calendly stays the source of truth: this reads live from Calendly's
   Scheduling API (organization scope, so it includes meetings booked
   directly in Calendly, not just through the site's funnel) rather
   than mirroring/duplicating events into our own store — so there is
   nothing to de-duplicate or keep in sync, and canceled/rescheduled
   events show up automatically because every call reflects Calendly's
   current state, not a snapshot. Each lead is correlated the same way
   api/calendly-webhook.js does: via the invitee's tracking.utm_content
   (set at Calendly-widget-init time in assets/js/main.js), looked up
   read-only against our own lead store — never written back here.
   ==================================================================== */

const store = require("../_lib/store");
const auth = require("../_lib/auth");
const crm = require("../_lib/crm");
const meetings = require("../_lib/crm-meetings");
const pipeline = require("../_lib/crm-pipeline");
const appointments = require("../_lib/crm-appointments");
const { calendlyFetch, getOrgUri, meetUrlFromLocation } = require("../_lib/calendly");

// Who a meeting belongs to, for the team-member filter: the owner of the
// contact's open deal, else the contact's owner.
async function ownerForContact(contactId, cache) {
  if (!contactId) return null;
  if (cache[contactId] !== undefined) return cache[contactId];
  const oppId = await store.cmd(["get", "crm:openopp:" + contactId]).catch(() => null);
  const opp = oppId ? await pipeline.getOpp(oppId).catch(() => null) : null;
  const contact = opp && opp.owner ? null : await crm.getContact(contactId).catch(() => null);
  cache[contactId] = (opp && opp.owner) || (contact && contact.owner) || null;
  return cache[contactId];
}

const MANUAL_STATUS = { programada: "active", realizada: "completed", cancelada: "canceled" };

// Meetings created in the panel, in the same shape as Calendly events.
async function manualEvents(startMs, endMs, ownerCache) {
  if (!store.isConfigured()) return [];
  const list = await appointments.listAppointments(startMs, endMs);
  return Promise.all(
    list.map(async (a) => {
      const c = await crm.getContact(a.contactId).catch(() => null);
      return {
        uuid: a.id,
        source: "manual",
        eventName: a.title,
        status: MANUAL_STATUS[a.status] || "active",
        startTime: a.startTime,
        endTime: a.endTime,
        meetUrl: a.meetUrl || null,
        inviteeName: c ? c.name : null,
        inviteeEmail: c ? c.email : null,
        leadId: null,
        company: c ? c.company || null : null,
        contactId: a.contactId,
        contactName: c ? c.name : null,
        matchedBy: "manual",
        owner: a.owner,
        oppId: a.oppId,
        notes: a.notes,
        followUpStatus: null,
        canceledReason: a.cancelReason || null,
        version: a.version,
        history: a.history,
      };
    })
  ).then((events) => {
    events.forEach((e) => { ownerCache[e.contactId] = ownerCache[e.contactId] || e.owner; });
    return events;
  });
}

const MAX_EVENT_PAGES = 3; // 100/page cap from Calendly — generous for a small-agency volume
const MAX_INVITEE_LOOKUPS = 150; // keeps this well under Calendly's lowest (Free-plan) rate limit
const ID_PATTERN = /^[a-z0-9-]{1,64}$/i;

async function listEvents(orgUri, apiToken, minStart, maxStart) {
  const events = [];
  let pageUrl =
    "https://api.calendly.com/scheduled_events?organization=" +
    encodeURIComponent(orgUri) +
    "&min_start_time=" +
    encodeURIComponent(minStart) +
    "&max_start_time=" +
    encodeURIComponent(maxStart) +
    "&count=100&sort=start_time:asc";
  for (let page = 0; page < MAX_EVENT_PAGES && pageUrl; page++) {
    const data = await calendlyFetch(pageUrl, apiToken);
    events.push.apply(events, data.collection || []);
    pageUrl = data.pagination && data.pagination.next_page;
  }
  return events;
}

async function primaryInvitee(eventUuid, apiToken) {
  const data = await calendlyFetch(
    "https://api.calendly.com/scheduled_events/" + eventUuid + "/invitees?count=5",
    apiToken
  );
  const list = data.collection || [];
  return list.find((inv) => inv.status === "active") || list[0] || null;
}

module.exports = async (req, res) => {
  if (req.method !== "GET") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  const session = await auth.requireRole(req, res, ["owner", "manager"]);
  if (!session) return;

  const start = typeof req.query.start === "string" ? req.query.start : "";
  const end = typeof req.query.end === "string" ? req.query.end : "";
  if (!start || isNaN(Date.parse(start)) || !end || isNaN(Date.parse(end))) {
    res.status(400).json({ error: "invalid_window" });
    return;
  }

  const ownerCache = {};
  let manual = [];
  try {
    manual = await manualEvents(Date.parse(start), Date.parse(end), ownerCache);
  } catch (err) {
    console.error("manual meetings read failed", err);
  }
  const sortAll = (list) => list.sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));

  const apiToken = process.env.CALENDLY_API_TOKEN;
  if (!apiToken) {
    res.status(200).json({ events: sortAll(manual), configured: false });
    return;
  }

  try {
    const orgUri = await getOrgUri(apiToken);
    if (!orgUri) {
      res.status(502).json({ error: "calendly_unexpected_response" });
      return;
    }
    const rawEvents = await listEvents(orgUri, apiToken, start, end);
    const withInvitees = rawEvents.slice(0, MAX_INVITEE_LOOKUPS);

    const invitees = await Promise.all(
      withInvitees.map((ev) => {
        const uuid = ev.uri.split("/").pop();
        return primaryInvitee(uuid, apiToken).catch(() => null);
      })
    );

    const events = await Promise.all(
      withInvitees.map(async (ev, i) => {
        const uuid = ev.uri.split("/").pop();
        const invitee = invitees[i];
        const utmContent = invitee && invitee.tracking && typeof invitee.tracking.utm_content === "string"
          ? invitee.tracking.utm_content.trim()
          : "";
        let leadId = null;
        let company = null;
        if (utmContent && ID_PATTERN.test(utmContent) && store.isConfigured()) {
          const lead = await store.getLead(utmContent).catch(() => null);
          if (lead) {
            leadId = utmContent;
            company = lead.company || null;
          }
        }
        // CRM: lead id first, then the invitee's exact email.
        let contactId = null;
        let matchedBy = null;
        let contactName = null;
        if (store.isConfigured()) {
          const r = await meetings.resolveContact(utmContent, invitee && invitee.email).catch(() => ({}));
          if (r.contactId) {
            const c = await crm.getContact(r.contactId).catch(() => null);
            if (c) {
              contactId = c.id;
              matchedBy = r.matchedBy;
              contactName = c.name || null;
              company = company || c.company || null;
            }
          }
        }
        const meeting = store.isConfigured() ? await meetings.getMeeting(uuid).catch(() => null) : null;
        const canceledReason =
          (ev.cancellation && ev.cancellation.reason) ||
          (invitee && invitee.cancellation && invitee.cancellation.reason) ||
          null;
        return {
          uuid,
          source: "calendly",
          owner: await ownerForContact(contactId, ownerCache),
          eventName: ev.name,
          status: ev.status,
          startTime: ev.start_time,
          endTime: ev.end_time,
          meetUrl: meetUrlFromLocation(ev.location),
          inviteeName: invitee ? invitee.name : null,
          inviteeEmail: invitee ? invitee.email : null,
          leadId,
          company,
          contactId,
          contactName,
          matchedBy,
          notes: meeting ? meeting.notes : "",
          followUpStatus: meeting ? meeting.followUpStatus : null,
          canceledReason,
        };
      })
    );

    res.status(200).json({ events: sortAll(events.concat(manual)), configured: true });
  } catch (err) {
    console.error("admin calendar fetch failed", err);
    // Calendly down: still show the panel's own meetings, and say so.
    res.status(200).json({ events: sortAll(manual), configured: true, calendlyError: "calendly_unreachable" });
  }
};
