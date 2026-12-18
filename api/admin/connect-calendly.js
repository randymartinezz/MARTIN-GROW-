"use strict";

/* ====================================================================
   POST /api/admin/connect-calendly — one-time Calendly webhook setup.

   Gated by ADMIN_SETUP_TOKEN (same secret as api/admin/setup.js), sent
   as the X-Setup-Token header — this is an infra/ops action, not a
   per-user one, so it reuses that pattern rather than requiring an
   Owner session.

   Reads CALENDLY_API_TOKEN from process.env (set directly in Vercel —
   a running function can read a "Sensitive" Vercel env var even
   though the CLI can't pull/export its value), registers the webhook
   subscription with Calendly, and stores the resulting signing key in
   Redis (api/_lib/store.js) rather than as a second Vercel env var —
   so this whole flow never needs the Vercel CLI or local access to
   either secret. The signing key itself is never included in this
   endpoint's response.
   ==================================================================== */

const crypto = require("crypto");
const store = require("../_lib/store");

function timingSafeTokenMatch(expected, provided) {
  if (typeof provided !== "string" || !expected) return false;
  const expectedBuf = Buffer.from(expected);
  const providedBuf = Buffer.from(provided);
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

async function getMe(apiToken) {
  const meRes = await fetch("https://api.calendly.com/users/me", {
    headers: { Authorization: "Bearer " + apiToken },
  });
  if (!meRes.ok) return null;
  return meRes.json();
}

module.exports = async (req, res) => {
  if (req.method !== "GET" && req.method !== "POST") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  if (!store.isConfigured()) {
    res.status(503).json({ error: "store_not_configured" });
    return;
  }

  const setupToken = process.env.ADMIN_SETUP_TOKEN;
  if (!timingSafeTokenMatch(setupToken, req.headers["x-setup-token"])) {
    res.status(403).json({ error: "invalid_setup_token" });
    return;
  }

  // GET — read-only diagnostic: lists existing webhook subscriptions for
  // this account without creating anything, so a retry never risks a
  // duplicate subscription.
  if (req.method === "GET") {
    const apiToken = process.env.CALENDLY_API_TOKEN;
    if (!apiToken) {
      res.status(400).json({ error: "token_not_configured" });
      return;
    }
    const me = await getMe(apiToken);
    const orgUri = me && me.resource && me.resource.current_organization;
    const userUri = me && me.resource && me.resource.uri;
    if (!orgUri || !userUri) {
      res.status(502).json({ error: "calendly_unexpected_response" });
      return;
    }
    const listUrl =
      "https://api.calendly.com/webhook_subscriptions?organization=" +
      encodeURIComponent(orgUri) +
      "&user=" +
      encodeURIComponent(userUri) +
      "&scope=user&count=100";
    const listRes = await fetch(listUrl, { headers: { Authorization: "Bearer " + apiToken } });
    const listData = await listRes.json().catch(() => ({}));
    res.status(listRes.ok ? 200 : 502).json(listData);
    return;
  }

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch (e) {
      body = {};
    }
  }
  body = body || {};

  const existing = await store.getCalendlyWebhookSigningKey();
  if (existing && body.force !== true) {
    res.status(409).json({ error: "already_configured" });
    return;
  }

  const apiToken = process.env.CALENDLY_API_TOKEN;
  if (!apiToken) {
    res.status(400).json({ error: "token_not_configured" });
    return;
  }

  const webhookUrl =
    process.env.CALENDLY_WEBHOOK_URL || "https://www.mvrtin.com/api/calendly-webhook";

  let me;
  try {
    const meRes = await fetch("https://api.calendly.com/users/me", {
      headers: { Authorization: "Bearer " + apiToken },
    });
    if (!meRes.ok) {
      res.status(502).json({ error: "calendly_users_me_failed", status: meRes.status });
      return;
    }
    me = await meRes.json();
  } catch (err) {
    res.status(502).json({ error: "calendly_unreachable" });
    return;
  }

  const userUri = me.resource && me.resource.uri;
  const orgUri = me.resource && me.resource.current_organization;
  if (!userUri || !orgUri) {
    res.status(502).json({ error: "calendly_unexpected_response" });
    return;
  }

  let createData;
  try {
    const createRes = await fetch("https://api.calendly.com/webhook_subscriptions", {
      method: "POST",
      headers: { Authorization: "Bearer " + apiToken, "Content-Type": "application/json" },
      body: JSON.stringify({
        url: webhookUrl,
        events: ["invitee.created"],
        organization: orgUri,
        user: userUri,
        scope: "user",
      }),
    });
    createData = await createRes.json().catch(() => ({}));
    if (!createRes.ok) {
      res.status(502).json({ error: "calendly_subscription_failed", status: createRes.status, detail: createData });
      return;
    }
  } catch (err) {
    res.status(502).json({ error: "calendly_unreachable" });
    return;
  }

  const signingKey = createData.resource && createData.resource.signing_key;
  if (!signingKey) {
    res.status(502).json({ error: "no_signing_key_returned" });
    return;
  }

  await store.setCalendlyWebhookSigningKey(signingKey);

  res.status(200).json({
    ok: true,
    webhookUri: createData.resource && createData.resource.uri,
  });
};
