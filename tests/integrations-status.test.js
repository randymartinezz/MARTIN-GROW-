"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { install, call } = require("./redis-mock");

const mock = install();
const store = require("../api/_lib/store");
const meApi = require("../api/admin/me");

async function staff(username, role) {
  await store.saveUser(username, { username, role, passwordHash: "x", disabled: false });
  await store.createSession("tok-" + username, { username, role }, 3600);
  return "mg_admin_session=tok-" + username;
}

test.beforeEach(() => {
  mock.reset();
  delete process.env.CALENDLY_WEBHOOK_SIGNING_KEY;
});

test("the Calendly confirmation status counts a signing key stored in the database", async () => {
  const randy = await staff("randy", "owner");
  let me = await call(meApi, { cookie: randy });
  assert.equal(me.data.integrations.calendlyWebhook, false, "nothing configured yet");

  await store.setCalendlyWebhookSigningKey("k".repeat(64));
  me = await call(meApi, { cookie: randy });
  assert.equal(me.data.integrations.calendlyWebhook, true);
  assert.ok(!JSON.stringify(me.data).includes("k".repeat(64)), "the key itself is never returned");
});

test("the env var still counts, and sales accounts get no integration status", async () => {
  process.env.CALENDLY_WEBHOOK_SIGNING_KEY = "from-env";
  const sere = await staff("seretusol", "manager");
  assert.equal((await call(meApi, { cookie: sere })).data.integrations.calendlyWebhook, true);
  const sales = await staff("vendedor", "sales");
  assert.equal((await call(meApi, { cookie: sales })).data.integrations, undefined);
  delete process.env.CALENDLY_WEBHOOK_SIGNING_KEY;
});
