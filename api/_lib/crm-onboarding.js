"use strict";

/* ====================================================================
   Growth CRM — Phase D: won deal -> client onboarding.

   Three records stay separate on purpose:
     sales     opportunity.stage ("ganado" = the deal is won, nothing more)
     payment   opportunity.payment.status, recorded by hand by staff
     delivery  the client project (project:<clientId>) and its roadmap

   Winning a deal creates nothing. Staff open onboarding on a won deal,
   record the agreed scope and start date and confirm the requirements;
   only then can they create the client project (with the same logic as
   Clientes → "+ Nuevo cliente") or link an existing one.

   Duplicate protection
     crm:projectopp:<clientId> -> opportunity id (SET NX): one project is
       linked to at most one deal, and a deal to at most one project.
     Creating refuses a client id that already exists (link it instead).
     A client account username that already exists is refused.

   The 14-day roadmap of a template still starts as a draft that has to
   be approved and published in Clientes before the client sees it.
   ==================================================================== */

const store = require("./store");
const auth = require("./auth");
const crm = require("./crm");
const pipeline = require("./crm-pipeline");
const { buildProject } = require("./project-create");
const model = require("./project-model");

const PAYMENT_STATUSES = ["sin_registrar", "pendiente", "parcial", "pagado"];
const CLIENT_ID_PATTERN = /^[a-z0-9-]{2,64}$/;
const USERNAME_PATTERN = /^[a-z0-9_.-]{3,32}$/;

function clean(v, max) {
  return typeof v === "string" ? v.slice(0, max).trim() : "";
}

function emptyOnboarding() {
  return {
    status: "draft",
    scope: "",
    agreedStartDate: null,
    scopeConfirmed: false,
    requirementsReceived: false,
    clientId: null,
    startedAt: null,
    startedBy: null,
    completedAt: null,
    completedBy: null,
  };
}

function missingRequirements(o) {
  const missing = [];
  if (!o.scope) missing.push("scope");
  if (!o.agreedStartDate) missing.push("agreedStartDate");
  if (!o.scopeConfirmed) missing.push("scopeConfirmed");
  if (!o.requirementsReceived) missing.push("requirementsReceived");
  return missing;
}

async function saveOppAndBump(opp, by) {
  opp.updatedAt = new Date().toISOString();
  opp.updatedBy = by;
  opp.version = (opp.version || 1) + 1;
  await store.cmd(["set", "crm:opp:" + opp.id, JSON.stringify(opp)]);
  await store.cmd(["zadd", "crm:opps", String(Date.now()), opp.id]);
  return opp;
}

// Records payment status by hand. Never changes the sales stage.
async function setPayment(oppId, status, note, expectedVersion, by) {
  const opp = await pipeline.getOpp(oppId);
  if (!opp) return { error: "not_found" };
  if (Number(expectedVersion) !== Number(opp.version)) return { error: "version_conflict", opp };
  if (PAYMENT_STATUSES.indexOf(status) === -1) return { error: "invalid_payment_status" };
  const from = (opp.payment && opp.payment.status) || "sin_registrar";
  opp.payment = { status, note: clean(note, 300), updatedAt: new Date().toISOString(), updatedBy: by };
  await saveOppAndBump(opp, by);
  if (from !== status) await crm.logActivity(opp.contactId, "payment_status_changed", by, { oppId: opp.id, from, to: status });
  return { opp };
}

// Saves the onboarding checklist (scope, agreed start, confirmations).
async function saveOnboarding(oppId, fields, expectedVersion, by) {
  const opp = await pipeline.getOpp(oppId);
  if (!opp) return { error: "not_found" };
  if (Number(expectedVersion) !== Number(opp.version)) return { error: "version_conflict", opp };
  if (opp.stage !== "ganado") return { error: "deal_not_won" };
  const o = Object.assign(emptyOnboarding(), opp.onboarding || {});
  if (o.status === "linked") return { error: "onboarding_already_linked" };
  const started = !opp.onboarding;
  if (fields.scope !== undefined) o.scope = clean(fields.scope, 4000);
  if (fields.agreedStartDate !== undefined) {
    if (fields.agreedStartDate && !model.isDate(fields.agreedStartDate)) return { error: "invalid_date" };
    o.agreedStartDate = fields.agreedStartDate || null;
  }
  if (fields.scopeConfirmed !== undefined) o.scopeConfirmed = fields.scopeConfirmed === true;
  if (fields.requirementsReceived !== undefined) o.requirementsReceived = fields.requirementsReceived === true;
  if (started) {
    o.startedAt = new Date().toISOString();
    o.startedBy = by;
  }
  o.status = missingRequirements(o).length ? "draft" : "ready";
  opp.onboarding = o;
  await saveOppAndBump(opp, by);
  await crm.logActivity(opp.contactId, started ? "onboarding_started" : "onboarding_updated", by, { oppId: opp.id, status: o.status });
  return { opp };
}

