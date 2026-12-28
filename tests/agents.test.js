"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { install, call } = require("./redis-mock");

const mock = install();
const store = require("../api/_lib/store");
const lib = require("../api/_lib/agents");
const api = require("../api/admin/agents");
const file = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

async function staff(username, role) {
  await store.saveUser(username, { username, role, email: username + "@example.com", passwordHash: "x", disabled: false });
  await store.createSession("tok-" + username, { username, role }, 3600);
  return "mg_admin_session=tok-" + username;
}
const get = (cookie, query) => call(api, { cookie, query });
const post = (cookie, body) => call(api, { method: "POST", cookie, body });
const one = (res, key) => res.data.agents.find((a) => a.key === key);

test.beforeEach(() => mock.reset());

test("five agents: Sales, Business Smart and CFO with Randy's prompts as version 1, the others pending, no made-up history", async () => {
  const owner = await staff("randy", "owner");
  const res = await get(owner);
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.agents.map((a) => a.key), ["sales", "business", "content", "video", "cfo"]);
  res.data.agents.forEach((a) => {
    const text = { sales: ["MVRTIN GROW® — MASTER SALES INTELLIGENCE AGENT\n", "ESPERA LA PRIMERA MISIÓN."], business: ["MVRTIN GROW® — BUSINESS SMARTH AGENT™\n", "Espera mi primera empresa."], cfo: ["MVRTIN GROW® | CORPORATE CFO\n", "YOUR MISSION IS TO MAKE IT FINANCIALLY STRONG."] }[a.key];
    if (text) {
      assert.deepEqual([a.status, a.prompt.version, a.prompt.by], ["ready", 1, "Randy"]);
      assert.ok(a.prompt.text.startsWith(text[0]) && a.prompt.text.endsWith(text[1]));
    } else {
      assert.equal(a.status, "pending");
      assert.equal(a.prompt, null);
    }
    assert.equal(a.notes, null);
  });
  assert.deepEqual((await get(owner, { history: "sales" })).data.versions, []);
});

test("Astra imports a CSV with exactly the columns the Sales prompt asks for", async () => {
  const owner = await staff("randy", "owner");
  const header = one(await get(owner), "sales").prompt.text.split("\n").find((l) => l.startsWith("business_name,"));
  assert.equal(header.split(",").length, 13);
  const row = 'Café Playa,Restaurante,Bávaro,https://cafeplaya.example,+1 809 555 0101,hola@cafeplaya.example,https://www.instagram.com/cafeplaya,https://wa.me/18095550101,https://cafeplaya.example | https://maps.example/cafe,Reservas | Menú | SEO,"Buena reputación, web lenta",85,"Hola, soy Randy."';
  const res = await call(require("../api/admin/outreach"), { method: "POST", cookie: owner, query: { r: "import" }, body: { text: header + "\n" + row } });
  const [line] = res.data.report;
  assert.deepEqual([line.errors, line.warnings], [[], []]);
  const p = await require("../api/_lib/outreach").getProspect(line.id);
  const b = p.business;
  assert.deepEqual([b.name, b.category, b.location, b.website, b.email, b.whatsappUrl], ["Café Playa", "Restaurante", "Bávaro", "https://cafeplaya.example/", "hola@cafeplaya.example", "https://wa.me/18095550101"]);
  assert.match(b.instagram, /cafeplaya/);
  assert.deepEqual([p.waNumber, p.sources.length, p.opportunities, p.findings, p.score], ["18095550101", 2, ["Reservas", "Menú", "SEO"], "Buena reputación, web lenta", 85]);
});

test("a new version of the first prompt keeps the original in the history", async () => {
  const owner = await staff("randy", "owner");
  const first = one(await get(owner), "business");
  assert.equal((await post(owner, { agent: "business", action: "notes", text: "n", rev: 0 })).status, 200);
  assert.equal((await post(owner, { agent: "business", action: "publish", text: "Nuevo", rev: 1 })).data.agent.prompt.version, 2);
  assert.deepEqual((await get(owner, { history: "business" })).data.versions, [first.prompt]);
});

test("only signed-in staff can read, and only owner and manager can change", async () => {
  assert.equal((await get()).status, 401);
  assert.equal((await post(undefined, { agent: "sales", action: "publish", text: "x", rev: 0 })).status, 401);
  const sales = await staff("luis", "sales");
  assert.equal((await get(sales)).data.canEdit, false);
  assert.equal((await get(sales, { history: "sales" })).status, 403);
  for (const action of ["publish", "draft", "discard_draft", "notes"]) {
    assert.equal((await post(sales, { agent: "sales", action, text: "x", rev: 0 })).status, 403);
  }
  for (const role of ["owner", "manager"]) {
    mock.reset();
    const cookie = await staff("u-" + role, role);
    assert.equal((await get(cookie)).data.canEdit, true);
    assert.equal((await post(cookie, { agent: "video", action: "publish", text: "Prompt", rev: 0 })).status, 200);
  }
});

