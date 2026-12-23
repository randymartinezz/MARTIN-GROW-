"use strict";

/* ====================================================================
   POST /api/admin/connect-calendly — one-time Calendly webhook setup.

   Gated by ADMIN_SETUP_TOKEN (same secret as api/admin/setup.js), sent
   as the X-Setup-Token header — this is an infra/ops action, not a
   per-user one, so it reuses that pattern rather than requiring an
   Owner session.

   Reads CALENDLY_API_TOKEN from process.env (set directly in Vercel —
   a running function can read a "Sensitive" Vercel env var even
   though the CLI can't pull/export its value). Calendly's webhook
   signing key is write-only: Calendly never generates or returns one,
   so this endpoint generates a random key itself and sends it in the
   create request, then stores that same key in Redis (api/_lib/
   store.js) rather than as a second Vercel env var — so this whole
   flow never needs the Vercel CLI or local access to either secret.
   The key itself is never included in this endpoint's response.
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
  if (req.method !== "GET" && req.method !== "POST" && req.method !== "DELETE") {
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

  // DELETE — cancels a scheduled event by uuid (?event=<uuid>), e.g. to
  // clean up a test booking made while verifying the webhook flow.
  if (req.method === "DELETE") {
    const apiToken = process.env.CALENDLY_API_TOKEN;
    if (!apiToken) {
      res.status(400).json({ error: "token_not_configured" });
      return;
    }
    const eventUuid = typeof req.query.event === "string" ? req.query.event : "";
    if (!/^[a-f0-9-]{10,64}$/i.test(eventUuid)) {
      res.status(400).json({ error: "invalid_event" });
      return;
    }
    const cancelRes = await fetch(
      "https://api.calendly.com/scheduled_events/" + eventUuid + "/cancellation",
      {
        method: "POST",
        headers: { Authorization: "Bearer " + apiToken, "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Test booking cleanup" }),
      }
    );
    const cancelData = await cancelRes.json().catch(() => ({}));
    res.status(cancelRes.ok ? 200 : 502).json(cancelRes.ok ? { ok: true } : { error: "cancel_failed", detail: cancelData });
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

  // Calendly's signing key is write-only: the client generates it and
  // sends it in the create request (it is never returned, by Calendly's
  // own design — see developer.calendly.com/api-docs/overview/webhooks/
  // webhook-signatures). Clean up any stale subscription pointing at our
  // URL first (e.g. one created before this was understood, which has no
  // usable key) so a retry never accumulates duplicates.
  try {
    const listUrl =
      "https://api.calendly.com/webhook_subscriptions?organization=" +
      encodeURIComponent(orgUri) +
      "&user=" +
      encodeURIComponent(userUri) +
      "&scope=user&count=100";
    const listRes = await fetch(listUrl, { headers: { Authorization: "Bearer " + apiToken } });
    const listData = await listRes.json().catch(() => ({}));
    const stale = (listData.collection || []).filter((s) => s.callback_url === webhookUrl);
    for (const sub of stale) {
      await fetch(sub.uri, { method: "DELETE", headers: { Authorization: "Bearer " + apiToken } });
    }
  } catch (err) {
    res.status(502).json({ error: "calendly_unreachable" });
    return;
  }

  const signingKey = crypto.randomBytes(32).toString("hex");

  let createData;
  try {
    const createRes = await fetch("https://api.calendly.com/webhook_subscriptions", {
      method: "POST",
      headers: { Authorization: "Bearer " + apiToken, "Content-Type": "application/json" },
      body: JSON.stringify({
        url: webhookUrl,
        events: ["invitee.created", "invitee.canceled"],
        organization: orgUri,
        user: userUri,
        scope: "user",
        signing_key: signingKey,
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

  await store.setCalendlyWebhookSigningKey(signingKey);

  res.status(200).json({
    ok: true,
    webhookUri: createData.resource && createData.resource.uri,
  });
};
