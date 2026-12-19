"use strict";

/* ====================================================================
   Registration of an existing client: links the commercial and
   financial records to a client project that already exists (portal,
   accounts and project are never recreated or changed, only the CRM link
   is added to the project record, as in onboarding "link").

   Owner only, two steps (like the CRM backfill):
     plan(key)        dry run: what exists, what would be created or
                      reused. Writes nothing.
     run(key, by)     applies the plan. Idempotent: running it again
                      finds everything in place and creates nothing.

   Nothing unknown is invented: a payment whose date or method isn't
   confirmed is recorded without a date and with method "por_confirmar";
   no delivery date is set.
   ==================================================================== */

const store = require("./store");
const fin = require("./finance");
const rev = require("./finance-revenue");
const commercial = require("./finance-commercial");
const pipeline = require("./crm-pipeline");
const crm = require("./crm");

const { cmd } = store;

const CLIENTS = {
  "verano-desert": {
    clientId: "verano-desert",
    businessName: "VERANO DESERT®",
    match: "verano desert",
    oppTitle: "VERANO DESERT® · MARTIN GROW SYSTEM®",
    terms: {
      clientNumber: "001",
      service: "MARTIN GROW SYSTEM® — Transformación digital en 14 días",
      price: "2500",
      discountType: "monto",
      discount: "100",
      downPayment: "1000",
      condition: "contra_entrega",
    },
    downPayment: {
      type: "anticipo",
      amount: "1000",
      notes: "Anticipo registrado en el alta del cliente. Fecha y método de pago por confirmar.",
    },
  },
};

