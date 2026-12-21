"use strict";

/* ====================================================================
   WhatsApp (link-based) and Dropbox folder links — Integraciones V1.0,
   phases 3 and 5. No API, no provider, nothing is sent automatically:
   the panel opens wa.me / the Dropbox folder in a new tab, and a person
   decides what to send or share.

   Links are kept apart from the portal project JSON on purpose, so the
   Client Portal can never serve them:
     int:links:contact:<contactId>   {whatsappGroupUrl, dropboxUrl, ...}
     int:links:project:<clientId>    {whatsappGroupUrl, dropboxUrl, ...}

   Message templates (owner and manager manage; everyone on staff uses):
     wa:templates                    {version, list:[{id, name, category,
                                      body, archived, updatedAt, updatedBy}]}
   Placeholders filled in the browser: {nombre} {empresa} {mi_nombre}
   ==================================================================== */

const crypto = require("crypto");
const store = require("./store");
const integrations = require("./integrations");

const CATEGORIES = ["prospeccion", "seguimiento", "onboarding", "cobro", "otro"];
const MAX_TEMPLATES = 60;

const DEFAULT_TEMPLATES = [
  ["prospeccion", "Primer contacto", "Hola {nombre}, soy {mi_nombre} de Mvrtin Grow®. Vi la solicitud de {empresa} y me gustaría conocer mejor tu negocio. ¿Te viene bien una llamada corta esta semana?"],
  ["seguimiento", "Seguimiento de propuesta", "Hola {nombre}, ¿pudiste revisar la propuesta para {empresa}? Quedo atento a cualquier pregunta."],
  ["onboarding", "Bienvenida", "¡Bienvenido a Mvrtin Grow®, {nombre}! Ya estamos preparando todo para {empresa}. Te escribo por aquí con los próximos pasos."],
  ["cobro", "Recordatorio de pago", "Hola {nombre}, te recuerdo que queda pendiente el pago acordado para {empresa}. Cualquier duda, aquí estoy."],
];

function clean(v, max) {
  return typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b-\u001f]/g, " ").trim().slice(0, max) : "";
}

/* ---------- phone numbers ---------- */

// wa.me needs the full international number, digits only. Dominican
// numbers (809, 829, 849) and other 10-digit numbers are North American
// (+1). Returns null when the number can't be used.
function waNumber(phone) {
  if (typeof phone !== "string") return null;
  const raw = phone.trim();
  let d = raw.replace(/\D/g, "");
  if (!d) return null;
  if (raw.startsWith("00")) d = d.slice(2);
  else if (!raw.startsWith("+") && d.length === 10) d = "1" + d;
  return d.length >= 8 && d.length <= 15 ? d : null;
}

/* ---------- links ---------- */

function validUrl(v, kind) {
  const u = clean(v, 500);
  if (!u) return "";
  let parsed;
  try {
    parsed = new URL(u);
  } catch (e) {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase();
  if (kind === "whatsappGroupUrl" && host !== "chat.whatsapp.com") return null;
  if (kind === "dropboxUrl" && !(host === "dropbox.com" || host.endsWith(".dropbox.com"))) return null;
  return parsed.toString();
}

function linkKey(type, id) {
  if (type !== "contact" && type !== "project") return null;
  if (typeof id !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(id)) return null;
  return "int:links:" + type + ":" + id;
}

async function getLinks(type, id) {
  const k = linkKey(type, id);
  if (!k) return null;
  const raw = await store.cmd(["get", k]);
  return Object.assign({ whatsappGroupUrl: "", dropboxUrl: "", updatedAt: null, updatedBy: null }, raw ? JSON.parse(raw) : {});
}

async function setLinks(type, id, input, by) {
  const k = linkKey(type, id);
  if (!k) return { error: "not_found" };
  const before = await getLinks(type, id);
  const next = Object.assign({}, before);
  const changed = [];
  for (const f of ["whatsappGroupUrl", "dropboxUrl"]) {
    if (!Object.prototype.hasOwnProperty.call(input || {}, f)) continue;
    const v = validUrl(input[f], f);
    if (v === null) return { error: f === "dropboxUrl" ? "invalid_dropbox_url" : "invalid_whatsapp_group_url" };
    if (v !== before[f]) {
      next[f] = v;
      changed.push(f);
    }
  }
  if (!changed.length) return { links: before };
  next.updatedAt = new Date().toISOString();
  next.updatedBy = by;
  await store.cmd(["set", k, JSON.stringify(next)]);
  for (const f of changed) {
    await integrations.audit(by, f === "dropboxUrl" ? "dropbox" : "whatsapp", next[f] ? "link_set" : "link_removed", { type, id, field: f });
  }
  return { links: next, changed };
}

/* ---------- templates ---------- */

async function getTemplates() {
  const raw = await store.cmd(["get", "wa:templates"]);
  if (raw) return JSON.parse(raw);
  return {
    version: 0,
    list: DEFAULT_TEMPLATES.map(([category, name, body], i) => ({ id: "wt-default-" + (i + 1), name, category, body, archived: false, updatedAt: null, updatedBy: null })),
  };
}

function validateTemplate(input) {
  const name = clean(input && input.name, 80);
  if (!name) return { error: "name_required" };
  const body = typeof (input && input.body) === "string" ? input.body.replace(/\r\n/g, "\n").trim().slice(0, 1500) : "";
  if (!body) return { error: "body_required" };
  const category = CATEGORIES.indexOf(input.category) !== -1 ? input.category : "otro";
  return { value: { name, body, category } };
}

// action: create {name, category, body} | update {id, ...} | archive {id, archived}
async function saveTemplate(action, input, version, by) {
  const t = await getTemplates();
  if (Number(version) !== t.version) return { error: "version_conflict", templates: t };
  const now = new Date().toISOString();
  let entry;
  if (action === "create") {
    if (t.list.filter((x) => !x.archived).length >= MAX_TEMPLATES) return { error: "too_many_templates" };
    const v = validateTemplate(input);
    if (v.error) return v;
    entry = Object.assign({ id: "wt-" + crypto.randomBytes(5).toString("hex"), archived: false }, v.value, { updatedAt: now, updatedBy: by });
    t.list.push(entry);
  } else {
    entry = t.list.find((x) => x.id === (input && input.id));
    if (!entry) return { error: "not_found" };
    if (action === "update") {
      const v = validateTemplate(input);
      if (v.error) return v;
      Object.assign(entry, v.value);
    } else if (action === "archive") {
      entry.archived = input.archived !== false;
    } else {
      return { error: "invalid_action" };
    }
    entry.updatedAt = now;
    entry.updatedBy = by;
  }
  t.version += 1;
  await store.cmd(["set", "wa:templates", JSON.stringify(t)]);
  await integrations.audit(by, "whatsapp", "template_" + (action === "archive" ? (entry.archived ? "archived" : "restored") : action + "d"), { id: entry.id, name: entry.name });
  return { templates: t };
}

module.exports = { CATEGORIES, waNumber, validUrl, getLinks, setLinks, getTemplates, saveTemplate };