async function reserveProjectForOpp(clientId, oppId) {
  const won = await store.cmd(["set", "crm:projectopp:" + clientId, oppId, "NX"]);
  if (won === "OK") return true;
  return (await store.cmd(["get", "crm:projectopp:" + clientId])) === oppId;
}

function readyCheck(opp) {
  if (opp.stage !== "ganado") return "deal_not_won";
  const o = opp.onboarding;
  if (!o) return "onboarding_not_started";
  if (o.status === "linked" || opp.projectClientId) return "onboarding_already_linked";
  if (missingRequirements(o).length) return "onboarding_requirements_missing";
  return null;
}

async function finish(opp, clientId, how, by) {
  const now = new Date().toISOString();
  opp.projectClientId = clientId;
  opp.onboarding.status = "linked";
  opp.onboarding.clientId = clientId;
  opp.onboarding.completedAt = now;
  opp.onboarding.completedBy = by;
  await saveOppAndBump(opp, by);
  await crm.logActivity(opp.contactId, how === "created" ? "project_created" : "project_linked", by, { oppId: opp.id, clientId });
}

// Creates the client project (+ optional first client account) for a
// won deal whose onboarding requirements are confirmed.
// fields: { clientId, businessName?, template?, username?, password? }
async function createProjectForOpp(oppId, fields, expectedVersion, by) {
  const opp = await pipeline.getOpp(oppId);
  if (!opp) return { error: "not_found" };
  if (Number(expectedVersion) !== Number(opp.version)) return { error: "version_conflict", opp };
  const notReady = readyCheck(opp);
  if (notReady) return { error: notReady };

  const clientId = clean(fields.clientId, 64).toLowerCase();
  if (!CLIENT_ID_PATTERN.test(clientId)) return { error: "invalid_client_id" };
  const username = clean(fields.username, 32).toLowerCase();
  const password = typeof fields.password === "string" ? fields.password : "";
  if (username || password) {
    if (!USERNAME_PATTERN.test(username)) return { error: "invalid_username" };
    if (password.length < 10) return { error: "weak_password" };
    if (await store.getClientUser(username)) return { error: "user_exists" };
  }
  if (await store.getProject(clientId)) return { error: "client_id_exists" };

  const contact = await crm.getContact(opp.contactId);
  const built = buildProject(
    clientId,
    {
      businessName: clean(fields.businessName, 200) || (contact && contact.company) || opp.title,
      startDate: opp.onboarding.agreedStartDate,
      template: fields.template ? String(fields.template) : undefined,
    },
    by
  );
  if (built.error) return { error: built.error };

  if (!(await reserveProjectForOpp(clientId, opp.id))) return { error: "project_linked_to_other_deal" };
  // Re-check after the reservation: another request may have created it.
  if (await store.getProject(clientId)) {
    await store.cmd(["del", "crm:projectopp:" + clientId]);
    return { error: "client_id_exists" };
  }
  const project = Object.assign(built.project, {
    crm: { opportunityId: opp.id, contactId: opp.contactId, scope: opp.onboarding.scope, linkedAt: new Date().toISOString(), linkedBy: by },
  });
  await store.saveProject(clientId, project);
  await store.addClientIdToIndex(clientId);
  if (username) {
    const passwordHash = await auth.hashPassword(password);
    await store.saveClientUser(username, { username, passwordHash, clientId, disabled: false, createdAt: new Date().toISOString() });
    await store.addClientAccountToProject(clientId, username);
  }
  await finish(opp, clientId, "created", by);
  return { opp, project: { clientId, businessName: project.businessName, roadmapDraft: Boolean(project.roadmapDraft) }, account: username || null };
}

// Links an existing client project to a won deal (no new project).
async function linkProjectToOpp(oppId, clientIdRaw, expectedVersion, by) {
  const opp = await pipeline.getOpp(oppId);
  if (!opp) return { error: "not_found" };
  if (Number(expectedVersion) !== Number(opp.version)) return { error: "version_conflict", opp };
  const notReady = readyCheck(opp);
  if (notReady) return { error: notReady };
  const clientId = clean(clientIdRaw, 64).toLowerCase();
  const project = CLIENT_ID_PATTERN.test(clientId) ? await store.getProject(clientId) : null;
  if (!project) return { error: "project_not_found" };
  if (project.crm && project.crm.opportunityId && project.crm.opportunityId !== opp.id) return { error: "project_linked_to_other_deal" };
  if (!(await reserveProjectForOpp(clientId, opp.id))) return { error: "project_linked_to_other_deal" };
  // Additive: only the crm link is added to the project record.
  project.crm = { opportunityId: opp.id, contactId: opp.contactId, scope: opp.onboarding.scope, linkedAt: new Date().toISOString(), linkedBy: by };
  await store.saveProject(clientId, project);
  await finish(opp, clientId, "linked", by);
  return { opp, project: { clientId, businessName: project.businessName } };
}

module.exports = {
  PAYMENT_STATUSES,
  missingRequirements,
  setPayment,
  saveOnboarding,
  createProjectForOpp,
  linkProjectToOpp,
};
