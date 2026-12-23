"use strict";

/* ====================================================================
   Calendly bookings -> leads and CRM (used by api/calendly-webhook.js;
   api/lead.js shares the per-lead lock).

   Only signature-verified webhook payloads reach recordBooking and
   recordCancellation. Calendly stays the source of truth for times; this
   keeps the lead's booking status, the contact and the pipeline in step.

   Who a booking belongs to, most reliable first:
     1. tracking.utm_content = the application's lead id
     2. the booking it replaces (reschedule)
     3. the invitee's exact email = a contact's email. That contact's
        application is confirmed when it is still waiting for a booking.
     4. nobody known: a new lead with source "calendly", which gets its
        contact and opportunity like any application.

   Webhooks can be repeated or arrive out of order (Calendly retries for
   24 h), so each invitee has one record and every step can run twice.

   Keys
     crm:booking:<inviteeId>   { status: confirmed|canceled, leadId,
                                 contactId, applied, rescheduled, ... }
     crm:bookinglock:<id>      short lock (SET NX EX)
   ==================================================================== */

const store = require("./store");
const crm = require("./crm");

const LEAD_ID = /^[a-z0-9-]{1,64}$/i;
const LOCK_SECONDS = 20;
const LOCK_TRIES = 15;
const LOCK_WAIT_MS = 200;

function cmd(parts) {
  return store.cmd(parts);
}

function retentionDays() {
  return Number(process.env.LEAD_RETENTION_DAYS) || 400;
}

function text(v, max) {
  return typeof v === "string" ? v.replace(/[\r\n]+/g, " ").trim().slice(0, max) : "";
}

// Runs fn while holding a short lock, waiting for whoever has it.
async function withLock(id, fn) {
  const key = "crm:bookinglock:" + id;
  const token = Date.now().toString(36) + Math.random().toString(36).slice(2);
  let won = false;
  for (let i = 0; i < LOCK_TRIES && !won; i++) {
    if (i) await new Promise((r) => setTimeout(r, LOCK_WAIT_MS));
    won = (await cmd(["set", key, token, "NX", "EX", String(LOCK_SECONDS)])) === "OK";
  }
  if (!won) throw new Error("booking_in_progress");
  try {
    return await fn();
  } finally {
    if ((await cmd(["get", key]).catch(() => null)) === token) await cmd(["del", key]).catch(() => {});
  }
}

const withLeadLock = (leadId, fn) => withLock("lead:" + leadId, fn);

async function getBooking(id) {
  const raw = id ? await cmd(["get", "crm:booking:" + id]) : null;
  return raw ? JSON.parse(raw) : null;
}

async function saveBooking(id, booking) {
  if (id) await cmd(["set", "crm:booking:" + id, JSON.stringify(booking), "EX", String(retentionDays() * 86400)]);
}

function parse(data) {
  const utm = data.tracking && typeof data.tracking.utm_content === "string" ? data.tracking.utm_content.trim() : "";
  const event = data.scheduled_event || {};
  return {
    inviteeUri: text(data.uri, 300),
    inviteeId: crm.inviteeId(data.uri),
    eventUri: text(typeof data.event === "string" ? data.event : event.uri, 300),
    oldInviteeId: crm.inviteeId(data.old_invitee),
    leadId: LEAD_ID.test(utm) ? utm : "",
    email: crm.normalizeEmail(data.email),
    name: text(data.name, 120) || text([data.first_name, data.last_name].filter(Boolean).join(" "), 120),
    phone: text(data.text_reminder_number, 40),
    startTime: text(event.start_time, 40) || null,
    createdAt: isNaN(Date.parse(data.created_at)) ? new Date().toISOString() : new Date(data.created_at).toISOString(),
  };
}

// Returns { leadId } or { contactId } or {}.
async function findOwner(b) {
  if (b.leadId) {
    if (await store.getLead(b.leadId)) return { leadId: b.leadId };
    const contactId = await crm.contactIdForLead(b.leadId); // application past its retention
    if (contactId) return { contactId };
  }
  const old = await getBooking(b.oldInviteeId);
  if (old && old.leadId && (await store.getLead(old.leadId))) return { leadId: old.leadId };
  const contactId = (old && old.contactId) || (await crm.contactIdForEmail(b.email));
  const contact = contactId ? await crm.getContact(contactId) : null;
  if (!contact) return {};
  const leads = (await store.getLeadsByIds(contact.leadIds || [])).sort((x, y) => (x.receivedAt < y.receivedAt ? 1 : -1));
  const same = leads.find((l) => {
    const id = crm.inviteeId(l.calendlyInviteeUri);
    return id && (id === b.inviteeId || id === b.oldInviteeId);
  });
  if (same) return { leadId: same.id };
  if (leads[0] && !leads[0].calendlyConfirmed) return { leadId: leads[0].id };
  return { contactId };
}

