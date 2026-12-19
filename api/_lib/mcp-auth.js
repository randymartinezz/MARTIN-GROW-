"use strict";

/* ====================================================================
   ChatGPT connection (Integraciones V1.0, phase 6): a minimal OAuth 2.1
   authorization server for the read-only MCP server at /api/mcp.

   ChatGPT (developer mode, Plus) registers itself (RFC 7591), sends the
   person to /api/oauth/authorize, where an Owner or Manager signs in with
   their CRM account and approves read-only access, and then exchanges
   the code (PKCE S256 required) at /api/oauth/token.

   Rules
     - Only owner and manager accounts can approve, and every token is
       re-checked against the account on each use (disabled or demoted
       accounts lose access at once).
     - Redirects only to ChatGPT / OpenAI hosts, so nobody can register
       a client that sends codes elsewhere.
     - Tokens are random and stored only as SHA-256 hashes. Access tokens
       last 1 hour, refresh tokens 30 days (rotated on every use).
     - Each approval is a "grant" the person can see and revoke from
       Configuración → Integraciones. Revoking kills its tokens at once.
     - No new environment variable, key or paid service.

   Keys
     mcp:client:<clientId>         registered client (redirect URIs, name)
     mcp:code:<sha>                authorization code (EX 300, single use)
     mcp:at:<sha>                  {grantId, exp}   (EX 3600)
     mcp:rt:<sha>                  {grantId}        (EX 30 days)
     mcp:grant:<grantId>           {username, clientId, clientName, ...}
     mcp:user:<username>           set of grant ids
   ==================================================================== */

const crypto = require("crypto");
const store = require("./store");
const integrations = require("./integrations");

const { cmd } = store;
const ROLES = ["owner", "manager"];
const ACCESS_TTL = 3600;
const REFRESH_TTL = 30 * 86400;
const CODE_TTL = 300;
const REDIRECT_HOSTS = ["chatgpt.com", "chat.openai.com", "platform.openai.com"];
const SCOPE = "crm.read";

function sha(v) {
  return crypto.createHash("sha256").update(String(v)).digest("hex");
}

function rand(n) {
  return crypto.randomBytes(n || 32).toString("base64url");
}

async function getJson(k) {
  const raw = await cmd(["get", k]);
  return raw ? JSON.parse(raw) : null;
}

function allowedRedirect(uri) {
  try {
    const u = new URL(uri);
    return u.protocol === "https:" && REDIRECT_HOSTS.indexOf(u.hostname.toLowerCase()) !== -1 && !u.username && !u.password;
  } catch (e) {
    return false;
  }
}

// ChatGPT's own callbacks. It may switch between the stable one and a
// per-connection one after registering, so both are accepted for any
// registered client (they can only ever deliver the code to ChatGPT).
function chatgptCallback(uri) {
  try {
    const u = new URL(uri);
    return u.protocol === "https:" && u.hostname === "chatgpt.com" && !u.search && !u.username &&
      (u.pathname === "/connector_platform_oauth_redirect" || /^\/connector\/oauth\/[A-Za-z0-9_-]{1,100}$/.test(u.pathname));
  } catch (e) {
    return false;
  }
}

/* ---------- dynamic client registration ---------- */

async function registerClient(input) {
  const uris = Array.isArray(input && input.redirect_uris) ? input.redirect_uris.map(String) : [];
  if (!uris.length || uris.length > 5) return { error: "invalid_redirect_uri" };
  if (!uris.every(allowedRedirect)) return { error: "invalid_redirect_uri" };
  const clientId = "mgc_" + rand(16);
  const client = {
    client_id: clientId,
    client_name: String((input && input.client_name) || "ChatGPT").slice(0, 80),
    redirect_uris: uris,
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    client_id_issued_at: Math.floor(Date.now() / 1000),
  };
  await cmd(["set", "mcp:client:" + clientId, JSON.stringify(client)]);
  return { client };
}

async function getClient(clientId) {
  if (typeof clientId !== "string" || !/^mgc_[A-Za-z0-9_-]{10,40}$/.test(clientId)) return null;
  return getJson("mcp:client:" + clientId);
}

// Checks the query of /authorize. Returns {error} or {client, params}.
async function checkAuthorizeRequest(q) {
  const client = await getClient(q.client_id);
  if (!client) return { error: "invalid_client" };
  if (!q.redirect_uri || !(client.redirect_uris.indexOf(q.redirect_uri) !== -1 || chatgptCallback(q.redirect_uri))) return { error: "invalid_redirect_uri" };
  if (typeof q.state === "string" && q.state.length > 8192) return { error: "invalid_request" };
  if (q.response_type !== "code") return { error: "unsupported_response_type", redirect: true };
  if (!q.code_challenge || q.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(q.code_challenge)) {
    return { error: "invalid_request", redirect: true };
  }
  return {
    client,
    params: {
      client_id: client.client_id,
      redirect_uri: q.redirect_uri,
      // state goes back exactly as received: ChatGPT checks it, and a
      // trimmed state makes it reject the sign-in.
      state: typeof q.state === "string" ? q.state : "",
      code_challenge: q.code_challenge,
      resource: typeof q.resource === "string" ? q.resource.slice(0, 300) : "",
    },
  };
}

function userAllowed(user) {
  return Boolean(user && !user.disabled && ROLES.indexOf(user.role) !== -1);
}

