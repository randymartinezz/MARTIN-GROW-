#!/usr/bin/env node
"use strict";

/* ====================================================================
   One-time setup script — registers this site's Calendly webhook
   subscription and writes the resulting signing key straight into
   Vercel's environment variables, WITHOUT ever printing it to the
   terminal (it's piped directly to `vercel env add`'s stdin).

   Prerequisites (set in .env.local, never committed, never pasted
   into chat):
     CALENDLY_API_TOKEN   — a Personal Access Token from
                             calendly.com → Integrations → API & Webhooks
                             → "Get a token"
     CALENDLY_WEBHOOK_URL — defaults to
                             https://www.mvrtin.com/api/calendly-webhook

   Run once:  node scripts/register-calendly-webhook.js
   ==================================================================== */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

function loadDotEnvLocal() {
  const file = path.join(__dirname, "..", ".env.local");
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, "utf8");
  text.split("\n").forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return;
    const idx = trimmed.indexOf("=");
    if (idx === -1) return;
    const key = trimmed.slice(0, idx).trim();
    const value = trimmed.slice(idx + 1).trim();
    if (!(key in process.env)) process.env[key] = value;
  });
}

async function main() {
  loadDotEnvLocal();

  const token = process.env.CALENDLY_API_TOKEN;
  const webhookUrl = process.env.CALENDLY_WEBHOOK_URL || "https://www.mvrtin.com/api/calendly-webhook";

  if (!token) {
    console.error(
      "CALENDLY_API_TOKEN is not set. Add it to .env.local (Calendly → " +
        "Integrations → API & Webhooks → \"Get a token\"), then re-run this script."
    );
    process.exit(1);
  }

  console.log("Looking up your Calendly user/organization...");
  const meRes = await fetch("https://api.calendly.com/users/me", {
    headers: { Authorization: "Bearer " + token },
  });
  if (!meRes.ok) {
    console.error("Failed to reach Calendly API (users/me): HTTP " + meRes.status);
    process.exit(1);
  }
  const me = await meRes.json();
  const userUri = me.resource && me.resource.uri;
  const orgUri = me.resource && me.resource.current_organization;
  if (!userUri || !orgUri) {
    console.error("Unexpected response from Calendly users/me — aborting.");
    process.exit(1);
  }

  console.log("Registering webhook subscription at " + webhookUrl + " ...");
  const createRes = await fetch("https://api.calendly.com/webhook_subscriptions", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({
      url: webhookUrl,
      events: ["invitee.created"],
      organization: orgUri,
      user: userUri,
      scope: "user",
    }),
  });

  const createData = await createRes.json().catch(() => ({}));
  if (!createRes.ok) {
    console.error("Calendly rejected the webhook subscription: HTTP " + createRes.status);
    console.error(JSON.stringify(createData, null, 2));
    process.exit(1);
  }

  const signingKey = createData.resource && createData.resource.signing_key;
  if (!signingKey) {
    console.error("Webhook created, but no signing_key was returned — check the Calendly dashboard manually.");
    process.exit(1);
  }

  console.log("Webhook subscription created: " + (createData.resource && createData.resource.uri));
  console.log("Writing CALENDLY_WEBHOOK_SIGNING_KEY to Vercel (production + preview)...");

  ["production", "preview"].forEach((env) => {
    const result = spawnSync("vercel", ["env", "add", "CALENDLY_WEBHOOK_SIGNING_KEY", env], {
      input: signingKey + "\n",
      stdio: ["pipe", "inherit", "inherit"],
    });
    if (result.status !== 0) {
      console.error("Failed to set CALENDLY_WEBHOOK_SIGNING_KEY for " + env + ". Set it manually in the Vercel dashboard.");
    }
  });

  console.log("Done. Redeploy for the new environment variable to take effect.");
}

main().catch((err) => {
  console.error("register-calendly-webhook failed:", err.message);
  process.exit(1);
});
