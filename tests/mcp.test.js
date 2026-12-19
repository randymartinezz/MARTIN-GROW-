"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { install, call } = require("./redis-mock");

const mock = install();
const store = require("../api/_lib/store");
const auth = require("../api/_lib/auth");
const crmLib = require("../api/_lib/crm");
const pipeline = require("../api/_lib/crm-pipeline");
const rev = require("../api/_lib/finance-revenue");
const register = require("../api/oauth/register");
const authorize = require("../api/oauth/authorize");
const token = require("../api/oauth/token");
const metadata = require("../api/oauth/metadata");
const mcpApi = require("../api/mcp");
const intApi = require("../api/admin/integrations");
const integrations = require("../api/_lib/integrations");

const REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect";

async function account(username, role, finance) {
  await store.saveUser(username, { username, role, passwordHash: await auth.hashPassword("clave-segura-1"), disabled: false, finance });
  await store.createSession("tok-" + username, { username, role }, 3600);
  return "mg_admin_session=tok-" + username;
}

function pkce() {
  const verifier = crypto.randomBytes(40).toString("base64url");
  return { verifier, challenge: crypto.createHash("sha256").update(verifier).digest("base64url") };
}

// Raw handler call with arbitrary headers (call() only sets cookies).
function raw(handler, { method = "GET", query = {}, body, headers = {} } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, headers: {},
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      status(c) { this.statusCode = c; return this; },
      json(d) { resolve({ status: this.statusCode, data: d, headers: this.headers }); return this; },
      send(d) { resolve({ status: this.statusCode, data: d, headers: this.headers }); return this; },
    };
    handler({ method, query, body, headers: Object.assign({ host: "www.mvrtin.com" }, headers), socket: { remoteAddress: "127.0.0.1" } }, res);
  });
}

async function connect(username) {
  const reg = await raw(register, { method: "POST", body: { client_name: "ChatGPT", redirect_uris: [REDIRECT] } });
  assert.equal(reg.status, 201);
  const { verifier, challenge } = pkce();
  const q = { response_type: "code", client_id: reg.data.client_id, redirect_uri: REDIRECT, state: "xyz", code_challenge: challenge, code_challenge_method: "S256" };
  const page = await raw(authorize, { query: q });
  assert.equal(page.status, 200);
  assert.equal(page.headers["x-frame-options"], "DENY");
  // The form's redirect back to ChatGPT must not be blocked by the page's own CSP.
  assert.match(page.headers["content-security-policy"], /form-action 'self' https:\/\/chatgpt\.com/);
  const post = await raw(authorize, { method: "POST", body: Object.assign({}, q, { username, password: "clave-segura-1", decision: "allow" }) });
  assert.equal(post.status, 302, String(post.data).slice(0, 200));
  const loc = new URL(post.headers.location);
  assert.equal(loc.origin + loc.pathname, REDIRECT);
  assert.equal(loc.searchParams.get("state"), "xyz");
  assert.equal(loc.searchParams.get("iss"), "https://www.mvrtin.com", "RFC 9207 issuer in the answer");
  const tok = await raw(token, { method: "POST", body: "grant_type=authorization_code&code=" + loc.searchParams.get("code") + "&redirect_uri=" + encodeURIComponent(REDIRECT) + "&client_id=" + reg.data.client_id + "&code_verifier=" + verifier });
  assert.equal(tok.status, 200, JSON.stringify(tok.data));
  return { tok: tok.data, clientId: reg.data.client_id, code: loc.searchParams.get("code"), verifier };
}

const rpc = (at, method, params, id) => raw(mcpApi, { method: "POST", headers: { authorization: "Bearer " + at }, body: { jsonrpc: "2.0", id: id === undefined ? 1 : id, method, params } });

test.beforeEach(() => mock.reset());

