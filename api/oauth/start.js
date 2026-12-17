"use strict";

/* ====================================================================
   GET /api/oauth/start?key=YOUR_OAUTH_SETUP_KEY

   One-time, manual step: the MARTIN GROW® Google account owner visits
   this URL (in their own browser, logged into the Google account that
   owns the calendar to connect), Google asks them to approve access,
   then redirects to /api/oauth/callback, which exchanges that approval
   for a refresh token and displays it ONCE so the owner can copy it
   straight into Vercel themselves. This repo/chat never sees it.

   Gated by OAUTH_SETUP_KEY so a random visitor can't trigger Google's
   consent screen on this route (they would still need to log into the
   real MARTIN GROW Google account to do anything, but there is no
   reason to let anyone attempt it).
   ==================================================================== */

module.exports = async (req, res) => {
  if (req.method !== "GET") {
    res.status(405).send("method_not_allowed");
    return;
  }

  const setupKey = process.env.OAUTH_SETUP_KEY;
  if (setupKey && req.query.key !== setupKey) {
    res.status(403).send("Falta o es incorrecta la clave de configuración (?key=...).");
    return;
  }

  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
  if (!clientId) {
    res
      .status(503)
      .send("GOOGLE_OAUTH_CLIENT_ID no está configurada todavía en Vercel. Configúrala primero.");
    return;
  }

  const proto = req.headers["x-forwarded-proto"] || "https";
  const redirectUri = proto + "://" + req.headers.host + "/api/oauth/callback";

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    access_type: "offline",
    // Forces Google to re-issue a refresh token even if this account
    // consented before — without this a second run can silently come
    // back with no refresh_token at all.
    prompt: "consent",
    scope: [
      "https://www.googleapis.com/auth/calendar",
      "https://www.googleapis.com/auth/spreadsheets",
    ].join(" "),
  });

  res.writeHead(302, { Location: "https://accounts.google.com/o/oauth2/v2/auth?" + params.toString() });
  res.end();
};
