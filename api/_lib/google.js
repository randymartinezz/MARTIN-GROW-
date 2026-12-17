"use strict";

/* ====================================================================
   Google Calendar + Sheets client — user OAuth2 (refresh token), NOT a
   service account.

   Why OAuth2 here: MARTIN GROW® is a single business connecting ITS OWN
   personal/business Google Calendar — exactly the case Google's
   "offline access" OAuth2 flow is designed for (authorize once, get a
   refresh token, act as that real user indefinitely after). A service
   account was used in an earlier draft of this file, but that's the
   wrong tool for this job: a bare service account (no Google Workspace
   domain-wide delegation, which MARTIN GROW almost certainly doesn't
   have as a non-Workspace account) cannot reliably send attendee
   invitations or guarantee Meet-link creation on a personal calendar —
   exactly the features this flow needs (invitations + Meet links).
   Acting as the real, authorized user via OAuth2 has none of that
   limitation, at the cost of one manual one-time consent step — see
   /api/oauth/start.js and /api/oauth/callback.js, and the setup
   checklist in CONFIGURATION.md.

   Requires (see CONFIGURATION.md for where each one comes from):
     GOOGLE_OAUTH_CLIENT_ID
     GOOGLE_OAUTH_CLIENT_SECRET
     GOOGLE_OAUTH_REFRESH_TOKEN      (produced by the one-time consent flow)
     GOOGLE_CALENDAR_ID              ("primary" is almost always correct)
   Optional:
     GOOGLE_LEADS_SHEET_ID           (enables appendSheetRow)
     BOOKING_TIMEZONE                (defaults to America/Santo_Domingo)

   Zero npm dependencies — only the global `fetch` (Node 18+), so this
   stays a plain Vercel serverless function with no build step.
   ==================================================================== */

function isConfigured() {
  return Boolean(
    process.env.GOOGLE_OAUTH_CLIENT_ID &&
      process.env.GOOGLE_OAUTH_CLIENT_SECRET &&
      process.env.GOOGLE_OAUTH_REFRESH_TOKEN &&
      process.env.GOOGLE_CALENDAR_ID
  );
}

// Each serverless invocation is short-lived and commonly cold-started,
// so this isn't cached across requests — it's one extra token exchange
// per invocation, which is the normal cost of this flow without adding
// a persistent token cache.
async function getAccessToken() {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_OAUTH_CLIENT_ID,
      client_secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET,
      refresh_token: process.env.GOOGLE_OAUTH_REFRESH_TOKEN,
      grant_type: "refresh_token",
    }).toString(),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    // A 400 invalid_grant here almost always means the refresh token was
    // revoked (password change, 6 months of inactivity, or the consent
    // screen was redone) — book.js/availability.js surface this as a
    // graceful "not confirmed" rather than ever faking a success.
    throw new Error("google_token_error: " + res.status + " " + text);
  }
  const data = await res.json();
  return data.access_token;
}

async function freeBusy(timeMin, timeMax) {
  const token = await getAccessToken();
  const calendarId = process.env.GOOGLE_CALENDAR_ID;
  const res = await fetch("https://www.googleapis.com/calendar/v3/freeBusy", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify({
      timeMin,
      timeMax,
      timeZone: process.env.BOOKING_TIMEZONE || "America/Santo_Domingo",
      items: [{ id: calendarId }],
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error("google_freebusy_error: " + res.status + " " + text);
  }
  const data = await res.json();
  return (data.calendars && data.calendars[calendarId] && data.calendars[calendarId].busy) || [];
}

// Creates a calendar event with a Google Meet link and (since this acts
// as the real authorized user, not a bare service account) a proper
// attendee invitation — sendUpdates=all means the client gets Google's
// native invite email with the Meet link, same as if the business
// owner had created the event by hand.
async function createEvent({ summary, description, startISO, endISO, attendeeEmail }) {
  const token = await getAccessToken();
  const calendarId = process.env.GOOGLE_CALENDAR_ID;
  const timeZone = process.env.BOOKING_TIMEZONE || "America/Santo_Domingo";
  const requestId =
    (typeof crypto !== "undefined" && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) + Math.random();

  const body = {
    summary,
    description,
    start: { dateTime: startISO, timeZone },
    end: { dateTime: endISO, timeZone },
    conferenceData: {
      createRequest: { requestId, conferenceSolutionKey: { type: "hangoutsMeet" } },
    },
  };
  if (attendeeEmail) body.attendees = [{ email: attendeeEmail }];

  const res = await fetch(
    "https://www.googleapis.com/calendar/v3/calendars/" +
      encodeURIComponent(calendarId) +
      "/events?conferenceDataVersion=1&sendUpdates=all",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(body),
    }
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error("google_insert_error: " + res.status + " " + text);
  }
  return res.json();
}

// Appends one row to a Sheet shared with (or owned by) the same Google
// account this OAuth token acts as — reuses the one credential set
// already required for Calendar, so a lead log costs one extra env var
// (GOOGLE_LEADS_SHEET_ID), not a whole separate integration.
async function appendSheetRow(spreadsheetId, range, values) {
  const token = await getAccessToken();
  const res = await fetch(
    "https://sheets.googleapis.com/v4/spreadsheets/" +
      encodeURIComponent(spreadsheetId) +
      "/values/" +
      encodeURIComponent(range) +
      ":append?valueInputOption=RAW",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify({ values: [values] }),
    }
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error("google_sheets_error: " + res.status + " " + text);
  }
  return res.json();
}

module.exports = { isConfigured, getAccessToken, freeBusy, createEvent, appendSheetRow };