test("discovery and the 401 that starts sign-in", async () => {
  const as = await raw(metadata, { query: { type: "server" } });
  assert.equal(as.data.issuer, "https://www.mvrtin.com");
  assert.deepEqual(as.data.code_challenge_methods_supported, ["S256"]);
  const pr = await raw(metadata, { query: { type: "resource" } });
  assert.equal(pr.data.resource, "https://www.mvrtin.com/api/mcp");
  const r = await raw(mcpApi, { method: "POST", body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  assert.equal(r.status, 401);
  assert.match(r.headers["www-authenticate"], /resource_metadata="https:\/\/www\.mvrtin\.com\/\.well-known\/oauth-protected-resource"/);
});

test("only ChatGPT redirect URIs register; bad requests never redirect; PKCE is required", async () => {
  assert.equal((await raw(register, { method: "POST", body: { redirect_uris: ["https://evil.example/cb"] } })).status, 400);
  assert.equal((await raw(register, { method: "POST", body: { redirect_uris: ["http://chatgpt.com/cb"] } })).status, 400);
  const reg = await raw(register, { method: "POST", body: { redirect_uris: [REDIRECT] } });
  const bad = await raw(authorize, { query: { response_type: "code", client_id: reg.data.client_id, redirect_uri: "https://chatgpt.com/other", code_challenge: "x".repeat(43), code_challenge_method: "S256" } });
  assert.equal(bad.status, 400);
  assert.equal(bad.headers.location, undefined);
  const noPkce = await raw(authorize, { query: { response_type: "code", client_id: reg.data.client_id, redirect_uri: REDIRECT, state: "s" } });
  assert.equal(noPkce.status, 302);
  assert.equal(new URL(noPkce.headers.location).searchParams.get("error"), "invalid_request");
});

test("sales accounts and wrong passwords can't approve; cancel returns access_denied", async () => {
  await account("vendedor", "sales");
  await account("randy", "owner");
  const reg = await raw(register, { method: "POST", body: { redirect_uris: [REDIRECT] } });
  const { challenge } = pkce();
  const longState = "st_" + "x".repeat(1500);
  const q = { response_type: "code", client_id: reg.data.client_id, redirect_uri: REDIRECT, state: longState, code_challenge: challenge, code_challenge_method: "S256" };
  assert.equal((await raw(authorize, { method: "POST", body: Object.assign({}, q, { username: "vendedor", password: "clave-segura-1", decision: "allow" }) })).status, 403);
  assert.equal((await raw(authorize, { method: "POST", body: Object.assign({}, q, { username: "randy", password: "mal", decision: "allow" }) })).status, 401);
  const deny = await raw(authorize, { method: "POST", body: Object.assign({}, q, { decision: "deny" }) });
  assert.equal(new URL(deny.headers.location).searchParams.get("error"), "access_denied");
});

test("full flow: read-only tools with real figures; codes are single use; refresh rotates", async () => {
  await account("randy", "owner");
  const c = await crmLib.createManualContact({ name: "Ana", company: "Café Demo", email: "ana@ejemplo.test" }, "randy");
  const opp = (await pipeline.createOpp(c.contact.id, { title: "Café", stage: "ganado", value: 2400, currency: "USD" }, "randy")).opp;
  await rev.createPayment({ oppId: opp.id, type: "anticipo", amount: "1000", currency: "USD", date: new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10), method: "transferencia" }, "randy");
  const { tok, clientId, code, verifier } = await connect("randy");

  const again = await raw(token, { method: "POST", body: { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier } });
  assert.equal(again.status, 400, "a code works once");

  const init = await rpc(tok.access_token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "chatgpt" } });
  assert.equal(init.data.result.protocolVersion, "2025-06-18");
  const note = await raw(mcpApi, { method: "POST", headers: { authorization: "Bearer " + tok.access_token }, body: { jsonrpc: "2.0", method: "notifications/initialized" } });
  assert.equal(note.status, 202);
  const list = await rpc(tok.access_token, "tools/list", {});
  assert.ok(list.data.result.tools.length >= 6);
  assert.ok(list.data.result.tools.every((t) => t.annotations.readOnlyHint === true));

  const writesBefore = mock.calls.filter((p) => /^(set|del|sadd|srem|zadd|zrem|lpush)$/i.test(p[0]) && !/^(int:audit|mcp:grant:)/.test(p[1])).length;
  const rec = await rpc(tok.access_token, "tools/call", { name: "clientes_con_saldo", arguments: {} });
  assert.equal(rec.data.result.structuredContent.total_por_cobrar, 1400);
  assert.equal(rec.data.result.structuredContent.clientes[0].cliente, "Café Demo");
  const sum = await rpc(tok.access_token, "tools/call", { name: "resumen_financiero", arguments: {} });
  assert.equal(sum.data.result.structuredContent.cobrado, 1000);
  assert.equal(sum.data.result.structuredContent.ventas_contratadas, 2400);
  for (const name of ["gastos_del_mes", "punto_de_equilibrio_y_metas", "prospectos_y_seguimientos", "proyectos_activos"]) {
    const r = await rpc(tok.access_token, "tools/call", { name, arguments: {} });
    assert.ok(r.data.result && !r.data.result.isError, name + ": " + JSON.stringify(r.data));
  }
  const crmWrites = mock.calls.filter((p) => /^(set|del|sadd|srem|zadd|zrem|lpush)$/i.test(p[0]) && !/^(int:audit|mcp:grant:)/.test(p[1]));
  assert.ok(crmWrites.slice(writesBefore).every((p) => /^fin:(rec|exp|exps)/.test(p[1])), "only the recurring-expense generation a month view also does");
  const bad = await rpc(tok.access_token, "tools/call", { name: "resumen_financiero", arguments: { mes: "diciembre" } });
  assert.equal(bad.data.result.isError, true);

  const ref = await raw(token, { method: "POST", body: { grant_type: "refresh_token", refresh_token: tok.refresh_token, client_id: clientId } });
  assert.equal(ref.status, 200);
  assert.equal((await raw(token, { method: "POST", body: { grant_type: "refresh_token", refresh_token: tok.refresh_token } })).status, 400, "rotated");
  assert.equal((await rpc(ref.data.access_token, "ping", {})).status, 200);
  const log = await integrations.listAudit(50, "chatgpt");
  assert.ok(log.some((e) => e.action === "connection_approved"));
  assert.ok(log.some((e) => e.action === "tool_called" && e.detail.tool === "clientes_con_saldo"));
  assert.ok(!JSON.stringify(log).includes("1400"), "the history never keeps the answers");
});

