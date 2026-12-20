"use strict";

/* ====================================================================
   /api/oauth/authorize — where an Owner or Manager approves read-only
   access for ChatGPT (see _lib/mcp-auth.js).

   GET   shows the sign-in and consent page (the request is checked first;
         a bad client or redirect URI is never redirected to).
   POST  {username, password, decision, ...request params}: checks the CRM
         account (same rate limit as the admin login) and redirects back
         to ChatGPT with a code, or with access_denied.
   The page can't be framed, so it can't be clickjacked.
   ==================================================================== */

const store = require("../_lib/store");
const auth = require("../_lib/auth");
const mcp = require("../_lib/mcp-auth");
const integrations = require("../_lib/integrations");
const { parseBody, clientIp, origin } = require("../_lib/http");

const RATE_LIMIT_MAX = 8;
const RATE_LIMIT_WINDOW_SECONDS = 600;
const PARAMS = ["response_type", "client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "scope", "resource"];

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function secure(res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Frame-Options", "DENY");
  // form-action also governs where the form's response may redirect: after
  // sign-in the browser is sent back to ChatGPT, so its hosts are allowed.
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' " +
    mcp.REDIRECT_HOSTS.map((h) => "https://" + h).join(" ") + "; frame-ancestors 'none'; base-uri 'none'");
  res.setHeader("Referrer-Policy", "no-referrer");
}

function page(res, status, body) {
  secure(res);
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.status(status).send(`<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Conectar ChatGPT · MARTIN GROW®</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:1.5rem;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Inter","Segoe UI",sans-serif;color:#efe9e1;background:radial-gradient(circle at 20% 10%,#4a4036 0,#1d1915 55%,#12100e 100%)}
.card{width:100%;max-width:26rem;padding:1.8rem;border-radius:1.4rem;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.14);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);box-shadow:0 30px 80px rgba(0,0,0,.35)}
h1{font-size:1.25rem;margin:0 0 .3rem;font-weight:600}p{margin:.4rem 0;color:#c9c0b5;font-size:.9rem}ul{margin:.8rem 0 1.1rem;padding-left:1.1rem;color:#c9c0b5;font-size:.86rem}
label{display:block;font-size:.78rem;letter-spacing:.04em;color:#a99f93;margin:.8rem 0 .3rem}input{width:100%;padding:.7rem .85rem;border-radius:.8rem;border:1px solid rgba(255,255,255,.16);background:rgba(0,0,0,.25);color:#efe9e1;font:inherit}
.row{display:flex;flex-direction:row-reverse;gap:.6rem;margin-top:1.3rem}button{flex:1;padding:.75rem 1rem;border-radius:999px;border:1px solid rgba(255,255,255,.25);font:inherit;font-weight:600;cursor:pointer;color:#1b1814;background:#efe9e1}button.ghost{background:transparent;color:#efe9e1}
.err{color:#f0a7a0;font-size:.86rem;margin-top:.8rem}.brand{font-size:.72rem;letter-spacing:.2em;color:#a99f93;margin-bottom:1rem}
</style></head><body><main class="card"><div class="brand">MARTIN GROW®</div>${body}</main></body></html>`);
}

function form(params, error) {
  const hidden = PARAMS.map((k) => `<input type="hidden" name="${k}" value="${esc(params[k])}">`).join("");
  return `<h1>Conectar ChatGPT con el CRM</h1>
<p>ChatGPT podrá <b>consultar</b> información del CRM en tu nombre. No podrá crear, cambiar ni borrar nada.</p>
<ul><li>Ventas, cobros, gastos y saldos (si tu cuenta tiene acceso a Finanzas)</li><li>Prospectos, seguimientos y estado de proyectos</li></ul>
<p>Las respuestas de ChatGPT pasan por OpenAI. Puedes desconectarlo cuando quieras en Configuración → Integraciones.</p>
<form method="post" action="/api/oauth/authorize" autocomplete="on">${hidden}
<label for="u">Usuario del panel</label><input id="u" name="username" autocomplete="username" required>
<label for="p">Contraseña</label><input id="p" name="password" type="password" autocomplete="current-password" required>
${error ? `<div class="err">${esc(error)}</div>` : ""}
<div class="row"><button type="submit" name="decision" value="allow">Permitir acceso</button><button class="ghost" type="submit" name="decision" value="deny" formnovalidate>Cancelar</button></div>
</form>`;
}