async function issueCode(user, params) {
  const code = rand(32);
  await cmd(["set", "mcp:code:" + sha(code), JSON.stringify({
    username: user.username,
    clientId: params.client_id,
    redirectUri: params.redirect_uri,
    challenge: params.code_challenge,
  }), "EX", String(CODE_TTL)]);
  return code;
}

/* ---------- grants and tokens ---------- */

async function newTokens(grantId) {
  const at = rand(32);
  const rt = rand(32);
  await cmd(["set", "mcp:at:" + sha(at), JSON.stringify({ grantId, exp: Date.now() + ACCESS_TTL * 1000 }), "EX", String(ACCESS_TTL)]);
  await cmd(["set", "mcp:rt:" + sha(rt), JSON.stringify({ grantId }), "EX", String(REFRESH_TTL)]);
  return { access_token: at, token_type: "Bearer", expires_in: ACCESS_TTL, refresh_token: rt, scope: SCOPE };
}

async function exchangeCode(body) {
  const code = typeof body.code === "string" ? body.code : "";
  if (!code) return { error: "invalid_request" };
  const key = "mcp:code:" + sha(code);
  const rec = await getJson(key);
  await cmd(["del", key]); // single use, even when the rest fails
  if (!rec) return { error: "invalid_grant" };
  // A real code was presented: if it fails, leave a trace in the
  // integration history (reason only, never the code or verifier).
  const fail = async (reason) => {
    await integrations.audit(rec.username, "chatgpt", "connection_failed", { reason, client: rec.clientId });
    return { error: "invalid_grant" };
  };
  if (body.client_id && body.client_id !== rec.clientId) return fail("client_mismatch");
  // OAuth 2.1 lets the client leave redirect_uri out of the token request
  // (PKCE already binds the code); when it is sent it must match.
  if (body.redirect_uri && body.redirect_uri !== rec.redirectUri) return fail("redirect_mismatch");
  const verifier = typeof body.code_verifier === "string" ? body.code_verifier : "";
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return fail("verifier_missing");
  const expected = crypto.createHash("sha256").update(verifier).digest("base64url");
  if (expected !== rec.challenge) return fail("verifier_mismatch");
  const user = await store.getUser(rec.username);
  if (!userAllowed(user)) return fail("user_not_allowed");
  const client = await getClient(rec.clientId);
  const grantId = "g_" + rand(12);
  const grant = {
    id: grantId,
    username: user.username,
    clientId: rec.clientId,
    clientName: client ? client.client_name : "ChatGPT",
    scope: SCOPE,
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
  };
  await cmd(["set", "mcp:grant:" + grantId, JSON.stringify(grant)]);
  await cmd(["sadd", "mcp:user:" + user.username, grantId]);
  await integrations.audit(user.username, "chatgpt", "connection_approved", { grantId, client: grant.clientName });
  return newTokens(grantId);
}

async function refresh(body) {
  const rt = typeof body.refresh_token === "string" ? body.refresh_token : "";
  const key = "mcp:rt:" + sha(rt);
  const rec = rt ? await getJson(key) : null;
  if (!rec) return { error: "invalid_grant" };
  await cmd(["del", key]); // rotation: a refresh token works once
  const grant = await getJson("mcp:grant:" + rec.grantId);
  if (!grant) return { error: "invalid_grant" };
  if (body.client_id && body.client_id !== grant.clientId) return { error: "invalid_grant" };
  if (!userAllowed(await store.getUser(grant.username))) return { error: "invalid_grant" };
  return newTokens(grant.id);
}

// Bearer token -> {user, grant} or null.
async function authenticate(header) {
  const m = /^Bearer\s+([A-Za-z0-9_-]{20,100})$/.exec(String(header || "").trim());
  if (!m) return null;
  const rec = await getJson("mcp:at:" + sha(m[1]));
  if (!rec || rec.exp < Date.now()) return null;
  const grant = await getJson("mcp:grant:" + rec.grantId);
  if (!grant) return null;
  const user = await store.getUser(grant.username);
  if (!userAllowed(user)) return null;
  const now = Date.now();
  if (!grant.lastUsedAt || now - Date.parse(grant.lastUsedAt) > 60000) {
    grant.lastUsedAt = new Date(now).toISOString();
    await cmd(["set", "mcp:grant:" + grant.id, JSON.stringify(grant)]);
  }
  return { user, grant };
}

async function listGrants(username) {
  const ids = (await cmd(["smembers", "mcp:user:" + username])) || [];
  const grants = (await Promise.all(ids.map((id) => getJson("mcp:grant:" + id)))).filter(Boolean);
  return grants.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

async function revoke(username, grantId, by) {
  const grant = typeof grantId === "string" ? await getJson("mcp:grant:" + grantId) : null;
  if (!grant || grant.username !== username) return { error: "not_found" };
  await cmd(["del", "mcp:grant:" + grantId]);
  await cmd(["srem", "mcp:user:" + username, grantId]);
  await integrations.audit(by, "chatgpt", "connection_revoked", { grantId, client: grant.clientName });
  return { revoked: true };
}

async function status(username) {
  const grants = await listGrants(username);
  return {
    enabled: true,
    connections: grants.length,
    grants: grants.map((g) => ({ id: g.id, clientName: g.clientName, createdAt: g.createdAt, lastUsedAt: g.lastUsedAt })),
  };
}

module.exports = {
  ROLES,
  SCOPE,
  REDIRECT_HOSTS,
  allowedRedirect,
  registerClient,
  getClient,
  checkAuthorizeRequest,
  userAllowed,
  issueCode,
  exchangeCode,
  refresh,
  authenticate,
  listGrants,
  revoke,
  status,
};