test("finance tools follow the account's Finanzas permissions; revoking or demoting cuts access", async () => {
  const sere = await account("seretusol", "manager", { ver: false, gastos: false, ingresos: false, proyecciones: false, planificar: false });
  const { tok } = await connect("seretusol");
  const fin = await rpc(tok.access_token, "tools/call", { name: "resumen_financiero", arguments: {} });
  assert.equal(fin.data.result.isError, true);
  const crmTool = await rpc(tok.access_token, "tools/call", { name: "prospectos_y_seguimientos", arguments: {} });
  assert.ok(!crmTool.data.result.isError);

  const st = (await call(intApi, { query: { r: "center" }, cookie: sere })).data.chatgpt;
  assert.equal(st.connections, 1);
  assert.ok(!JSON.stringify(st).includes(tok.access_token));
  const rv = await call(intApi, { method: "POST", query: { r: "chatgpt" }, body: { action: "revoke", grantId: st.grants[0].id }, cookie: sere });
  assert.equal(rv.status, 200);
  assert.equal((await rpc(tok.access_token, "ping", {})).status, 401);

  const second = await connect("seretusol");
  await store.saveUser("seretusol", { username: "seretusol", role: "sales", passwordHash: "x", disabled: false });
  assert.equal((await rpc(second.tok.access_token, "ping", {})).status, 401);
});

test("the token request may leave redirect_uri out or send client_id by Basic auth; a failure is recorded", async () => {
  const user = "randy";
  await account(user, "owner", true);
  const reg = await raw(register, { method: "POST", body: { client_name: "ChatGPT", redirect_uris: [REDIRECT] } });
  const verifier = "v".repeat(50);
  const challenge = require("crypto").createHash("sha256").update(verifier).digest("base64url");
  const longState = "st_" + "x".repeat(1500);
  const q = { response_type: "code", client_id: reg.data.client_id, redirect_uri: REDIRECT, state: longState, code_challenge: challenge, code_challenge_method: "S256" };
  const getCode = async () => {
    const loc = new URL((await raw(authorize, { method: "POST", body: Object.assign({}, q, { username: user, password: "clave-segura-1", decision: "allow" }) })).headers.location);
    assert.equal(loc.searchParams.get("state"), longState, "a long state comes back intact");
    return loc.searchParams.get("code");
  };
  const basic = "Basic " + Buffer.from(reg.data.client_id + ":").toString("base64");
  const ok = await raw(token, { method: "POST", headers: { authorization: basic }, body: { grant_type: "authorization_code", code: await getCode(), code_verifier: verifier } });
  assert.equal(ok.status, 200);
  assert.ok(ok.data.access_token);
  const bad = await raw(token, { method: "POST", body: { grant_type: "authorization_code", code: await getCode(), code_verifier: "w".repeat(50) } });
  assert.equal(bad.status, 400);
  const log = await integrations.listAudit(10);
  assert.ok(log.some((e) => e.action === "connection_failed" && e.detail.reason === "verifier_mismatch"));
});

test("a registered client may come back through either ChatGPT callback, never another address", async () => {
  const reg = await raw(register, { method: "POST", body: { client_name: "ChatGPT", redirect_uris: ["https://chatgpt.com/connector/oauth/abc_1"] } });
  const base = { response_type: "code", client_id: reg.data.client_id, state: "s", code_challenge: "c".repeat(43), code_challenge_method: "S256" };
  assert.equal((await raw(authorize, { query: Object.assign({ redirect_uri: REDIRECT }, base) })).status, 200);
  assert.equal((await raw(authorize, { query: Object.assign({ redirect_uri: "https://chatgpt.com/connector/oauth/other_2" }, base) })).status, 200);
  const evil = await raw(authorize, { query: Object.assign({ redirect_uri: "https://chatgpt.com/somewhere-else" }, base) });
  assert.equal(evil.status, 400);
  assert.equal(evil.headers.location, undefined);
  const meta = await raw(metadata, { query: { type: "server" } });
  assert.equal(meta.data.authorization_response_iss_parameter_supported, true);
  assert.equal(meta.data.issuer, "https://www.mvrtin.com");
});

