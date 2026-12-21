"use strict";

/* ====================================================================
   Lead notification email via Resend's REST API (plain fetch, no SDK
   dependency, so this needs no package.json / build step either).

   Requires:
     RESEND_API_KEY
     LEAD_NOTIFY_EMAIL      — where new-lead notifications are sent
   Optional:
     RESEND_FROM_EMAIL      — must be on a domain verified in Resend
   ==================================================================== */

function isConfigured() {
  return Boolean(process.env.RESEND_API_KEY && process.env.LEAD_NOTIFY_EMAIL);
}

async function sendLeadEmail({ subject, text }) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + process.env.RESEND_API_KEY,
    },
    body: JSON.stringify({
      from: process.env.RESEND_FROM_EMAIL || "Mvrtin Grow® <leads@martingrow.com>",
      to: [process.env.LEAD_NOTIFY_EMAIL],
      subject,
      text,
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error("resend_error: " + res.status + " " + body);
  }
  return res.json();
}

// Internal staff notification (Prospección handoff) to one address.
// Same provider and sender as the lead email; never sent to prospects.
async function sendInternalEmail({ to, subject, text }) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + process.env.RESEND_API_KEY,
    },
    body: JSON.stringify({
      from: process.env.RESEND_FROM_EMAIL || "Mvrtin Grow® <leads@martingrow.com>",
      to: [to],
      subject,
      text,
    }),
  });
  if (!res.ok) throw new Error("resend_error: " + res.status);
  return res.json();
}

module.exports = { isConfigured, sendLeadEmail, sendInternalEmail };