function norm(s) {
  return String(s || "").toLowerCase().replace(/[®™©]/g, "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

async function findContacts(spec) {
  const all = await crm.listContacts(5000);
  return all.filter((c) => norm(c.company) === spec.match || norm(c.name) === spec.match);
}

// Reads the current state and decides each step. Never writes.
async function plan(key) {
  const spec = CLIENTS[key];
  if (!spec) return { error: "unknown_client" };
  const project = await store.getProject(spec.clientId);
  const out = { key, clientId: spec.clientId, businessName: spec.businessName, steps: [], blocking: null };
  if (!project) {
    out.blocking = "project_not_found";
    return out;
  }
  out.project = { clientId: spec.clientId, businessName: project.businessName || spec.clientId, status: project.status || "in_progress" };

  // 1. The deal: the one already linked to the project, if any.
  let opp = null;
  const linkedId = (project.crm && project.crm.opportunityId) || (await cmd(["get", "crm:projectopp:" + spec.clientId]));
  if (linkedId) opp = await pipeline.getOpp(linkedId);

  // 2. The contact.
  let contact = null;
  if (opp) contact = await crm.getContact(opp.contactId);
  else if (project.crm && project.crm.contactId) contact = await crm.getContact(project.crm.contactId);
  if (!contact) {
    const found = await findContacts(spec);
    if (found.length > 1) {
      out.blocking = "ambiguous_contact";
      out.candidates = found.map((c) => ({ id: c.id, name: c.name, company: c.company, email: c.email }));
      return out;
    }
    contact = found[0] || null;
  }
  out.steps.push(contact
    ? { step: "contact", action: "reuse", id: contact.id, label: contact.company || contact.name }
    : { step: "contact", action: "create", label: spec.businessName });

  // 3. A deal of that contact we can reuse: won and not linked to another
  // project first, then an open one; otherwise a new won deal.
  if (!opp && contact) {
    const opps = await pipeline.listOppsForContact(contact.id);
    const free = (o) => !o.projectClientId || o.projectClientId === spec.clientId;
    opp = opps.find((o) => o.stage === "ganado" && free(o)) || opps.find((o) => pipeline.isOpen(o)) || null;
  }
  if (opp) {
    out.steps.push({ step: "opportunity", action: opp.stage === "ganado" ? "reuse" : "move_to_won", id: opp.id, label: opp.title, from: opp.stage, value: opp.value, currency: opp.currency });
    if (opp.currency && opp.currency !== "USD" && opp.value !== null) {
      out.blocking = "opportunity_not_usd";
      return out;
    }
  } else {
    out.steps.push({ step: "opportunity", action: "create", label: spec.oppTitle });
  }

  // 4. Commercial terms.
  const built = commercial.buildTerms(spec.terms, null);
  if (built.error) {
    out.blocking = built.error;
    return out;
  }
  const t = built.terms;
  const same = opp && opp.terms && ["priceCents", "discountCents", "finalCents", "downPaymentCents", "condition", "clientNumber"].every((k) => opp.terms[k] === t[k]);
  out.steps.push({ step: "terms", action: same ? "in_place" : "set", priceCents: t.priceCents, discountCents: t.discountCents, discountPct: t.discountPct, finalCents: t.finalCents, downPaymentCents: t.downPaymentCents, condition: t.condition, clientNumber: t.clientNumber });
  if (!same) {
    const owner = await cmd(["get", "fin:clientno:" + t.clientNumber.toLowerCase()]);
    if (owner && (!opp || owner !== opp.id)) {
      out.blocking = "client_number_taken";
      return out;
    }
  }

  // 5. Link to the existing project.
  const linked = opp && opp.projectClientId === spec.clientId && project.crm && project.crm.opportunityId === opp.id;
  if (!linked && opp && opp.projectClientId && opp.projectClientId !== spec.clientId) {
    out.blocking = "opportunity_linked_to_other_project";
    return out;
  }
  out.steps.push({ step: "project_link", action: linked ? "in_place" : "link", clientId: spec.clientId });

  // 6. The down payment, once.
  const pays = opp ? (await rev.paymentsForOpp(opp.id)).filter((p) => !p.archived) : [];
  const hasDown = pays.some((p) => p.type === spec.downPayment.type);
  out.steps.push({ step: "down_payment", action: hasDown ? "in_place" : "create", amountCents: fin.parseMoney(spec.downPayment.amount), existingPayments: pays.length });

  out.done = out.steps.every((s) => s.action === "reuse" || s.action === "in_place");
  return out;
}

async function run(key, by) {
  const spec = CLIENTS[key];
  if (!spec) return { error: "unknown_client" };
  const lockKey = "fin:register:" + key + ":lock";
  if ((await cmd(["set", lockKey, by, "NX", "EX", "60"])) !== "OK") return { error: "registration_in_progress" };
  try {
    const p = await plan(key);
    if (p.blocking) return { error: p.blocking, plan: p };
    if (p.done) return { plan: p, created: [], alreadyRegistered: true };
    const created = [];
    const step = (name) => p.steps.find((s) => s.step === name);

    // Contact.
    let contactId = step("contact").id;
    if (step("contact").action === "create") {
      const r = await crm.createManualContact({ name: spec.businessName, company: spec.businessName }, by);
      if (r.error) return { error: r.error };
      contactId = r.contact.id;
      created.push("contact");
    }

    // Deal, won.
    const o = step("opportunity");
    let opp;
    if (o.action === "create") {
      const r = await pipeline.createOpp(contactId, { title: spec.oppTitle, stage: "ganado", currency: "USD", source: "registro" }, by);
      if (r.error) return { error: r.error };
      opp = r.opp;
      created.push("opportunity");
    } else {
      opp = await pipeline.getOpp(o.id);
      if (opp.stage !== "ganado") {
        const r = await pipeline.updateOpp(opp.id, { stage: "ganado" }, opp.version, by, []);
        if (r.error) return { error: r.error };
        opp = r.opp;
        created.push("stage_won");
      }
    }

    // Terms (sets the deal value to the final contracted amount).
    if (step("terms").action === "set") {
      const r = await commercial.setTerms(opp.id, spec.terms, opp.version, by);
      if (r.error) return { error: r.error };
      opp = r.opp;
      created.push("terms");
    }

    // Link the existing project (only the crm field is added to it).
    if (step("project_link").action === "link") {
      const reserved = await cmd(["set", "crm:projectopp:" + spec.clientId, opp.id, "NX"]);
      if (reserved !== "OK" && (await cmd(["get", "crm:projectopp:" + spec.clientId])) !== opp.id) return { error: "project_linked_to_other_deal" };
      const project = await store.getProject(spec.clientId);
      const now = new Date().toISOString();
      project.crm = { opportunityId: opp.id, contactId: opp.contactId, scope: spec.terms.service, linkedAt: now, linkedBy: by };
      await store.saveProject(spec.clientId, project);
      opp = await pipeline.getOpp(opp.id);
      opp.projectClientId = spec.clientId;
      opp.onboarding = Object.assign({}, opp.onboarding || {}, {
        status: "linked",
        scope: (opp.onboarding && opp.onboarding.scope) || spec.terms.service,
        agreedStartDate: (opp.onboarding && opp.onboarding.agreedStartDate) || project.startDate || null,
        scopeConfirmed: true,
        requirementsReceived: true,
        clientId: spec.clientId,
        startedAt: (opp.onboarding && opp.onboarding.startedAt) || now,
        startedBy: (opp.onboarding && opp.onboarding.startedBy) || by,
        completedAt: now,
        completedBy: by,
        source: "registro",
      });
      opp.updatedAt = now;
      opp.updatedBy = by;
      opp.version = (opp.version || 1) + 1;
      await cmd(["set", "crm:opp:" + opp.id, JSON.stringify(opp)]);
      await crm.logActivity(opp.contactId, "project_linked", by, { oppId: opp.id, clientId: spec.clientId });
      created.push("project_link");
    }

    // Down payment: once per registration, whatever happens to the lock.
    if (step("down_payment").action === "create") {
      const marker = "fin:register:" + key + ":down";
      if ((await cmd(["set", marker, opp.id, "NX"])) === "OK") {
        const r = await rev.createPayment({
          oppId: opp.id,
          type: spec.downPayment.type,
          amount: spec.downPayment.amount,
          currency: "USD",
          dateUnknown: true,
          method: "por_confirmar",
          notes: spec.downPayment.notes,
        }, by);
        if (r.error) {
          await cmd(["del", marker]);
          return { error: r.error };
        }
        created.push("down_payment");
      }
    }

    await fin.audit(by, "client_registered", "client", spec.clientId, { opportunity: [null, opp.id], created: [null, created.join(", ")] });
    return { plan: await plan(key), created, oppId: opp.id };
  } finally {
    await cmd(["del", lockKey]);
  }
}

module.exports = { CLIENTS, plan, run };
