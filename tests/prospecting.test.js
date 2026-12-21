"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { install, call } = require("./redis-mock");

const mock = install();

// Apollo stand-in: records every call, answers from `apolloState`.
const redisFetch = global.fetch;
const apolloCalls = [];
const apolloState = { skip: {}, messages: [], resendCalls: [] };
global.fetch = async (url, opts) => {
  const u = String(url);
  if (u.startsWith("https://api.resend.com/")) {
    apolloState.resendCalls.push(JSON.parse(opts.body));
    return { ok: true, status: 200, json: async () => ({ id: "re_1" }) };
  }
  if (!u.startsWith("https://api.apollo.io/")) return redisFetch(url, opts);
  const parsed = new URL(u);
  apolloCalls.push({ method: opts.method, path: parsed.pathname, query: parsed.searchParams, body: opts.body ? JSON.parse(opts.body) : null });
  const ok = (data) => ({ ok: true, status: 200, json: async () => data });
  if (parsed.pathname === "/api/v1/contacts") return ok({ contact: { id: "ap" + JSON.parse(opts.body).email.replace(/\W/g, "") } });
  if (parsed.pathname.endsWith("/add_contact_ids")) {
    const ids = parsed.searchParams.getAll("contact_ids[]");
    return ok({ contacts: ids.filter((id) => !apolloState.skip[id]).map((id) => ({ id })), skipped_contact_ids: Object.fromEntries(ids.filter((id) => apolloState.skip[id]).map((id) => [id, apolloState.skip[id]])) });
  }
  if (parsed.pathname.endsWith("/remove_or_stop_contact_ids")) return ok({ contacts: [] });
  if (parsed.pathname === "/api/v1/emailer_messages/search") {
    const stat = parsed.searchParams.get("emailer_message_stats[]");
    const list = apolloState.messages.filter((m) => !stat || (stat === "bounced" ? m.bounce : stat === "unsubscribed" ? m._unsub : true));
    return ok({ emailer_messages: list.map((m) => Object.assign({}, m)) });
  }
  return { ok: false, status: 404, json: async () => ({}) };
};

const store = require("../api/_lib/store");
const crm = require("../api/_lib/crm");
const tasks = require("../api/_lib/crm-tasks");
const pros = require("../api/_lib/prospecting");
const api = require("../api/admin/prospecting");

async function staff(username, role) {
  await store.saveUser(username, { username, role, passwordHash: "x", email: username + "@mvrtin.test" });
  const token = "tok-" + username;
  await store.createSession(token, { username, role }, 3600);
  return "mg_admin_session=" + token;
}

function prospect(i, over) {
  return Object.assign({
    businessName: "Negocio " + i,
    website: "https://negocio" + i + ".do",
    industry: "Restaurantes",
    location: "Santo Domingo",
    contactName: "Persona " + i,
    role: "Gerente",
    roleVerified: true,
    email: "persona" + i + "@negocio" + i + ".do",
    emailVerified: true,
    emailSource: "Sitio web",
    source: "Investigación IA",
    findings: "Sin reservas en línea",
    opportunities: "Embudo de reservas",
    score: 80,
    owner: "vendedor",
  }, over || {});
}

const ENV = ["PROSPECTING_LIVE", "APOLLO_API_KEY", "CRON_SECRET", "RESEND_API_KEY"];
test.beforeEach(() => {
  mock.reset();
  apolloCalls.length = 0;
  apolloState.skip = {};
  apolloState.messages = [];
  apolloState.resendCalls = [];
  ENV.forEach((k) => delete process.env[k]);
  process.env.VERCEL_ENV = "preview";
});

async function setup() {
  const owner = await staff("randy", "owner");
  const sales = await staff("vendedor", "sales");
  return { owner, sales };
}

async function importAndApprove(owner, n) {
  const r = await call(api, { method: "POST", query: { r: "prospects" }, body: { items: Array.from({ length: n }, (_, i) => prospect(i + 1)) }, cookie: owner });
  assert.equal(r.status, 200);
  const ids = r.data.results.map((x) => x.id);
  for (const id of ids) {
    const p = await pros.getProspect(id);
    const a = await call(api, { method: "PATCH", query: { r: "prospect" }, body: { id, version: p.version, action: "approve" }, cookie: owner });
    assert.equal(a.status, 200, JSON.stringify(a.data));
  }
  return ids;
}

