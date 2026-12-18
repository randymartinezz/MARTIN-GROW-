"use strict";

/* ====================================================================
   GET /api/admin/calendar?start=<ISO>&end=<ISO> — real Calendly events
   in a date window, for the admin dashboard's Calendario tab.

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

const MAX_EVENT_PAGES = 3; // 100/page cap from Calendly — generous for a small-agency volume
const MAX_INVITEE_LOOKUPS = 150; // keeps this well under Calendly's lowest (Free-plan) rate limit
const ID_PATTERN = /^[a-z0-9-]{1,64}$/i;

async function calendlyFetch(url, apiToken) {
  const res = await fetch(url, { headers: { Authorization: "Bearer " + apiToken } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error("calendly_request_failed");
    err.status = res.status;
    err.detail = data;
    throw err;
  }
  return data;
}

async function getOrgUri(apiToken) {
  const me = await calendlyFetch("https://api.calendly.com/users/me", apiToken);
  return me.resource && me.resource.current_organization;
}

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

function meetUrlFromLocation(location) {
  if (!location || location.type !== "google_conference") return null;
  return location.status === "pushed" ? location.join_url || null : null;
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

  const apiToken = process.env.CALENDLY_API_TOKEN;
  if (!apiToken) {
    res.status(200).json({ events: [], configured: false });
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
        const canceledReason =
          (ev.cancellation && ev.cancellation.reason) ||
          (invitee && invitee.cancellation && invitee.cancellation.reason) ||
          null;
        return {
          uuid,
          eventName: ev.name,
          status: ev.status,
          startTime: ev.start_time,
          endTime: ev.end_time,
          meetUrl: meetUrlFromLocation(ev.location),
          inviteeName: invitee ? invitee.name : null,
          inviteeEmail: invitee ? invitee.email : null,
          leadId,
          company,
          canceledReason,
        };
      })
    );

    res.status(200).json({ events, configured: true });
  } catch (err) {
    console.error("admin calendar fetch failed", err);
    res.status(502).json({ error: "calendly_unreachable" });
  }
};