test("publishing stores the exact text with version, date and author, and keeps the replaced ones", async () => {
  const sol = await staff("seretusol", "manager");
  const text = "  MISSION: <b>find</b>\r\n\r\n- \"Ñandú\" & más 🚀\n";
  const before = Date.now();
  const first = await post(sol, { agent: "content", action: "publish", text, rev: 0 });
  assert.equal(first.data.agent.status, "ready");
  const saved = one(await get(sol), "content");
  assert.equal(saved.prompt.text, text.replace(/\r\n/g, "\n"));
  assert.equal(saved.prompt.version, 1);
  assert.equal(saved.prompt.by, "seretusol");
  assert.ok(saved.prompt.at >= before && saved.prompt.at <= Date.now());
  assert.equal(one(await get(sol), "video").status, "pending", "other agents are untouched");

  await post(sol, { agent: "content", action: "publish", text: "Second", rev: 1 });
  assert.equal(one(await get(sol), "content").prompt.version, 2);
  const old = (await get(sol, { history: "content" })).data.versions;
  assert.deepEqual(old.map((v) => [v.version, v.by]), [[1, "seretusol"]]);
  assert.equal((await post(sol, { agent: "content", action: "publish", text: "Second", rev: 2 })).data.error, "no_changes");
});

test("a draft leaves the agent pending, or its published version in place, and sales never sees it", async () => {
  const owner = await staff("randy", "owner");
  const sales = await staff("luis", "sales");
  await post(owner, { agent: "content", action: "draft", text: "Idea", rev: 0 });
  assert.equal(one(await get(owner), "content").status, "pending");
  assert.equal(one(await get(owner), "content").draft.text, "Idea");
  assert.equal("draft" in one(await get(sales), "content"), false);

  await post(owner, { agent: "content", action: "publish", text: "Final", rev: 1 });
  assert.equal(one(await get(owner), "content").draft, null);
  await post(owner, { agent: "content", action: "draft", text: "Next", rev: 2 });
  assert.equal(one(await get(sales), "content").prompt.text, "Final");
  await post(owner, { agent: "content", action: "discard_draft", rev: 3 });
  assert.equal(one(await get(owner), "content").draft, null);
  assert.equal(one(await get(owner), "content").prompt.text, "Final");
});

test("two people editing at once: the second save is refused, not lost silently", async () => {
  const owner = await staff("randy", "owner");
  const sol = await staff("seretusol", "manager");
  const both = await Promise.all([
    post(owner, { agent: "content", action: "publish", text: "A", rev: 0 }),
    post(sol, { agent: "content", action: "publish", text: "B", rev: 0 }),
  ]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal(one(await get(owner), "content").prompt.version, 1);
  assert.equal((await post(sol, { agent: "content", action: "notes", text: "n", rev: 0 })).data.error, "version_conflict");
  assert.equal((await post(sol, { agent: "content", action: "notes", text: "n", rev: 1 })).status, 200, "the lock is released");
});

test("notes are saved and cleared; bad input changes nothing", async () => {
  const owner = await staff("randy", "owner");
  await post(owner, { agent: "video", action: "notes", text: "Usar 9:16", rev: 0 });
  assert.equal(one(await get(owner), "video").notes.text, "Usar 9:16");
  assert.equal(one(await get(owner), "video").status, "pending", "notes do not configure an agent");
  await post(owner, { agent: "video", action: "notes", text: " ", rev: 1 });
  assert.equal(one(await get(owner), "video").notes, null);

  const bad = [
    [{ agent: "research", action: "publish", text: "x", rev: 0 }, 404, "unknown_agent"],
    [{ agent: "content", action: "publish", text: " \n", rev: 0 }, 400, "empty_prompt"],
    [{ agent: "content", action: "publish", text: { a: 1 }, rev: 0 }, 400, "empty_prompt"],
    [{ agent: "content", action: "draft", text: "x".repeat(lib.PROMPT_MAX + 1), rev: 0 }, 400, "too_long"],
    [{ agent: "content", action: "run", text: "x", rev: 0 }, 400, "invalid_action"],
    [{ agent: "content", action: "publish", text: "x" }, 409, "version_conflict"],
  ];
  for (const [body, status, error] of bad) {
    const res = await post(owner, body);
    assert.deepEqual([res.status, res.data.error], [status, error]);
  }
  assert.equal(one(await get(owner), "content").rev, 0);
  assert.equal((await get(owner, { history: "nope" })).status, 404);
  assert.equal((await call(api, { method: "DELETE", cookie: owner })).status, 405);
});

test("the page has the same agents, its images exist and it loads nothing external", () => {
  const js = file("admin/agents.js");
  assert.deepEqual([...js.matchAll(/^ {6}key: "(\w+)"/gm)].map((m) => m[1]), lib.AGENTS);
  for (const f of ["office", "office-1000", "office-phone", ...lib.AGENTS.flatMap((k) => ["mask-" + k, "avatar-" + k, k + "-head", k + "-arml", k + "-armr", "near-" + k, "near-" + k + "-wide", "near-" + k + "-head", "near-" + k + "-arml", "near-" + k + "-armr"])]) {
    assert.ok(fs.existsSync(path.join(__dirname, "../admin/office", f + ".webp")), f);
  }
  assert.doesNotMatch(file("admin/agents.css"), /url\("?https?:/);
  assert.match(file("admin/index.html"), /data-view-tab="agents" data-roles="owner manager sales"/);
  assert.doesNotMatch(file("index.html") + file("client/index.html"), /agents\.(js|css)/);
});

test("zoomed in, the page drops its blur but the robots keep moving, and leaving the page undoes it", () => {
  const css = file("admin/agents.css"), js = file("admin/agents.js");
  assert.doesNotMatch(css, /\.ag-zoomed[^{]*\.ag-(part|head|arm|eyes)/);
  assert.match(css, /\.ag-zoomed :is\(\.ag-glass, \.admin-card\) \{ -webkit-backdrop-filter: none; backdrop-filter: none; \}/);
  assert.match(js, /classList\.toggle\("ag-zoomed", on\)/);
  assert.match(js, /function leave\(\) \{[^}]*"ag-lock", "ag-zoomed"/);
});