async function approvedCampaign(owner, over) {
  const c = await call(api, { method: "POST", query: { r: "campaign" }, body: Object.assign({ name: "Piloto", copy: "Asunto: Hola\n\nCuerpo", sequenceId: "seq123456", emailAccountId: "acc123456", defaultOwner: "vendedor" }, over || {}), cookie: owner });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  const a = await call(api, { method: "PATCH", query: { r: "campaign" }, body: { id: c.data.campaign.id, version: c.data.campaign.version, action: "approve_copy" }, cookie: owner });
  assert.equal(a.status, 200);
  return a.data.campaign;
}

test("duplicates: same email, existing CRM contact, CRM company and suppressed emails are refused", async () => {
  const { owner } = await setup();
  await crm.createManualContact({ name: "Cliente", company: "Cliente SRL", email: "ya@cliente.do", website: "https://cliente.do" }, "randy");
  await pros.suppress("baja@otro.do", "unsubscribed", "apollo");
  const r = await call(api, {
    method: "POST", query: { r: "prospects" }, cookie: owner,
    body: { items: [prospect(1), prospect(1, { businessName: "Otro" }), prospect(2, { email: "ya@cliente.do" }), prospect(3, { businessName: "Cliente SRL", website: "https://www.cliente.do" }), prospect(4, { email: "baja@otro.do" }), prospect(5, { channel: "whatsapp" })] },
  });
  assert.deepEqual(r.data.results.map((x) => x.error || "ok"), ["ok", "duplicate_contact", "contact_in_crm", "company_in_crm", "suppressed", "channel_not_allowed"]);
  // A second person at the same company reuses the company record.
  await call(api, { method: "POST", query: { r: "prospects" }, cookie: owner, body: { items: [prospect(1, { email: "otra@negocio1.do" })] } });
  const ov = await call(api, { query: { r: "overview" }, cookie: owner });
  assert.equal(ov.data.metrics.companiesResearched, 1);
  assert.equal(ov.data.metrics.verified.pendingApproval, 2);
});

test("approval needs a manager and a verified email; sales only see and edit their own next action", async () => {
  const { owner, sales } = await setup();
  const r = await call(api, { method: "POST", query: { r: "prospects" }, cookie: owner, body: { items: [prospect(1, { emailVerified: false }), prospect(2, { owner: "randy" })] } });
  const [a, b] = r.data.results.map((x) => x.id);
  let p = await pros.getProspect(a);
  assert.equal((await call(api, { method: "PATCH", query: { r: "prospect" }, cookie: sales, body: { id: a, version: p.version, action: "approve" } })).status, 403);
  assert.equal((await call(api, { method: "PATCH", query: { r: "prospect" }, cookie: owner, body: { id: a, version: p.version, action: "approve" } })).data.error, "email_not_verified");
  const list = await call(api, { query: { r: "prospects" }, cookie: sales });
  assert.deepEqual(list.data.prospects.map((x) => x.id), [a]);
  assert.equal((await call(api, { query: { r: "prospect", id: b }, cookie: sales })).status, 404);
  assert.equal((await call(api, { method: "PATCH", query: { r: "prospect" }, cookie: sales, body: { id: a, version: p.version, fields: { email: "x@y.do" } } })).status, 403);
  const ok = await call(api, { method: "PATCH", query: { r: "prospect" }, cookie: sales, body: { id: a, version: p.version, fields: { nextAction: "Llamar", nextActionDate: "2027-01-05" } } });
  assert.equal(ok.data.prospect.nextAction, "Llamar");
  assert.equal((await call(api, { method: "POST", query: { r: "enroll" }, cookie: sales, body: {} })).status, 404);
});

test("editing an approved prospect's email sends it back for approval", async () => {
  const { owner } = await setup();
  const [id] = await importAndApprove(owner, 1);
  const p = await pros.getProspect(id);
  const r = await call(api, { method: "PATCH", query: { r: "prospect" }, cookie: owner, body: { id, version: p.version, fields: { email: "nuevo@negocio1.do", emailVerified: true } } });
  assert.equal(r.data.prospect.status, "pendiente_aprobacion");
});