// Every answer carries iss (RFC 9207), equal to the metadata issuer.
function redirect(req, res, uri, query) {
  const u = new URL(uri);
  Object.keys(query).forEach((k) => { if (query[k]) u.searchParams.set(k, query[k]); });
  u.searchParams.set("iss", origin(req));
  secure(res);
  res.setHeader("Location", u.toString());
  res.status(302).send("");
}

module.exports = async (req, res) => {
  if (!store.isConfigured()) return page(res, 503, "<h1>No disponible</h1><p>Inténtalo más tarde.</p>");
  const q = req.method === "POST" ? parseBody(req) : req.query || {};
  const raw = {};
  PARAMS.forEach((k) => { raw[k] = typeof q[k] === "string" ? q[k] : ""; });
  const check = await mcp.checkAuthorizeRequest(raw);
  const where = (() => { try { return new URL(raw.redirect_uri).pathname.slice(0, 40); } catch (e) { return "-"; } })();
  if (check.error) await integrations.trace(req, "authorize:" + req.method, 400, check.error + " " + where);
  else if (req.method === "GET") await integrations.trace(req, "authorize:GET", 200, where + " state=" + raw.state.length);
  if (check.error && !check.redirect) {
    return page(res, 400, "<h1>Solicitud no válida</h1><p>Esta conexión no viene de ChatGPT o está incompleta. Vuelve a intentarlo desde ChatGPT.</p>");
  }
  if (check.error) return redirect(req, res, raw.redirect_uri, { error: check.error, state: raw.state });

  if (req.method === "GET") return page(res, 200, form(raw));
  if (req.method !== "POST") return page(res, 405, "<h1>Método no permitido</h1>");

  if (q.decision !== "allow") {
    await integrations.trace(req, "authorize:POST", 302, "cancelado (decision=" + String(q.decision || "vacío").slice(0, 10) + ")");
    return redirect(req, res, check.params.redirect_uri, { error: "access_denied", state: check.params.state });
  }
  try {
    const count = await store.incrementRateLimit("admin_login:" + clientIp(req), RATE_LIMIT_WINDOW_SECONDS);
    if (count > RATE_LIMIT_MAX) await integrations.trace(req, "authorize:POST", 429, "demasiados intentos");
    if (count > RATE_LIMIT_MAX) return page(res, 429, form(raw, "Demasiados intentos. Espera unos minutos."));
  } catch (e) {
    // fail open, like the admin login
  }
  const username = typeof q.username === "string" ? q.username.trim().toLowerCase() : "";
  const password = typeof q.password === "string" ? q.password : "";
  const user = username ? await store.getUser(username) : null;
  const ok = user && !user.disabled && password ? await auth.verifyPassword(password, user.passwordHash) : false;
  if (!ok) await integrations.trace(req, "authorize:POST", 401, "usuario o contraseña incorrectos");
  if (!ok) return page(res, 401, form(raw, "Usuario o contraseña incorrectos."));
  if (!mcp.userAllowed(user)) await integrations.trace(req, "authorize:POST", 403, "rol no permitido");
  if (!mcp.userAllowed(user)) return page(res, 403, form(raw, "Solo las cuentas Owner y Manager pueden conectar ChatGPT."));
  const code = await mcp.issueCode(user, check.params);
  await integrations.trace(req, "authorize:POST", 302, "code " + where);
  return redirect(req, res, check.params.redirect_uri, { code, state: check.params.state });
};