// invitee.created
async function recordBooking(data) {
  const b = parse(data);
  if (!b.inviteeId) return { matched: false, reason: "no_invitee" };
  return withLock("invitee:" + b.inviteeId, async () => {
    const known = await getBooking(b.inviteeId);
    if (known && known.applied) return { matched: true, repeated: true };
    // Already replaced by a newer time: that booking's own event covers it.
    if (known && known.status === "canceled" && known.rescheduled) return { matched: true, superseded: true };

    const owner = await findOwner(b);
    const type = b.oldInviteeId ? "booking_rescheduled" : "booking_confirmed";
    const extra = { start: b.startTime };
    const confirmed = {
      calendlyConfirmed: true,
      calendlyEventUri: b.eventUri,
      calendlyInviteeUri: b.inviteeUri,
      calendlyConfirmedAt: new Date().toISOString(),
      calendlyCanceledAt: null,
      calendlyCancelReason: "",
      bookingStatus: "confirmed",
      bookingConfirmedVia: "calendly_webhook",
      serverVerified: true,
    };
    let leadId = owner.leadId || null;
    let contactId = owner.contactId || null;
    if (contactId) {
      await crm.recordContactBooking(contactId, b.inviteeId, type, Object.assign({ leadId: null, via: "webhook" }, extra));
    } else {
      const isNew = !leadId;
      if (isNew) {
        if (!b.email && !b.name) return { matched: false, reason: "no_identity" };
        leadId = "cal-" + b.inviteeId.toLowerCase();
      }
      contactId = await withLeadLock(leadId, async () => {
        const base = (await store.getLead(leadId)) || {
          receivedAt: b.createdAt,
          name: b.name,
          email: b.email,
          phone: b.phone,
          company: "",
          industry: "",
          stage: "",
          objectives: [],
          timeline: "",
          instagram: "",
          website: "",
          source: "calendly",
          whatsappConsent: false,
          whatsappConsentedAt: "",
          whatsappConsentVersion: "",
          status: "booked_without_application",
          salesStatus: "nuevo",
          notes: "",
        };
        const lead = Object.assign({}, base, confirmed);
        await store.saveLead(leadId, lead, retentionDays());
        if (isNew) await store.addLeadToIndex(leadId, Date.parse(b.createdAt));
        await store.markLeadConfirmed(leadId);
        return crm.confirmLeadBooking(leadId, lead, "webhook", type, extra);
      });
    }
    const booking = { status: "confirmed", applied: true, leadId, contactId, eventUri: b.eventUri, startTime: b.startTime };
    // The cancellation arrived first: apply it now, on top.
    if (known && known.status === "canceled") await applyCancellation(b, booking, known.reason, known.by);
    await saveBooking(b.inviteeId, booking);
    return { matched: true };
  });
}

// Marks `booking` canceled. The lead changes only if this is still its
// current booking. The deal's stage is left for the team to decide, as with
// a meeting canceled in the panel.
async function applyCancellation(b, booking, reason, by) {
  if (booking.leadId) {
    await withLeadLock(booking.leadId, async () => {
      const lead = await store.getLead(booking.leadId);
      if (!lead || crm.inviteeId(lead.calendlyInviteeUri) !== b.inviteeId) return;
      await store.saveLead(booking.leadId, Object.assign({}, lead, {
        calendlyConfirmed: false,
        bookingStatus: "canceled",
        calendlyCanceledAt: new Date().toISOString(),
        calendlyCancelReason: reason,
        serverVerified: true,
      }), retentionDays());
      await store.unmarkLeadConfirmed(booking.leadId);
    });
  }
  if (booking.contactId) {
    await crm.logActivity(booking.contactId, "booking_canceled", "calendly", { leadId: booking.leadId, start: booking.startTime, reason, canceledBy: by });
  }
  booking.status = "canceled";
  booking.reason = reason;
  booking.by = by;
}

// invitee.canceled (also sent for the old time of a reschedule)
async function recordCancellation(data) {
  const b = parse(data);
  if (!b.inviteeId) return { matched: false, reason: "no_invitee" };
  const c = data.cancellation || {};
  const reason = text(c.reason, 300);
  const by = text(c.canceler_type, 20);
  return withLock("invitee:" + b.inviteeId, async () => {
    let booking = await getBooking(b.inviteeId);
    if (booking && booking.status === "canceled") return { matched: true, repeated: true };
    if (data.rescheduled === true) {
      // Not a lost meeting: the new time's invitee.created updates the lead.
      await saveBooking(b.inviteeId, Object.assign({ applied: false, leadId: null, contactId: null }, booking, { status: "canceled", rescheduled: true }));
      return { matched: true, rescheduled: true };
    }
    if (!booking) {
      // Booked before these records existed, or confirmed only by the
      // browser so far: find the lead that holds this exact booking.
      const owner = await findOwner(b);
      const lead = owner.leadId ? await store.getLead(owner.leadId) : null;
      if (lead && crm.inviteeId(lead.calendlyInviteeUri) === b.inviteeId) {
        booking = { applied: true, leadId: owner.leadId, contactId: await crm.contactIdForLead(owner.leadId), eventUri: b.eventUri, startTime: b.startTime };
      }
    }
    if (!booking) {
      // The booking itself hasn't arrived yet: remember this for when it does.
      await saveBooking(b.inviteeId, { status: "canceled", applied: false, reason, by });
      return { matched: false };
    }
    await applyCancellation(b, booking, reason, by);
    await saveBooking(b.inviteeId, booking);
    return { matched: true };
  });
}

module.exports = { withLeadLock, recordBooking, recordCancellation };