test("Preview is always simulation: enrollment makes no Apollo call and activation is refused", async () => {
  const { owner } = await setup();
  process.env.APOLLO_API_KEY = "k";
  process.env.PROSPECTING_LIVE = "enabled";
  const ids = await importAndApprove(owner, 2);
  const act = await call(api, { method: "POST", query: { r: "activation" }, cookie: owner, body: { action: "activate", confirm: "ACTIVAR" } });
  assert.equal(act.status, 409);
  assert.ok(act.data.missing.includes("not_production"));
  const camp = await approvedCampaign(owner);
  const e = await call(api, { method: "POST", query: { r: "enroll" }, cookie: owner, body: { campaignId: camp.id, prospectIds: ids } });
  assert.equal(e.data.mode, "simulacion");
  assert.deepEqual(e.data.results.map((x) => x.status), ["inscrito", "inscrito"]);
  assert.equal(apolloCalls.filter((c) => c.method !== "GET").length, 0);
  const ov = await call(api, { query: { r: "overview" }, cookie: owner });
  assert.equal(ov.data.metrics.verified.enrolled, 0);
  assert.equal(ov.data.metrics.simulated.enrolled, 2);
});

test("enrollment needs approved copy and respects the 10-contact pilot and the daily limit", async () => {
  const { owner } = await setup();
  const ids = await importAndApprove(owner, 12);
  const c = await call(api, { method: "POST", query: { r: "campaign" }, cookie: owner, body: { name: "Piloto", copy: "Texto", dailyLimit: 25 } });
  let e = await call(api, { method: "POST", query: { r: "enroll" }, cookie: owner, body: { campaignId: c.data.campaign.id, prospectIds: ids } });
  assert.equal(e.data.error, "copy_not_approved");
  await call(api, { method: "PATCH", query: { r: "campaign" }, cookie: owner, body: { id: c.data.campaign.id, version: c.data.campaign.version, action: "approve_copy" } });
  // Editing the copy voids the approval.
  const camp = await pros.getCampaign(c.data.campaign.id);
  const ed = await call(api, { method: "PATCH", query: { r: "campaign" }, cookie: owner, body: Object.assign({}, camp, { copy: "Otro texto", action: "update" }) });
  assert.equal(ed.data.campaign.copyApproval, null);
  await call(api, { method: "PATCH", query: { r: "campaign" }, cookie: owner, body: { id: camp.id, version: ed.data.campaign.version, action: "approve_copy" } });
  e = await call(api, { method: "POST", query: { r: "enroll" }, cookie: owner, body: { campaignId: camp.id, prospectIds: ids } });
  assert.equal(e.data.results.filter((x) => x.status === "inscrito").length, 10);
  assert.deepEqual(e.data.results.filter((x) => x.error).map((x) => x.error), ["pilot_limit", "pilot_limit"]);

  const c2 = await approvedCampaign(owner, { name: "Otra", dailyLimit: 1 });
  e = await call(api, { method: "POST", query: { r: "enroll" }, cookie: owner, body: { campaignId: c2.id, prospectIds: ids.slice(10) } });
  // 10 already enrolled today on the first campaign: the 1/day limit is used up.
  assert.deepEqual(e.data.results.map((x) => x.error), ["daily_limit", "daily_limit"]);
});

test("simulated positive reply: Interesado, CRM contact, task for the owner, no real email", async () => {
  const { owner } = await setup();
  process.env.RESEND_API_KEY = "re";
  const [id] = await importAndApprove(owner, 1);
  const camp = await approvedCampaign(owner);
  await call(api, { method: "POST", query: { r: "enroll" }, cookie: owner, body: { campaignId: camp.id, prospectIds: [id] } });
  const s = await call(api, { method: "POST", query: { r: "simulate" }, cookie: owner, body: { id, event: "reply:willing_to_meet", text: "Sí, hablemos el jueves" } });
  assert.equal(s.status, 200);
  const p = await pros.getProspect(id);
  assert.equal(p.status, "interesado");
  assert.ok(p.outreach.stoppedAt);
  assert.equal(p.response.class, "willing_to_meet");
  const contact = await crm.getContact(p.handoff.crmContactId);
  assert.equal(contact.source, "prospeccion");
  assert.equal(contact.email, "persona1@negocio1.do");
  const t = await tasks.getTask(p.handoff.taskId);
  assert.equal(t.owner, "vendedor");
  assert.match(t.notes, /Sí, hablemos el jueves/);
  assert.match(t.notes, /Embudo de reservas/);
  assert.equal(p.handoff.notified, "simulado");
  assert.equal(apolloState.resendCalls.length, 0);
  assert.equal(apolloCalls.length, 0);
  // No opportunity is created automatically.
  assert.equal(Number(await store.cmd(["scard", "crm:contact:" + contact.id + ":opps"])), 0);
  // Applying the same reply again changes nothing.
  const again = await call(api, { method: "POST", query: { r: "simulate" }, cookie: owner, body: { id, event: "reply:willing_to_meet" } });
  assert.equal(again.data.unchanged, true);
  const ov = await call(api, { query: { r: "overview" }, cookie: owner });
  assert.equal(ov.data.metrics.simulated.interested, 1);
  assert.equal(ov.data.metrics.simulated.followUpsPending, 1);
  assert.equal(ov.data.metrics.verified.interested, 0);
});

