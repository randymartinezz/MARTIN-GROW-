"use strict";

const test = require("node:test");
const assert = require("node:assert");

const sales = require("../api/_lib/sales-whatsapp");

test("corporate sales WhatsApp number: default, env override, invalid env", () => {
  const prev = process.env.MG_SALES_WHATSAPP;
  try {
    delete process.env.MG_SALES_WHATSAPP;
    assert.deepStrictEqual(sales.get(), {
      number: "18094572452",
      display: "+1 (809) 457-2452",
      url: "https://wa.me/18094572452",
      source: "default",
    });
    process.env.MG_SALES_WHATSAPP = "+1 (809) 555-0101";
    assert.strictEqual(sales.get().number, "18095550101");
    assert.strictEqual(sales.get().source, "env");
    process.env.MG_SALES_WHATSAPP = "no es un número";
    assert.strictEqual(sales.get().number, "18094572452");
  } finally {
    if (prev === undefined) delete process.env.MG_SALES_WHATSAPP;
    else process.env.MG_SALES_WHATSAPP = prev;
  }
  assert.strictEqual(
    sales.chatUrl("18094572452", sales.GREETING),
    "https://wa.me/18094572452?text=" + encodeURIComponent(sales.GREETING)
  );
});

test("GET /api/config exposes only the public number and link", async () => {
  const handler = require("../api/config");
  let body;
  const res = {
    setHeader() {},
    status() { return this; },
    json(b) { body = b; },
    send() {},
  };
  await handler({ method: "GET" }, res);
  assert.deepStrictEqual(body.salesWhatsapp, { number: "18094572452", url: "https://wa.me/18094572452" });
});
