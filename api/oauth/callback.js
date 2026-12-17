"use strict";

/* ====================================================================
   GET /api/oauth/callback?code=...
   Exchanges Google's one-time authorization code for a refresh token
   and prints it directly in the response HTML — sent straight from
   Google to the owner's own browser, never logged, never stored here,
   never sent anywhere else (not to this chat, not to any analytics).
   The owner copies it once into Vercel's environment variables.
   ==================================================================== */

function escapeHtml(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function page(title, bodyHtml) {
  return (
    "<!doctype html><html lang=\"es\"><head><meta charset=\"utf-8\" />" +
    "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" />" +
    "<title>" + escapeHtml(title) + "</title>" +
    "<style>body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:640px;margin:3rem auto;padding:0 1.5rem;color:#111;line-height:1.6}" +
    "textarea{width:100%;min-height:5rem;font-family:ui-monospace,monospace;font-size:0.85rem;padding:0.75rem;border:1px solid #ccc;border-radius:8px}" +
    "code{background:#f0f0f0;padding:0.15rem 0.4rem;border-radius:4px}" +
    ".warn{background:#fff4e5;border:1px solid #f0c674;padding:1rem;border-radius:8px}</style></head><body>" +
    bodyHtml +
    "</body></html>"
  );
}

module.exports = async (req, res) => {
  const code = req.query.code;
  const error = req.query.error;

  if (error) {
    res.status(400).send(page("Autorización cancelada", "<h1>Autorización cancelada</h1><p>Google reportó: <code>" + escapeHtml(error) + "</code>. Puedes intentar de nuevo desde /api/oauth/start.</p>"));
    return;
  }
  if (!code) {
    res.status(400).send(page("Falta el código", "<h1>Falta el código de autorización</h1><p>Esta página solo debe abrirse como redirección desde Google.</p>"));
    return;
  }

  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    res.status(503).send(page("Faltan credenciales", "<h1>Faltan credenciales</h1><p>GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET no están configuradas todavía en Vercel.</p>"));
    return;
  }

  const proto = req.headers["x-forwarded-proto"] || "https";
  const redirectUri = proto + "://" + req.headers.host + "/api/oauth/callback";

  try {
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }).toString(),
    });
    const data = await tokenRes.json();
    if (!tokenRes.ok) {
      res.status(400).send(page("Error de Google", "<h1>Google rechazó el intercambio</h1><pre>" + escapeHtml(JSON.stringify(data, null, 2)) + "</pre>"));
      return;
    }
    if (!data.refresh_token) {
      res.status(200).send(
        page(
          "Sin refresh token",
          "<h1>Google no envió un refresh token</h1>" +
            "<div class=\"warn\">Esto pasa cuando esta cuenta ya había autorizado la app antes. " +
            "Ve a <a href=\"https://myaccount.google.com/permissions\" target=\"_blank\" rel=\"noopener\">myaccount.google.com/permissions</a>, " +
            "quita el acceso de esta app, y vuelve a abrir /api/oauth/start.</div>"
        )
      );
      return;
    }

    res.status(200).send(
      page(
        "Copia tu refresh token",
        "<h1>Autorización exitosa</h1>" +
          "<p>Copia este valor ahora — no se mostrará de nuevo ni se guarda en ningún lugar:</p>" +
          "<textarea readonly onclick=\"this.select()\">" + escapeHtml(data.refresh_token) + "</textarea>" +
          "<p><strong>Siguiente paso:</strong> en Vercel, ve a tu proyecto → <em>Settings</em> → <em>Environment Variables</em>, " +
          "y pega este valor en <code>GOOGLE_OAUTH_REFRESH_TOKEN</code>. Luego vuelve a desplegar el proyecto.</p>" +
          "<div class=\"warn\">Cierra esta pestaña después de copiarlo. Nadie más (ni este chat, ni ningún registro) tiene este valor.</div>"
      )
    );
  } catch (err) {
    res.status(500).send(page("Error inesperado", "<h1>Error inesperado</h1><pre>" + escapeHtml(err.message) + "</pre>"));
  }
};