test("simulated bounce and unsubscribe suppress the email for good", async () => {
  const { owner } = await setup();
  const [a, b] = await importAndApprove(owner, 2);
  const camp = await approvedCampaign(owner);
  await call(api, { method: "POST", query: { r: "enroll" }, cookie: owner, body: { campaignId: camp.id, prospectIds: [a, b] } });
  await call(api, { method: "POST", query: { r: "simulate" }, cookie: owner, body: { id: a, event: "bounced" } });
  await call(api, { method: "POST", query: { r: "simulate" }, cookie: owner, body: { id: b, event: "unsubscribed" } });
  assert.equal((await pros.getProspect(a)).status, "rebotado");
  assert.equal((await pros.getProspect(b)).status, "baja");
  assert.equal((await pros.suppression("persona1@negocio1.do")).reason, "bounced");
  assert.equal((await pros.suppression("persona2@negocio2.do")).reason, "unsubscribed");
  const again = await call(api, { method: "POST", query: { r: "prospects" }, cookie: owner, body: { items: [prospect(9, { email: "persona2@negocio2.do" })] } });
  assert.equal(again.data.results[0].error, "suppressed");
});

test("simulation is refused in Production", async () => {
  const { owner } = await setup();
  process.env.VERCEL_ENV = "production";
  process.env.KV_REST_API_URL = "https://mock-preview.upstash.io";
  process.env.KV_REST_API_TOKEN = "mock";
  const r = await call(api, { method: "POST", query: { r: "simulate" }, cookie: owner, body: { id: "p-x", event: "delivered" } });
  assert.equal(r.status, 403);
  delete process.env.KV_REST_API_URL;
  delete process.env.KV_REST_API_TOKEN;
});

