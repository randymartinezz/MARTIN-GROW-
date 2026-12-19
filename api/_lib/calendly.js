"use strict";

/* ====================================================================
   Read-only Calendly Scheduling API helpers (shared by the admin
   calendar and the CRM contact profile). Calendly stays the source of
   truth for times and booking status; nothing here writes to Calendly.
   ==================================================================== */

function token() {
  return process.env.CALENDLY_API_TOKEN || null;
}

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

function meetUrlFromLocation(location) {
  if (!location || location.type !== "google_conference") return null;
  return location.status === "pushed" ? location.join_url || null : null;
}

// Every meeting (any status) booked by this invitee email, newest first.
// Calendly's own exact-email filter; returns { configured, events }.
async function eventsForInviteeEmail(email) {
  const apiToken = token();
  if (!apiToken) return { configured: false, events: [] };
  const orgUri = await getOrgUri(apiToken);
  const url =
    "https://api.calendly.com/scheduled_events?organization=" + encodeURIComponent(orgUri) +
    "&invitee_email=" + encodeURIComponent(email) + "&count=50&sort=start_time:desc";
  const data = await calendlyFetch(url, apiToken);
  const events = (data.collection || []).map((ev) => ({
    uuid: ev.uri.split("/").pop(),
    eventName: ev.name,
    status: ev.status,
    startTime: ev.start_time,
    endTime: ev.end_time,
    meetUrl: meetUrlFromLocation(ev.location),
    canceledReason: (ev.cancellation && ev.cancellation.reason) || null,
  }));
  return { configured: true, events };
}

module.exports = { token, calendlyFetch, getOrgUri, meetUrlFromLocation, eventsForInviteeEmail };
