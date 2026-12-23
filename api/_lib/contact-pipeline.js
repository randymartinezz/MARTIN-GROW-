"use strict";

/* ====================================================================
   Confirmed first contact -> sales pipeline.

   One place decides what a confirmed outbound contact does to the
   contact's opportunity, whatever confirmed it:
     whatsapp_manual   the salesperson pressed "Marcar como contactado"
                       (the only caller today)
     whatsapp_api      reserved: a verified send from the WhatsApp
                       Business Cloud API
     email             reserved: a verified send from connected email
   Opening a chat or a draft is not a contact and never comes here.

   Rules
     - no open opportunity        -> create one in "contacto_iniciado"
     - open one in "nuevo_lead"   -> move it to "contacto_iniciado"
     - open one in a later stage  -> keep its stage
   In every case: never a second open opportunity (crm:openopp NX), the
   deal's value, notes, follow-up date, next action and owner are left as
   they are, and lastContactAt only moves forward.

   Idempotency: a caller passes a stable eventKey (for Astra, the
   prospect id). The first successful run stores the result under
   crm:contactevent:<eventKey>; any later run with that key returns the
   stored result and changes nothing.
   ==================================================================== */

const store = require("./store");
const crm = require("./crm");
const pipeline = require("./crm-pipeline");

const CHANNELS = {
  whatsapp_manual: "WhatsApp (confirmación manual)",
  whatsapp_api: "WhatsApp (verificado por la API)",
  email: "Correo (verificado)",
};

function cmd(parts) {
  return store.cmd(parts);
}

async function getEvent(eventKey) {
  const raw = await cmd(["get", "crm:contactevent:" + eventKey]);
  return raw ? JSON.parse(raw) : null;
}

// Updates an open deal for a new contact. Retries a few times on a
// concurrent edit (version conflict) instead of overwriting it.
async function touchOpenOpp(oppId, today, by) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const opp = await pipeline.getOpp(oppId);
    if (!opp) return { error: "opp_missing" };
    const fields = {};
    if (opp.stage === "nuevo_lead") fields.stage = "contacto_iniciado";
    if (!opp.lastContactAt || opp.lastContactAt < today) fields.lastContactAt = today;
    if (!Object.keys(fields).length) return { opp, action: "preserved" };
    const r = await pipeline.updateOpp(opp.id, fields, opp.version, by, []);
    if (r.error === "version_conflict") continue;
    if (r.error) return { error: r.error };
    return { opp: r.opp, action: fields.stage ? "advanced" : "preserved" };
  }
  return { error: "opp_busy" };
}

// input: { eventKey, contactId, title, owner, channel, by, prospectId, date? }
// date: calendar day of the contact when it was not today.
// Returns { oppId, action: created|advanced|preserved, repeated? } or { error }.
async function recordConfirmedContact(input) {
  const channel = CHANNELS[input.channel] ? input.channel : null;
  if (!channel) return { error: "invalid_channel" };
  if (!input.eventKey) return { error: "missing_event_key" };
  const done = await getEvent(input.eventKey);
  if (done && (await pipeline.getOpp(done.oppId))) return Object.assign({}, done, { repeated: true });

  const contact = await crm.getContact(input.contactId);
  if (!contact) return { error: "crm_contact_missing" };
  const by = input.by;
  const today = input.date || pipeline.todayIso();

  let result = null;
  for (let attempt = 0; attempt < 3 && !result; attempt++) {
    const openId = await cmd(["get", "crm:openopp:" + contact.id]);
    if (openId) {
      const r = await touchOpenOpp(openId, today, by);
      if (r.error === "opp_missing") {
        // A dangling pointer to a deleted deal: clear it only if unchanged.
        if ((await cmd(["get", "crm:openopp:" + contact.id])) === openId) await cmd(["del", "crm:openopp:" + contact.id]);
        continue;
      }
      if (r.error) return r;
      result = { oppId: r.opp.id, action: r.action, stage: r.opp.stage };
      continue;
    }
    const created = await pipeline.createOpp(
      contact.id,
      {
        stage: "contacto_iniciado",
        title: input.title,
        owner: input.owner || null,
        source: "astra",
        lastContactAt: today,
        contactChannel: channel,
        astraProspectId: input.prospectId || null,
      },
      by
    );
    if (created.error === "open_opportunity_exists") continue; // lost a race: use the winner's
    if (created.error) return created;
    result = { oppId: created.opp.id, action: "created", stage: created.opp.stage };
  }
  if (!result) return { error: "opp_busy" };

  result.channel = channel;
  result.at = new Date().toISOString();
  await crm.logActivity(contact.id, "pipeline_contact", by, {
    oppId: result.oppId,
    prospectId: input.prospectId || null,
    channel,
    channelLabel: CHANNELS[channel],
    action: result.action,
  });
  await cmd(["set", "crm:contactevent:" + input.eventKey, JSON.stringify(result)]);
  return result;
}

module.exports = { CHANNELS, recordConfirmedContact, getEvent };
