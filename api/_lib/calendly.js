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

// The organization of a token never changes, so each server instance asks
// for it once instead of before every calendar read. Only a real answer is
// kept: a failure is asked again next time.
const orgUris = new Map();
async function getOrgUri(apiToken) {
  if (orgUris.has(apiToken)) return orgUris.get(apiToken);
  const me = await calendlyFetch("https://api.calendly.com/users/me", apiToken);
  const uri = me.resource && me.resource.current_organization;
  if (uri) orgUris.set(apiToken, uri);
  return uri;
}

function meetUrlFromLocation(location) {
  if (!location || location.type !== "google_conference") return null;
  return location.status === "pushed" ? location.join_url || null : null;
}

function toMeeting(ev) {
  return {
    uuid: ev.uri.split("/").pop(),
    eventName: ev.name,
    status: ev.status,
    startTime: ev.start_time,
    endTime: ev.end_time,
    meetUrl: meetUrlFromLocation(ev.location),
    canceledReason: (ev.cancellation && ev.cancellation.reason) || null,
  };
}

// Every meeting (any status) booked by this invitee email, newest first
// (Calendly's own exact-email filter), plus `eventUuids`: meetings known to
// be this contact's although they were booked with another email.
// Returns { configured, events }.
async function eventsForInvitee(email, eventUuids) {
  const apiToken = token();
  if (!apiToken) return { configured: false, events: [] };
  let events = [];
  if (email) {
    const orgUri = await getOrgUri(apiToken);
    const url =
      "https://api.calendly.com/scheduled_events?organization=" + encodeURIComponent(orgUri) +
      "&invitee_email=" + encodeURIComponent(email) + "&count=50&sort=start_time:desc";
    events = ((await calendlyFetch(url, apiToken)).collection || []).map(toMeeting);
  }
  const missing = (eventUuids || []).filter((u) => !events.some((e) => e.uuid === u));
  const extra = await Promise.all(missing.map((u) =>
    calendlyFetch("https://api.calendly.com/scheduled_events/" + encodeURIComponent(u), apiToken)
      .then((d) => (d.resource ? toMeeting(d.resource) : null))
      .catch(() => null)
  ));
  events = events.concat(extra.filter(Boolean)).sort((a, b) => Date.parse(b.startTime) - Date.parse(a.startTime));
  return { configured: true, events };
}

module.exports = { token, calendlyFetch, getOrgUri, meetUrlFromLocation, eventsForInvitee };