test("live (Production + env + key + owner activation): Apollo confirms each step", async () => {
  const { owner } = await setup();
  const ids = await importAndApprove(owner, 3);
  process.env.VERCEL_ENV = "production";
  process.env.KV_REST_API_URL = "https://mock-preview.upstash.io";
  process.env.KV_REST_API_TOKEN = "mock";
  process.env.APOLLO_API_KEY = "k";
  try {
    const camp = await approvedCampaign(owner);
    // Without the owner's activation it is still a simulation.
    assert.equal((await pros.sendingMode()).live, false);
    assert.equal((await call(api, { method: "POST", query: { r: "activation" }, cookie: owner, body: { action: "activate", confirm: "ACTIVAR" } })).status, 409);
    process.env.PROSPECTING_LIVE = "enabled";
    assert.equal((await call(api, { method: "POST", query: { r: "activation" }, cookie: owner, body: { action: "activate" } })).status, 400);
    assert.equal((await call(api, { method: "POST", query: { r: "activation" }, cookie: owner, body: { action: "activate", confirm: "ACTIVAR" } })).status, 200);
    assert.equal((await pros.sendingMode()).live, true);

    apolloState.skip = { appersona3negocio3do: "contacts_without_email" };
    const e = await call(api, { method: "POST", query: { r: "enroll" }, cookie: owner, body: { campaignId: camp.id, prospectIds: ids } });
    assert.equal(e.data.mode, "live");
    assert.deepEqual(e.data.results.map((x) => x.status || x.error), ["inscrito", "inscrito", "skipped_by_apollo"]);
    assert.equal((await pros.getProspect(ids[2])).status, "aprobado");
    const add = apolloCalls.find((c) => c.path.endsWith("/add_contact_ids"));
    assert.equal(add.query.get("send_email_from_email_account_id"), "acc123456");
    assert.equal(add.query.get("sequence_unverified_email"), "false");

    // Enrolled is not sent: nothing counts as contacted until Apollo says so.
    let ov = await call(api, { query: { r: "overview" }, cookie: owner });
    assert.equal(ov.data.metrics.verified.enrolled, 2);
    assert.equal(ov.data.metrics.verified.contacted, 0);

    const now = new Date().toISOString();
    apolloState.messages = [
      { id: "m1", contact_id: "appersona1negocio1do", status: "completed", completed_at: now, subject: "Hola" },
      { id: "m2", contact_id: "appersona2negocio2do", status: "scheduled", completed_at: null },
    ];
    let s = await call(api, { method: "POST", query: { r: "sync" }, cookie: owner });
    assert.ok(s.data.applied >= 2);
    assert.equal((await pros.getProspect(ids[0])).status, "enviado");
    assert.equal((await pros.getProspect(ids[1])).status, "inscrito");

    apolloState.messages[0] = Object.assign({}, apolloState.messages[0], { replied: true, reply_class: "follow_up_question" });
    await call(api, { method: "POST", query: { r: "sync" }, cookie: owner });
    const p = await pros.getProspect(ids[0]);
    assert.equal(p.status, "interesado");
    const stop = apolloCalls.find((c) => c.path.endsWith("/remove_or_stop_contact_ids"));
    assert.equal(stop.query.get("mode"), "stop");
    assert.equal(stop.query.get("contact_ids[]"), "appersona1negocio1do");
    assert.equal(p.handoff.notified, "not_configured");
    ov = await call(api, { query: { r: "overview" }, cookie: owner });
    assert.equal(ov.data.metrics.verified.contacted, 1);
    assert.equal(ov.data.metrics.verified.delivered, 1);
    assert.equal(ov.data.metrics.verified.replies, 1);
    assert.equal(ov.data.metrics.verified.interested, 1);
    assert.equal(ov.data.metrics.verified.followUpsPending, 1);
    const events = await pros.listEvents(ids[0]);
    assert.ok(events.filter((x) => x.type === "sent")[0].verified);

    // Kill switch stops the rest and turns live sending off.
    const k = await call(api, { method: "POST", query: { r: "stop_all" }, cookie: owner, body: { confirm: "DETENER" } });
    assert.equal(k.data.stopped, 1);
    assert.equal((await pros.getProspect(ids[1])).status, "detenido");
    assert.equal((await pros.sendingMode()).live, false);
  } finally {
    process.env.VERCEL_ENV = "preview";
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
  }
});

test("a positive reply notifies the owner by internal email when Resend is set up", async () => {
  const { owner } = await setup();
  const [id] = await importAndApprove(owner, 1);
  process.env.VERCEL_ENV = "production";
  process.env.KV_REST_API_URL = "https://mock-preview.upstash.io";
  process.env.KV_REST_API_TOKEN = "mock";
  process.env.APOLLO_API_KEY = "k";
  process.env.PROSPECTING_LIVE = "enabled";
  process.env.RESEND_API_KEY = "re";
  try {
    const camp = await approvedCampaign(owner);
    await pros.setActivation(true, "randy");
    await call(api, { method: "POST", query: { r: "enroll" }, cookie: owner, body: { campaignId: camp.id, prospectIds: [id] } });
    apolloState.messages = [{ id: "m9", contact_id: "appersona1negocio1do", status: "completed", completed_at: new Date().toISOString(), replied: true, reply_class: "willing_to_meet" }];
    await pros.sync("test", { force: true });
    assert.equal(apolloState.resendCalls.length, 1);
    assert.deepEqual(apolloState.resendCalls[0].to, ["vendedor@mvrtin.test"]);
    assert.equal((await pros.getProspect(id)).handoff.notified, "email");
  } finally {
    process.env.VERCEL_ENV = "preview";
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
  }
});

test("cron sync needs the shared secret", async () => {
  process.env.CRON_SECRET = "s3cret";
  assert.equal((await call(api, { query: { r: "cron" } })).status, 401);
  const r = await new Promise((resolve) => {
    const res = { status(c) { this.c = c; return this; }, json(d) { resolve({ status: this.c, data: d }); }, setHeader() {} };
    api({ method: "GET", query: { r: "cron" }, headers: { authorization: "Bearer s3cret" } }, res);
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.skipped, "apollo_not_configured");
});
