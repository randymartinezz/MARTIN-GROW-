"use strict";

/* ====================================================================
   Growth CRM — Phase A: unified contacts, companies and activity.

   Additive only. Lives in its own key namespace (crm:*) next to the
   existing lead:*, project:*, admin:* and client:* records, which are
   only ever READ here. A lead stays exactly what it was (one record per
   application, 400-day retention); a contact is the person behind one
   or more applications, kept without expiry, with a snapshot of the
   qualification answers so they survive the lead's own expiry.

   Keys
     crm:contact:<id>          contact JSON (see newContact)
     crm:contacts              zset, score = last activity time (ms)
     crm:email:<email>         -> contact id   (exact email = same person)
     crm:phone:<digits>        -> contact id   (phone match is only a hint)
     crm:lead:<leadId>         -> contact id   (makes linking idempotent)
     crm:company:<id>          company JSON
     crm:company:key:<key>     -> company id   (website domain or name)
     crm:companies             set of company ids
     crm:review                set of contact ids with a possible duplicate
     crm:activity:<contactId>  list, newest first, capped
     crm:activity:recent       list, newest first, capped (all contacts)

   Duplicate rule: only an exact (normalized) email links an
   application to an existing contact. A phone match with a different
   email creates a new contact flagged for manual review — two people
   can share a business phone, so that is never merged automatically.
   ==================================================================== */

const store = require("./store");

const ACTIVITY_CAP = 200;
const RECENT_CAP = 100;
const ID_PATTERN = /^[a-z0-9-]{1,64}$/i;

function cmd(parts) {
  return store.cmd(parts);
}

// Loaded lazily: crm-pipeline.js itself requires this module.
function pipeline() {
  return require("./crm-pipeline");
}

// Contacts that have no opportunity at all (linked before Phase B).
async function contactsWithoutOpportunity() {
  const ids = (await cmd(["zrange", "crm:contacts", "0", "-1"])) || [];
  const counts = await Promise.all(ids.map((id) => cmd(["scard", "crm:contact:" + id + ":opps"])));
  return ids.filter((id, i) => Number(counts[i] || 0) === 0);
}

function genId(prefix) {
  return prefix + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
}

function normalizeEmail(v) {
  if (typeof v !== "string") return "";
  const e = v.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 160 ? e : "";
}

// Digits only, last 10 (so "+1 809…" and "809…" match). Fewer than 8
// digits is too short to be a reliable hint. Only ever used to flag a
// possible duplicate, never to merge.
function normalizePhone(v) {
  if (typeof v !== "string") return "";
  const d = v.replace(/\D+/g, "");
  return d.length >= 8 && d.length <= 15 ? d.slice(-10) : "";
}

