"use strict";

/* ====================================================================
   Growth CRM — Phase C: our own layer on top of Calendly meetings.
   Calendly stays the source of truth for time and booking status (read
   live); this stores only what Calendly doesn't have: which CRM contact
   a meeting belongs to, meeting notes, and the follow-up status.

   Linking, most reliable first:
     1. utm_content = the lead id the booking widget was opened with
        (set by the site's funnel) -> that lead's contact
     2. the invitee's exact email = a contact's email
   Anything else stays unlinked; nothing is guessed from names.

   Keys
     crm:meeting:<calendlyEventUuid>   { uuid, contactId, notes,
                                         followUpStatus, updatedAt, updatedBy }
   ==================================================================== */

const store = require("./store");
const crm = require("./crm");

const UUID = /^[A-Za-z0-9-]{8,64}$/;
const LEAD_ID = /^[a-z0-9-]{1,64}$/i;
const FOLLOW_UP = ["pendiente", "hecho", "no_requiere"];

async function getMeeting(uuid) {
  if (!UUID.test(uuid || "")) return null;
  const raw = await store.cmd(["get", "crm:meeting:" + uuid]);
  return raw ? JSON.parse(raw) : null;
}

async function getMeetings(uuids) {
  return Promise.all(uuids.map((u) => getMeeting(u).catch(() => null)));
}

// Returns { contactId, matchedBy } or { contactId: null }.
async function resolveContact(utmContent, inviteeEmail) {
  if (utmContent && LEAD_ID.test(utmContent)) {
    const id = await crm.contactIdForLead(utmContent);
    if (id) return { contactId: id, matchedBy: "lead" };
  }
  if (inviteeEmail) {
    const id = await crm.contactIdForEmail(inviteeEmail);
    if (id) return { contactId: id, matchedBy: "email" };
  }
  return { contactId: null, matchedBy: null };
}

// fields: notes, followUpStatus. contactId is fixed on first save from
// the server-side resolution; the client can't point a meeting at an
// arbitrary contact.
async function saveMeetingNotes(uuid, contactId, fields, by) {
  if (!UUID.test(uuid || "")) return { error: "invalid_meeting" };
  const existing = (await getMeeting(uuid)) || { uuid, contactId: contactId || null, notes: "", followUpStatus: "pendiente" };
  const changed = [];
  if (fields.notes !== undefined) {
    const n = typeof fields.notes === "string" ? fields.notes.slice(0, 4000).trim() : "";
    if (n !== existing.notes) { existing.notes = n; changed.push("notes"); }
  }
  if (fields.followUpStatus !== undefined) {
    if (FOLLOW_UP.indexOf(fields.followUpStatus) === -1) return { error: "invalid_follow_up_status" };
    if (fields.followUpStatus !== existing.followUpStatus) { existing.followUpStatus = fields.followUpStatus; changed.push("followUpStatus"); }
  }
  if (!existing.contactId && contactId) existing.contactId = contactId;
  if (!changed.length) return { meeting: existing, unchanged: true };
  existing.updatedAt = new Date().toISOString();
  existing.updatedBy = by;
  await store.cmd(["set", "crm:meeting:" + uuid, JSON.stringify(existing)]);
  if (existing.contactId) {
    await crm.logActivity(existing.contactId, "meeting_updated", by, { meetingUuid: uuid, fields: changed, followUpStatus: existing.followUpStatus });
  }
  return { meeting: existing };
}

module.exports = { FOLLOW_UP, getMeeting, getMeetings, resolveContact, saveMeetingNotes };
