"use strict";

/* ====================================================================
   Apollo.io REST client (API v1) for Prospección. Plain fetch, no SDK.

   Requires APOLLO_API_KEY: a MASTER key (sequence enrollment and
   stopping a contact need one). It is only ever read from the
   environment and sent in the x-api-key header, never logged or
   returned to the browser.

   Apollo has no outbound webhooks for sequence events, so delivery,
   bounces, unsubscribes and replies are read back by polling
   GET /emailer_messages/search (see prospecting-sync.js).

   Write calls (createContact, addToSequence, stopInSequence) are only
   made by prospecting.js after its live-sending gate has passed; this
   module does not decide that by itself.
   ==================================================================== */

const BASE = "https://api.apollo.io/api/v1";

function key() {
  return process.env.APOLLO_API_KEY || "";
}

function isConfigured() {
  return Boolean(key());
}

function qs(params) {
  const parts = [];
  Object.keys(params || {}).forEach((k) => {
    const v = params[k];
    if (v === undefined || v === null || v === "") return;
    if (Array.isArray(v)) v.forEach((x) => parts.push(encodeURIComponent(k + "[]") + "=" + encodeURIComponent(x)));
    else parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(v));
  });
  return parts.length ? "?" + parts.join("&") : "";
}

class ApolloError extends Error {
  constructor(status, code) {
    super("apollo_error: " + status + (code ? " " + code : ""));
    this.status = status;
    this.code = code || "";
  }
}

async function request(method, path, { query, body } = {}) {
  if (!isConfigured()) throw new ApolloError(0, "not_configured");
  const res = await fetch(BASE + path + qs(query), {
    method,
    headers: {
      "x-api-key": key(),
      "Content-Type": "application/json",
      "Cache-Control": "no-cache",
      Accept: "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    // Only a short, non-sensitive error code is kept (no response body:
    // it can echo contact data).
    let code = "";
    try {
      const data = await res.json();
      code = String((data && (data.error_code || data.error)) || "").slice(0, 80);
    } catch (e) {
      code = "";
    }
    throw new ApolloError(res.status, code);
  }
  return res.json();
}

/* ------------------------------ Reads ------------------------------- */

async function listEmailAccounts() {
  const data = await request("GET", "/email_accounts");
  return (data.email_accounts || []).map((a) => ({ id: a.id, email: a.email, active: a.active !== false }));
}

async function searchSequences(name) {
  const data = await request("POST", "/emailer_campaigns/search", { body: { q_name: name || undefined, page: 1, per_page: 50 } });
  return (data.emailer_campaigns || []).map((s) => ({ id: s.id, name: s.name, active: Boolean(s.active), archived: Boolean(s.archived) }));
}

// One page of outreach emails for the given sequences. `range` is
// { mode: "completed_at" | "due_at", min: "YYYY-MM-DD", max? }.
async function searchMessages({ sequenceIds, stats, range, page }) {
  const query = { emailer_campaign_ids: sequenceIds, emailer_message_stats: stats, page: page || 1, per_page: 100 };
  if (range) {
    query.emailer_message_date_range_mode = range.mode || "completed_at";
    query["emailer_message_date_range[min]"] = range.min;
    if (range.max) query["emailer_message_date_range[max]"] = range.max;
  }
  const data = await request("GET", "/emailer_messages/search", { query });
  return { messages: data.emailer_messages || [], total: (data.pagination && data.pagination.total_entries) || null };
}

/* ------------------------------ Writes ------------------------------ */

// Creates (or, with run_dedupe, finds) the Apollo contact for a prospect.
async function createContact(p) {
  const parts = String(p.contactName || "").trim().split(/\s+/);
  const data = await request("POST", "/contacts", {
    body: {
      first_name: parts[0] || "",
      last_name: parts.slice(1).join(" "),
      email: p.email,
      title: p.role || undefined,
      organization_name: p.companyName || undefined,
      website_url: p.website || undefined,
      run_dedupe: true,
    },
  });
  const c = data.contact || {};
  if (!c.id) throw new ApolloError(200, "no_contact_id");
  return { id: c.id };
}

// Returns { added: [apolloContactId], skipped: { id: reason } } exactly
// as Apollo reports them; a contact only counts as enrolled when Apollo
// lists it in `contacts`.
async function addToSequence({ sequenceId, contactIds, emailAccountId }) {
  const data = await request("POST", "/emailer_campaigns/" + encodeURIComponent(sequenceId) + "/add_contact_ids", {
    query: {
      emailer_campaign_id: sequenceId,
      contact_ids: contactIds,
      send_email_from_email_account_id: emailAccountId,
      // Conservative: never override Apollo's own safeguards.
      sequence_no_email: "false",
      sequence_unverified_email: "false",
      sequence_active_in_other_campaigns: "false",
      sequence_finished_in_other_campaigns: "false",
    },
  });
  return {
    added: (data.contacts || []).map((c) => c.id),
    skipped: data.skipped_contact_ids || {},
  };
}

async function stopInSequence({ sequenceId, contactIds }) {
  await request("POST", "/emailer_campaigns/remove_or_stop_contact_ids", {
    query: { emailer_campaign_ids: [sequenceId], contact_ids: contactIds, mode: "stop" },
  });
  return { stopped: contactIds };
}

module.exports = {
  BASE,
  ApolloError,
  isConfigured,
  listEmailAccounts,
  searchSequences,
  searchMessages,
  createContact,
  addToSequence,
  stopInSequence,
};