function websiteDomain(v) {
  if (typeof v !== "string" || !v.trim()) return "";
  let s = v.trim().toLowerCase();
  if (!/^https?:\/\//.test(s)) s = "https://" + s;
  try {
    const host = new URL(s).hostname.replace(/^www\./, "");
    if (!host.includes(".")) return "";
    // Social profiles and link-in-bio hosts are not a company's own site.
    if (/(^|\.)(instagram|facebook|tiktok|linktr|linkin\.bio|wa\.me|whatsapp|youtube|x|twitter)\./.test(host + ".")) return "";
    return host;
  } catch (err) {
    return "";
  }
}

function companyKey(name, website) {
  const domain = websiteDomain(website);
  if (domain) return "d:" + domain;
  const n = typeof name === "string"
    ? name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim()
    : "";
  return n.length >= 2 ? "n:" + n : "";
}

function qualificationFromLead(leadId, lead) {
  return {
    leadId,
    receivedAt: lead.receivedAt || null,
    stage: lead.stage || "",
    objectives: Array.isArray(lead.objectives) ? lead.objectives.slice(0, 3) : [],
    timeline: lead.timeline || "",
    source: lead.source || "",
    whatsappConsent: lead.whatsappConsent === true,
    whatsappConsentedAt: lead.whatsappConsentedAt || null,
  };
}

/* ------------------------------ Records ------------------------------ */

async function getJson(key) {
  const raw = await cmd(["get", key]);
  return raw ? JSON.parse(raw) : null;
}

async function setJson(key, value) {
  await cmd(["set", key, JSON.stringify(value)]);
}

async function getContact(id) {
  if (!ID_PATTERN.test(id || "")) return null;
  return getJson("crm:contact:" + id);
}

async function saveContact(contact) {
  await setJson("crm:contact:" + contact.id, contact);
}

async function touchContact(id, ms) {
  await cmd(["zadd", "crm:contacts", String(ms || Date.now()), id]);
}

async function getCompany(id) {
  if (!ID_PATTERN.test(id || "")) return null;
  return getJson("crm:company:" + id);
}

async function contactIdForLead(leadId) {
  return cmd(["get", "crm:lead:" + leadId]);
}

async function contactIdForEmail(email) {
  const e = normalizeEmail(email);
  return e ? cmd(["get", "crm:email:" + e]) : null;
}

/* ------------------------------ Activity ----------------------------- */

// type: contact_created | application | note | owner_changed |
//       contact_updated | sales_status | company_linked | duplicate_dismissed
async function logActivity(contactId, type, by, data) {
  const entry = {
    id: genId("act"),
    contactId,
    type,
    by: by || "system",
    at: new Date().toISOString(),
    data: data || {},
  };
  const json = JSON.stringify(entry);
  await cmd(["lpush", "crm:activity:" + contactId, json]);
  await cmd(["ltrim", "crm:activity:" + contactId, "0", String(ACTIVITY_CAP - 1)]);
  await cmd(["lpush", "crm:activity:recent", json]);
  await cmd(["ltrim", "crm:activity:recent", "0", String(RECENT_CAP - 1)]);
  await touchContact(contactId);
  return entry;
}

async function listActivity(contactId, limit) {
  const raw = (await cmd(["lrange", "crm:activity:" + contactId, "0", String((limit || 100) - 1)])) || [];
  return raw.map((r) => JSON.parse(r));
}

async function listRecentActivity(limit) {
  const raw = (await cmd(["lrange", "crm:activity:recent", "0", String((limit || 30) - 1)])) || [];
  return raw.map((r) => JSON.parse(r));
}

/* ------------------------------ Companies ---------------------------- */

// Finds the company for a name/website pair or creates it. Returns the
// company id, or null when there is nothing usable to key it on.
async function ensureCompany(name, website, industry, contactId) {
  const key = companyKey(name, website);
  if (!key) return null;
  let id = await cmd(["get", "crm:company:key:" + key]);
  let company = id ? await getCompany(id) : null;
  let dirty = false;
  if (!id) {
    const newId = genId("co");
    // NX: two applications for the same company arriving at once can't
    // create two company records.
    const won = await cmd(["set", "crm:company:key:" + key, newId, "NX"]);
    id = won === "OK" ? newId : await cmd(["get", "crm:company:key:" + key]);
    company = won === "OK" ? null : await getCompany(id);
  }
  if (!company) {
    company = {
      id,
      name: (name || "").slice(0, 160) || websiteDomain(website),
      website: (website || "").slice(0, 200),
      industry: (industry || "").slice(0, 80),
      contactIds: [],
      createdAt: new Date().toISOString(),
    };
    await cmd(["sadd", "crm:companies", id]);
    dirty = true;
  }
  if (contactId && company.contactIds.indexOf(contactId) === -1) {
    company.contactIds.push(contactId);
    if (!company.website && website) company.website = website.slice(0, 200);
    if (!company.industry && industry) company.industry = industry.slice(0, 80);
    dirty = true;
  }
  if (dirty) await setJson("crm:company:" + id, company);
  return id;
}

// Normalized company name -> company id, for every company. Companies with
// a website are keyed by domain only, so their name can't be looked up.
async function companyIdsByName() {
  const ids = (await cmd(["smembers", "crm:companies"])) || [];
  const out = {};
  (await Promise.all(ids.map((id) => getCompany(id)))).forEach((c) => {
    const key = c ? companyKey(c.name, "") : "";
    if (key) out[key.slice(2)] = c.id;
  });
  return out;
}

/* --------------------------- Linking a lead -------------------------- */

function newContact(id, leadId, lead) {
  const now = new Date().toISOString();
  return {
    id,
    name: lead.name || "",
    email: normalizeEmail(lead.email),
    phone: lead.phone || "",
    company: lead.company || "",
    companyId: null,
    industry: lead.industry || "",
    instagram: lead.instagram || "",
    website: lead.website || "",
    owner: null,
    leadIds: [leadId],
    qualification: [qualificationFromLead(leadId, lead)],
    possibleDuplicateOf: [],
    createdAt: lead.receivedAt || now,
    updatedAt: now,
    updatedBy: "system",
    version: 1,
  };
}

// Links one application (lead) to its contact, creating the contact if
// needed. Idempotent: linking the same lead twice returns the same
// contact without changes. Returns { contactId, created, linked, flagged }.
async function linkLead(leadId, lead, by, attempt) {
  attempt = attempt || 0;
  if (!ID_PATTERN.test(leadId || "") || !lead) throw new Error("invalid_lead");
  const already = await contactIdForLead(leadId);
  if (already) return { contactId: already, created: false, linked: false, flagged: false };

  const email = normalizeEmail(lead.email);
  const phone = normalizePhone(lead.phone);
  const receivedMs = Date.parse(lead.receivedAt) || Date.now();

  // 1. Exact email: same person, link to the existing contact.
  let contactId = email ? await cmd(["get", "crm:email:" + email]) : null;
  if (contactId) {
    let contact = await getContact(contactId);
    // The email was reserved by a concurrent request that hasn't saved
    // its contact yet: give it a moment instead of creating a second one.
    for (let i = 0; !contact && i < 3; i++) {
      await new Promise((r) => setTimeout(r, 150));
      contact = await getContact(contactId);
    }
    if (contact) {
      if (contact.leadIds.indexOf(leadId) === -1) contact.leadIds.push(leadId);
      contact.qualification = (contact.qualification || []).concat(qualificationFromLead(leadId, lead));
      // Fill gaps from the newer application; never overwrite what staff edited.
      ["name", "phone", "company", "industry", "instagram", "website"].forEach((k) => {
        if (!contact[k] && lead[k]) contact[k] = lead[k];
      });
      contact.updatedAt = new Date().toISOString();
      contact.version = (contact.version || 1) + 1;
      await saveContact(contact);
      await cmd(["set", "crm:lead:" + leadId, contactId]);
      if (phone && !(await cmd(["get", "crm:phone:" + phone]))) await cmd(["set", "crm:phone:" + phone, contactId]);
      await logActivity(contactId, "application", by, { leadId, receivedAt: lead.receivedAt || null });
      await pipeline().ensureOpenOppForApplication(contactId, lead, by);
      return { contactId, created: false, linked: true, flagged: false };
    }
  }

  // 2. New contact. Reserve the email first (NX) so two concurrent
  //    submissions with the same email can't both create a contact.
  contactId = genId("c");
  if (email) {
    const won = await cmd(["set", "crm:email:" + email, contactId, "NX"]);
    // Lost the race to a concurrent submission with the same email: link
    // to that contact instead (bounded, so it can never loop).
    if (won !== "OK" && attempt < 2) return linkLead(leadId, lead, by, attempt + 1);
    if (won !== "OK") throw new Error("email_reservation_conflict");
  }
  const contact = newContact(contactId, leadId, lead);

  // 3. Phone seen on a different contact: flag, don't merge.
  if (phone) {
    const phoneOwner = await cmd(["get", "crm:phone:" + phone]);
    if (phoneOwner && phoneOwner !== contactId) {
      contact.possibleDuplicateOf = [phoneOwner];
    } else if (!phoneOwner) {
      await cmd(["set", "crm:phone:" + phone, contactId, "NX"]);
    }
  }

  contact.companyId = await ensureCompany(lead.company, lead.website, lead.industry, contactId);
  await saveContact(contact);
  await cmd(["set", "crm:lead:" + leadId, contactId]);
  await touchContact(contactId, receivedMs);
  if (contact.possibleDuplicateOf.length) await cmd(["sadd", "crm:review", contactId]);
  await logActivity(contactId, "contact_created", by, { leadId, receivedAt: lead.receivedAt || null });
  await pipeline().ensureOpenOppForApplication(contactId, lead, by);
  return { contactId, created: true, linked: true, flagged: contact.possibleDuplicateOf.length > 0 };
}

/* ------------------------ Contact added by hand ----------------------- */

// For "Nueva oportunidad" with a person who never applied on the site.
// Same duplicate rules as an application: an existing email is refused
// (the existing contact is returned so the panel can use it instead);
// a phone seen on another contact only flags the new one for review.
async function createManualContact(fields, by) {
  const name = (clean(fields.name, 120) || "");
  const company = (clean(fields.company, 160) || "");
  if (!name && !company) return { error: "name_required" };
  const email = normalizeEmail(fields.email);
  if (fields.email && !email) return { error: "invalid_email" };
  const phone = normalizePhone(fields.phone);
  const id = genId("c");
  if (email) {
    const won = await cmd(["set", "crm:email:" + email, id, "NX"]);
    if (won !== "OK") return { error: "email_exists", contactId: await cmd(["get", "crm:email:" + email]) };
  }
  const now = new Date().toISOString();
  const contact = {
    id,
    name: name || company,
    email,
    phone: (clean(fields.phone, 40) || ""),
    company,
    companyId: null,
    industry: (clean(fields.industry, 80) || ""),
    instagram: "",
    website: (clean(fields.website, 200) || ""),
    owner: fields.owner || null,
    leadIds: [],
    qualification: [],
    possibleDuplicateOf: [],
    source: "manual",
    createdAt: now,
    updatedAt: now,
    updatedBy: by,
    version: 1,
  };
  if (phone) {
    const phoneOwner = await cmd(["get", "crm:phone:" + phone]);
    if (phoneOwner && phoneOwner !== id) contact.possibleDuplicateOf = [phoneOwner];
    else if (!phoneOwner) await cmd(["set", "crm:phone:" + phone, id, "NX"]);
  }
  contact.companyId = await ensureCompany(company, contact.website, contact.industry, id);
  await saveContact(contact);
  await touchContact(id);
  if (contact.possibleDuplicateOf.length) await cmd(["sadd", "crm:review", id]);
  await logActivity(id, "contact_created", by, { source: "manual" });
  return { contact };
}

/* ------------------------- Confirmed bookings ------------------------ */

const BOOKING_LOG_TTL = 400 * 86400;

// Records one confirmed booking on a contact: history entry, and the open
// deal moved to "Llamada agendada" when it is still in an earlier stage. A
// contact whose deals are all closed (or that has none) gets a new one, the
// same rule as a meeting created in the panel. `bookingKey` (Calendly's
// invitee id) makes it happen once, whether the visitor's browser, the
// webhook or both report the booking.
async function recordContactBooking(contactId, bookingKey, type, data) {
  const key = bookingKey ? "crm:bookinglog:" + bookingKey : null;
  if (key && (await cmd(["set", key, contactId, "NX", "EX", String(BOOKING_LOG_TTL)])) !== "OK") return false;
  try {
    await logActivity(contactId, type, "calendly", data);
    if (!(await pipeline().advanceForMeeting(contactId, "calendly"))) {
      const r = await pipeline().createOpp(contactId, { stage: "llamada_agendada", source: "calendly" }, "calendly");
      if (r.error === "open_opportunity_exists") await pipeline().advanceForMeeting(contactId, "calendly");
      else if (r.error) throw new Error(r.error);
    }
  } catch (err) {
    if (key) await cmd(["del", key]).catch(() => {}); // let a retry record it
    throw err;
  }
  return true;
}

// Calendly's invitee id, from the invitee URI ("" when there is none).
function inviteeId(uri) {
  const m = /\/invitees\/([A-Za-z0-9-]{8,64})$/.exec(typeof uri === "string" ? uri : "");
  return m ? m[1] : "";
}

// A confirmed Calendly booking for an application: links the application
// to its contact if that hasn't happened yet (older leads) and records the
// booking. Throws on failure, so the webhook can ask Calendly to retry.
async function confirmLeadBooking(leadId, lead, via, type, extra) {
  let contactId = await contactIdForLead(leadId);
  if (!contactId && lead) contactId = (await linkLead(leadId, lead, "calendly")).contactId;
  if (!contactId) return null;
  await recordContactBooking(contactId, inviteeId(lead && lead.calendlyInviteeUri), type || "booking_confirmed", Object.assign({ leadId, via }, extra));
  return contactId;
}

// Same, but never throws into the visitor's booking flow.
async function onBookingConfirmed(leadId, lead, via) {
  try {
    return await confirmLeadBooking(leadId, lead, via);
  } catch (err) {
    console.error("crm booking link failed", err && err.message);
    return null;
  }
}

/* ------------------------------ Backfill ----------------------------- */

// Reads every existing lead and reports what linking would do, without
// writing anything. Mirrors linkLead's rules exactly, in memory.
async function backfillPlan() {
  const ids = (await cmd(["zrange", "leads:index", "0", "-1"])) || []; // oldest first
  const leads = await store.getLeadsByIds(ids);
  const emailToContact = {};
  const phoneToContact = {};
  const companies = {};
  let alreadyLinked = 0;
  let newContacts = 0;
  let linkedToExisting = 0;
  let missingRecords = ids.length - leads.length;
  const flagged = [];
  const linkedLeadIds = await Promise.all(leads.map((l) => contactIdForLead(l.id)));

  for (let i = 0; i < leads.length; i++) {
    const lead = leads[i];
    if (linkedLeadIds[i]) {
      alreadyLinked++;
      continue;
    }
    const email = normalizeEmail(lead.email);
    const phone = normalizePhone(lead.phone);
    const existing = email ? emailToContact[email] || (await cmd(["get", "crm:email:" + email])) : null;
    if (existing) {
      linkedToExisting++;
      if (email) emailToContact[email] = existing;
      continue;
    }
    const pseudo = "new-" + i;
    newContacts++;
    if (email) emailToContact[email] = pseudo;
    if (phone) {
      const owner = phoneToContact[phone] || (await cmd(["get", "crm:phone:" + phone]));
      if (owner) flagged.push({ leadId: lead.id, name: lead.name || "", reason: "same_phone_different_email" });
      else phoneToContact[phone] = pseudo;
    }
    const key = companyKey(lead.company, lead.website);
    if (key) companies[key] = true;
  }

  return {
    leadsInIndex: ids.length,
    leadsReadable: leads.length,
    leadsExpiredOrMissing: missingRecords,
    alreadyLinked,
    contactsToCreate: newContacts,
    applicationsLinkedToExistingContact: linkedToExisting,
    companiesReferenced: Object.keys(companies).length,
    // Contacts already linked (Phase A) that still need their pipeline
    // opportunity; new contacts above get one as they are created.
    contactsWithoutOpportunity: (await contactsWithoutOpportunity()).length,
    flaggedForReview: flagged,
  };
}

// Links up to `limit` not-yet-linked leads, oldest first. Safe to call
// repeatedly: already-linked leads are skipped. Returns progress.
async function backfillRun(by, limit) {
  const ids = (await cmd(["zrange", "leads:index", "0", "-1"])) || [];
  const linkedBefore = await Promise.all(ids.map((id) => contactIdForLead(id)));
  const unlinked = ids.filter((id, i) => !linkedBefore[i]);
  // Leads past their 400-day retention are still in the index but have
  // no record: leave them out so they can't block progress.
  const exists = await Promise.all(unlinked.map((id) => cmd(["exists", "lead:" + id])));
  const pending = unlinked.filter((id, i) => Number(exists[i]) === 1);
  let processed = 0;
  let created = 0;
  let linked = 0;
  let flagged = 0;
  let skipped = 0;
  for (const id of pending.slice(0, limit)) {
    const lead = await store.getLead(id);
    processed++;
    if (!lead) {
      skipped++; // expired between the check and the read
      continue;
    }
    const r = await linkLead(id, lead, by);
    if (r.created) created++;
    else if (r.linked) linked++;
    if (r.flagged) flagged++;
  }
  let opportunities = 0;
  if (processed < limit) {
    for (const contactId of (await contactsWithoutOpportunity()).slice(0, limit - processed)) {
      const contact = await getContact(contactId);
      const leads = contact ? await store.getLeadsByIds(contact.leadIds || []) : [];
      const latest = leads.sort((a, b) => (a.receivedAt < b.receivedAt ? 1 : -1))[0] || {};
      if (await pipeline().ensureOpenOppForApplication(contactId, latest, by)) opportunities++;
      processed++;
    }
  }
  const leadsLeft = (await Promise.all(pending.map((id) => contactIdForLead(id)))).filter((c) => !c).length;
  const remaining = leadsLeft + (await contactsWithoutOpportunity()).length;
  return { processed, created, linkedToExisting: linked, flagged, skipped, opportunities, remaining };
}

/* ------------------------------- Queries ----------------------------- */

async function listContacts(limit) {
  const ids = (await cmd(["zrevrange", "crm:contacts", "0", String((limit || 500) - 1)])) || [];
  const contacts = await Promise.all(ids.map((id) => getContact(id)));
  return contacts.filter(Boolean);
}

async function countContacts() {
  return Number((await cmd(["zcard", "crm:contacts"])) || 0);
}

async function listReview() {
  const ids = (await cmd(["smembers", "crm:review"])) || [];
  const contacts = await Promise.all(ids.map((id) => getContact(id)));
  return contacts.filter(Boolean);
}

/* ------------------------------- Updates ----------------------------- */

const EDITABLE = {
  name: 120,
  phone: 40,
  company: 160,
  industry: 80,
  instagram: 200,
  website: 200,
};

function clean(v, max) {
  return typeof v === "string" ? v.slice(0, max).replace(/[\r\n]+/g, " ").trim() : null;
}

// Applies a staff edit. `expectedVersion` must match the stored version
// (optimistic lock) or the update is refused with "version_conflict".
// Returns { contact } or { error }.
async function updateContact(id, fields, expectedVersion, by, validOwners) {
  const contact = await getContact(id);
  if (!contact) return { error: "not_found" };
  if (Number(expectedVersion) !== Number(contact.version)) return { error: "version_conflict", contact };

  const changes = {};
  Object.keys(EDITABLE).forEach((k) => {
    if (fields[k] === undefined) return;
    const v = clean(fields[k], EDITABLE[k]);
    if (v === null) return;
    if (v !== contact[k]) changes[k] = { from: contact[k], to: v };
  });

  if (fields.email !== undefined) {
    const e = fields.email === "" ? "" : normalizeEmail(fields.email);
    if (fields.email !== "" && !e) return { error: "invalid_email" };
    if (e !== contact.email) {
      if (e) {
        const won = await cmd(["set", "crm:email:" + e, id, "NX"]);
        if (won !== "OK" && (await cmd(["get", "crm:email:" + e])) !== id) return { error: "email_in_use" };
      }
      if (contact.email && (await cmd(["get", "crm:email:" + contact.email])) === id) {
        await cmd(["del", "crm:email:" + contact.email]);
      }
      changes.email = { from: contact.email, to: e };
    }
  }

  if (fields.owner !== undefined) {
    const o = fields.owner === null || fields.owner === "" ? null : String(fields.owner).toLowerCase();
    if (o !== null && validOwners.indexOf(o) === -1) return { error: "invalid_owner" };
    if (o !== contact.owner) changes.owner = { from: contact.owner, to: o };
  }

  if (fields.dismissDuplicate) {
    if ((contact.possibleDuplicateOf || []).length) changes.possibleDuplicateOf = { from: contact.possibleDuplicateOf, to: [] };
  }

  if (!Object.keys(changes).length) return { contact, unchanged: true };

  Object.keys(changes).forEach((k) => {
    contact[k] = changes[k].to;
  });
  if (changes.company || changes.website) {
    contact.companyId = await ensureCompany(contact.company, contact.website, contact.industry, id);
  }
  contact.updatedAt = new Date().toISOString();
  contact.updatedBy = by;
  contact.version = (contact.version || 1) + 1;
  await saveContact(contact);
  if (changes.possibleDuplicateOf) await cmd(["srem", "crm:review", id]);

  if (changes.owner) await logActivity(id, "owner_changed", by, { from: changes.owner.from, to: changes.owner.to });
  if (changes.possibleDuplicateOf) await logActivity(id, "duplicate_dismissed", by, {});
  const fieldChanges = Object.keys(changes).filter((k) => k !== "owner" && k !== "possibleDuplicateOf");
  if (fieldChanges.length) await logActivity(id, "contact_updated", by, { fields: fieldChanges });
  return { contact };
}

async function addNote(contactId, text, by) {
  const contact = await getContact(contactId);
  if (!contact) return { error: "not_found" };
  const t = typeof text === "string" ? text.slice(0, 4000).trim() : "";
  if (!t) return { error: "empty_note" };
  const entry = await logActivity(contactId, "note", by, { text: t });
  return { entry };
}

module.exports = {
  createManualContact,
  onBookingConfirmed,
  confirmLeadBooking,
  recordContactBooking,
  inviteeId,
  normalizeEmail,
  normalizePhone,
  websiteDomain,
  companyKey,
  companyIdsByName,
  getContact,
  getCompany,
  contactIdForLead,
  contactIdForEmail,
  linkLead,
  backfillPlan,
  backfillRun,
  listContacts,
  countContacts,
  listReview,
  updateContact,
  addNote,
  logActivity,
  listActivity,
  listRecentActivity,
};
