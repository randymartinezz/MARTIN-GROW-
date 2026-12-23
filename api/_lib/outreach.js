"use strict";

/* ====================================================================
   Astra prospecting — researched businesses imported in batches, approved
   by a person, assigned to a salesperson and contacted by hand through
   WhatsApp Click-to-Chat. Separate from the sales pipeline: a prospect
   never creates an opportunity or a meeting on its own.

   Keys (own namespace, so the Apollo module in PR 34 can live beside it)
     ob:prospect:<id>        prospect JSON (see buildProspect)
     ob:prospects            zset, score = created ms
     ob:key:n:<name>         -> prospect id   normalized business name
     ob:key:d:<domain>       -> prospect id   website domain
     ob:key:p:<digits>       -> prospect id   WhatsApp/phone, international digits
     ob:history:<id>         list, newest first: audit entries for one prospect
     ob:audit                list, newest first, capped: every manual action
     ob:batch:<id>           import batch JSON
     ob:batches              zset of batch ids, score = created ms
     ob:batchitems:<id>      zset of prospect ids in one batch, score = created ms
     ob:batchitems:_legacy   prospects with no batch record (older imports)
     ob:batchindex:v1        set once the per-batch index was built from
                             ob:prospects (adds index keys only)

   Stages (outreach status, NOT the sales pipeline)
     pending_approval -> approved -> assigned -> contact_pending ->
     contacted -> replied -> interested | follow_up | not_interested
   plus "rejected" for prospects a manager turned down at review.

   Contacting needs all of: a valid WhatsApp number, a recorded
   authorization basis, no "do not contact" flag, a stage from "assigned"
   on (and not "not_interested"), and the user being the assigned
   salesperson or an owner/manager. Opening WhatsApp is recorded as
   "chat opened", never as a sent message.
   ==================================================================== */

const crypto = require("crypto");
const store = require("./store");
const crm = require("./crm");
const comms = require("./int-comms");
const contactPipeline = require("./contact-pipeline");

const STAGES = [
  "pending_approval",
  "approved",
  "assigned",
  "contact_pending",
  "contacted",
  "replied",
  "interested",
  "follow_up",
  "not_interested",
];
const ALL_STAGES = STAGES.concat(["rejected"]);
const STAGE_LABELS = {
  pending_approval: "Pendiente de aprobación",
  approved: "Aprobado",
  assigned: "Asignado",
  contact_pending: "Contacto pendiente",
  contacted: "Contactado",
  replied: "Respondió",
  interested: "Interesado",
  follow_up: "Requiere seguimiento",
  not_interested: "No interesado",
  rejected: "Rechazado",
};
// Stages a salesperson may set by hand once the first contact happened.
const MANUAL_STAGES = ["contacted", "replied", "interested", "follow_up", "not_interested"];
const CONTACTABLE_STAGES = ["assigned", "contact_pending", "contacted", "replied", "interested", "follow_up"];

const AUTH_BASES = {
  public_business_contact: "Número publicado por el negocio para contacto comercial",
  opt_in: "El prospecto pidió o aceptó ser contactado",
  existing_relationship: "Relación comercial previa",
};

const MAX_ROWS = 500;
const MAX_SOURCES = 20;
const HISTORY_CAP = 300;
const AUDIT_CAP = 1000;
const ID_PATTERN = /^[a-z0-9-]{1,64}$/i;

function cmd(parts) {
  return store.cmd(parts);
}

// Loaded lazily: agent-tasks.js reads prospects from this module.
function agentTasks() {
  return require("./agent-tasks");
}

function genId(prefix) {
  return prefix + "-" + Date.now().toString(36) + "-" + crypto.randomBytes(4).toString("hex");
}

function clean(v, max) {
  if (v === null || v === undefined) return "";
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v : "";
  return s.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function cleanMultiline(v, max) {
  if (typeof v !== "string") return "";
  return v.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").trim().slice(0, max);
}

/* ------------------------------ Parsing ------------------------------ */

// RFC 4180 CSV: quoted fields, doubled quotes, newlines inside quotes.
// Accepts comma or semicolon (spreadsheets in Spanish locales export ";").
function parseCsv(text) {
  const src = String(text || "").replace(/^\uFEFF/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] || "";
  const delim = (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ";" : ",";
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === delim) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  const nonEmpty = rows.filter((r) => r.some((c) => c.trim() !== ""));
  if (!nonEmpty.length) return [];
  const header = nonEmpty[0].map((h) => h.trim());
  return nonEmpty.slice(1).map((r) => {
    const o = {};
    header.forEach((h, idx) => {
      if (h) o[h] = r[idx] !== undefined ? r[idx] : "";
    });
    return o;
  });
}

function parseInput(text, format) {
  const s = String(text || "").trim();
  if (!s) return { error: "empty_file" };
  const fmt = format === "csv" || format === "json" ? format : s[0] === "[" || s[0] === "{" ? "json" : "csv";
  if (fmt === "json") {
    let data;
    try {
      data = JSON.parse(s);
    } catch (err) {
      return { error: "invalid_json" };
    }
    const list = Array.isArray(data) ? data : data && Array.isArray(data.prospects) ? data.prospects : null;
    if (!list) return { error: "json_needs_array" };
    return { format: "json", rows: list.map((x) => (x && typeof x === "object" && !Array.isArray(x) ? x : {})) };
  }
  return { format: "csv", rows: parseCsv(s) };
}

// Column / key aliases, compared after lowercasing and stripping accents
// and separators, so "Nombre del negocio", "business_name" and
// "businessName" all land on the same field.
const ALIASES = {
  name: ["businessname", "verifiedbusinessname", "name", "nombre", "negocio", "nombredelnegocio", "empresa", "company"],
  category: ["category", "businesscategory", "categoria", "sector", "industria", "industry"],
  location: ["location", "businesslocation", "ubicacion", "direccion", "address", "zona", "ciudad"],
  website: ["website", "officialwebsite", "web", "sitioweb", "sitio", "url"],
  phone: ["phone", "publicbusinessphone", "businessphone", "telefono", "tel", "telefonopublico"],
  email: ["email", "publicbusinessemail", "businessemail", "correo", "correoelectronico"],
  instagram: ["instagram", "officialinstagram", "ig"],
  whatsapp: ["whatsapp", "officialwhatsapp", "whatsapplink", "officialwhatsapplink", "enlacewhatsapp"],
  sources: ["sources", "sourceurls", "contactsourceurls", "fuentes", "fuente", "source"],
  opportunities: ["opportunities", "digitalimprovementopportunities", "oportunidades", "mejoras", "oportunidadesdigitales"],
  findings: ["findings", "researchfindings", "hallazgos", "notas", "notes", "resumen", "summary"],
  score: ["score", "qualificationscore", "puntuacion", "puntaje", "calificacion"],
  draft: ["draft", "message", "firstcontactmessage", "personalizedfirstcontactmessage", "mensaje", "borrador", "primermensaje"],
};
const KEY_TO_FIELD = {};
Object.keys(ALIASES).forEach((f) => ALIASES[f].forEach((a) => (KEY_TO_FIELD[a] = f)));

function normKey(k) {
  return String(k).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
}

// Research fields that may come split over several columns ("findings" and
// "notes"): every filled one is kept. Other fields use the first filled one.
const MULTI_FIELDS = ["sources", "opportunities", "findings"];

function isBlank(v) {
  return v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && !v.length);
}

function mapRow(raw) {
  const out = {};
  Object.keys(raw || {}).forEach((k) => {
    const f = KEY_TO_FIELD[normKey(k)];
    if (!f || isBlank(raw[k])) return;
    if (MULTI_FIELDS.indexOf(f) !== -1) (out[f] = out[f] || []).push(raw[k]);
    else if (out[f] === undefined) out[f] = raw[k];
  });
  return out;
}

// Column names in the file that match no known field.
function ignoredColumns(rows) {
  const names = new Set();
  rows.forEach((r) => Object.keys(r).forEach((k) => {
    if (!KEY_TO_FIELD[normKey(k)] && !isBlank(r[k])) names.add(clean(k, 60));
  }));
  return Array.from(names).slice(0, 30);
}

function listOf(v) {
  if (Array.isArray(v)) return v.map((x) => (typeof x === "string" ? x : x && typeof x === "object" ? x.url || x.text || "" : String(x))).filter(Boolean);
  if (typeof v !== "string") return [];
  return v.split(/\s*(?:\||\n|;|•)\s*/).map((x) => x.trim()).filter(Boolean);
}

/* --------------------------- Normalization --------------------------- */

// International digits for WhatsApp (E.164 without "+"). Ten-digit numbers
// without a country code are North American (+1, includes the Dominican
// Republic's 809/829/849). A "1" prefix must be followed by 10 digits.
function intlPhone(v) {
  const n = comms.waNumber(typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
  if (!n) return null;
  // "+809 555 0101": no country code starts with 809, 829 or 849.
  if (/^8[024]9\d{7}$/.test(n)) return "1" + n;
  if (n[0] === "1" && n.length !== 11) return null;
  if (n.length < 10 || n.length > 15) return null;
  return n;
}

function httpUrl(v) {
  const s = clean(v, 500);
  if (!s) return "";
  let u;
  try {
    u = new URL(/^https?:\/\//i.test(s) ? s : "https://" + s);
  } catch (err) {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (!u.hostname.includes(".")) return null;
  return u.toString();
}

// A wa.me or api.whatsapp.com link; returns its number or null.
function whatsappLinkNumber(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "");
    if (host === "wa.me") return intlPhone("+" + u.pathname.replace(/\//g, ""));
    if (host === "api.whatsapp.com" || host === "whatsapp.com") {
      const p = u.searchParams.get("phone");
      return p ? intlPhone("+" + p) : null;
    }
  } catch (err) {
    return null;
  }
  return null;
}

function instagramUrl(v) {
  const s = clean(v, 200);
  if (!s) return "";
  const m = s.match(/^@?([A-Za-z0-9._]{1,30})$/) || s.match(/instagram\.com\/([A-Za-z0-9._]{1,30})/i);
  return m ? "https://www.instagram.com/" + m[1] + "/" : null;
}

function nameKey(name) {
  const k = crm.companyKey(name, "");
  return k ? k.slice(2) : "";
}

/* ---------------------------- Validation ----------------------------- */

// Returns { fields, errors[], warnings[] }. Errors keep the row out of the
// import; warnings are shown but the row is imported.
function validateRow(raw) {
  const r = mapRow(raw);
  const errors = [];
  const warnings = [];
  const f = {};

  f.name = clean(r.name, 160);
  if (f.name.length < 2) errors.push("Falta el nombre verificado del negocio.");
  f.category = clean(r.category, 80);
  f.location = clean(r.location, 160);
  if (!f.category) warnings.push("Sin categoría.");
  if (!f.location) warnings.push("Sin ubicación.");

  const web = httpUrl(r.website);
  if (web === null) errors.push("El sitio web no es una URL válida.");
  f.website = web || "";
  f.domain = f.website ? crm.websiteDomain(f.website) : "";

  const rawPhone = clean(r.phone, 40);
  f.phone = rawPhone ? intlPhone(rawPhone) : null;
  if (rawPhone && !f.phone) errors.push("El teléfono no se puede convertir a formato internacional: " + rawPhone);

  const rawEmail = clean(r.email, 160);
  f.email = rawEmail ? crm.normalizeEmail(rawEmail) : "";
  if (rawEmail && !f.email) errors.push("El email no es válido: " + rawEmail);

  const ig = instagramUrl(r.instagram);
  if (ig === null) errors.push("El Instagram no es un usuario o enlace válido.");
  f.instagram = ig || "";

  f.whatsappUrl = "";
  f.whatsappFromLink = null;
  const rawWa = clean(r.whatsapp, 300);
  if (rawWa) {
    const waUrl = httpUrl(rawWa);
    const fromLink = waUrl ? whatsappLinkNumber(waUrl) : null;
    if (!fromLink) errors.push("El enlace de WhatsApp no es un wa.me o api.whatsapp.com válido.");
    else {
      f.whatsappUrl = waUrl;
      f.whatsappFromLink = fromLink;
    }
  }
  f.waNumber = f.whatsappFromLink || f.phone || null;
  f.waNumberSource = f.whatsappFromLink ? "whatsapp_link" : f.phone ? "phone" : null;
  if (!f.waNumber) warnings.push("Sin número de WhatsApp: no se podrá usar Click-to-Chat.");
  else if (f.waNumberSource === "phone") warnings.push("El número viene del teléfono público; no hay enlace de WhatsApp verificado.");

  const sources = [];
  let badSources = 0;
  (r.sources || []).flatMap(listOf).forEach((s) => {
    const u = httpUrl(s);
    if (u) {
      if (sources.indexOf(u) === -1 && sources.length < MAX_SOURCES) sources.push(u);
    } else badSources++;
  });
  if (!sources.length) errors.push("Falta al menos una URL de fuente de la investigación.");
  if (badSources) warnings.push(badSources + " fuente(s) ignorada(s) por no ser URL válidas.");
  f.sources = sources;

  f.opportunities = (r.opportunities || []).flatMap(listOf).map((x) => clean(x, 300)).filter(Boolean).slice(0, 15);
  f.findings = cleanMultiline((r.findings || []).map((x) => (typeof x === "string" ? x : listOf(x).join("\n"))).join("\n"), 4000);

  f.score = null;
  if (r.score !== undefined && r.score !== null && String(r.score).trim() !== "") {
    const n = Number(String(r.score).replace(",", ".").replace("%", ""));
    if (!isFinite(n) || n < 0 || n > 100) errors.push("La puntuación debe ser un número de 0 a 100.");
    else f.score = Math.round(n);
  } else warnings.push("Sin puntuación de calificación.");

  f.importedMessage = cleanMultiline(typeof r.draft === "string" ? r.draft : "", 1000);

  if (!f.waNumber && !f.email && !f.website && !f.instagram) errors.push("No hay ningún dato de contacto.");
  return { fields: f, errors, warnings };
}

/* ---------------------------- Duplicates ----------------------------- */

function matchKeys(f) {
  const keys = [];
  const n = nameKey(f.name);
  if (n) keys.push({ kind: "name", key: "ob:key:n:" + n, crm: "crm:company:key:n:" + n });
  if (f.domain) keys.push({ kind: "domain", key: "ob:key:d:" + f.domain, crm: "crm:company:key:d:" + f.domain });
  const phones = [f.waNumber, f.phone].filter((x, i, a) => x && a.indexOf(x) === i);
  phones.forEach((p) => keys.push({ kind: "phone", key: "ob:key:p:" + p, crm: "crm:phone:" + p.slice(-10) }));
  return keys;
}

const KIND_LABEL = { name: "nombre", domain: "dominio web", phone: "teléfono", email: "email" };

// Existing prospect or CRM record matching any key. Returns [{in, kind, id}].
// crmNames (crm.companyIdsByName) covers companies the CRM keys by website:
// their name has no key of its own.
async function findDuplicates(f, crmNames) {
  const keys = matchKeys(f);
  const [found, contactId] = await Promise.all([
    Promise.all(keys.map((k) => Promise.all([cmd(["get", k.key]), cmd(["get", k.crm])]))),
    crm.contactIdForEmail(f.email),
  ]);
  const out = [];
  keys.forEach((k, i) => {
    const pid = found[i][0];
    const cid = found[i][1] || (k.kind === "name" ? crmNames[nameKey(f.name)] : null);
    if (pid) out.push({ in: "prospect", kind: k.kind, id: pid });
    if (cid) out.push({ in: "crm", kind: k.kind, id: cid });
  });
  if (contactId) out.push({ in: "crm", kind: "email", id: contactId });
  return out;
}

/* ------------------------ First-contact message ----------------------- */

// Messaging policy: the first message introduces the agency and invites a
// conversation. It never mentions what the research found. Imported
// messages are written from that research, so they are kept as an internal
// note (importedMessage) and never offered as the text to send. No sender
// name: the salesperson is not known until the prospect is assigned.
function introMessage(name) {
  return (
    "Hola, equipo de " + name + ". Les escribimos de Mvrtin Grow®. " +
    "Acompañamos a negocios en su transformación digital con servicios de tecnología: experiencias web, automatización y sistemas de inteligencia artificial.\n\n" +
    "Nos gustaría presentarnos y conocer más sobre " + name + ". ¿Les parece bien si conversamos por aquí?"
  );
}

// Prospects stored before the policy have no draftSource and their draft is
// the imported message, unless a person changed it: saved it, or opened
// WhatsApp with other text. Resolved in memory; it is stored only when
// someone next acts on the prospect.
async function resolveDraft(p) {
  if (p.draftSource) return p;
  const original = p.draft;
  const edit = (await listHistory(p.id, HISTORY_CAP)).find((h) => {
    const d = h.data || {};
    return (h.action === "draft_edited" && d.changed) || (h.action === "chat_opened" && d.text && d.text !== original);
  });
  if (edit) {
    p.draftSource = "manual";
    if (edit.action === "chat_opened") p.draft = edit.data.text;
  } else {
    p.draftSource = "standard";
    p.importedMessage = original;
    p.draft = introMessage(p.business.name);
  }
  return p;
}

/* ------------------------------ Records ------------------------------ */

async function getJson(key) {
  const raw = await cmd(["get", key]);
  return raw ? JSON.parse(raw) : null;
}

async function getProspect(id) {
  if (!ID_PATTERN.test(id || "")) return null;
  return getJson("ob:prospect:" + id);
}

async function saveProspect(p) {
  await cmd(["set", "ob:prospect:" + p.id, JSON.stringify(p)]);
}

async function audit(p, action, by, data) {
  const entry = { id: genId("au"), prospectId: p.id, business: p.business.name, action, by: by || "system", at: new Date().toISOString(), data: data || {} };
  const json = JSON.stringify(entry);
  await cmd(["lpush", "ob:history:" + p.id, json]);
  await cmd(["ltrim", "ob:history:" + p.id, "0", String(HISTORY_CAP - 1)]);
  await cmd(["lpush", "ob:audit", json]);
  await cmd(["ltrim", "ob:audit", "0", String(AUDIT_CAP - 1)]);
  return entry;
}

async function listHistory(id, limit) {
  const raw = (await cmd(["lrange", "ob:history:" + id, "0", String((limit || 100) - 1)])) || [];
  return raw.map((r) => JSON.parse(r));
}

async function listAudit(limit) {
  const raw = (await cmd(["lrange", "ob:audit", "0", String((limit || 100) - 1)])) || [];
  return raw.map((r) => JSON.parse(r));
}

function buildProspect(f, batchId, by) {
  const now = new Date().toISOString();
  return {
    id: genId("px"),
    batchId,
    source: "astra",
    business: {
      name: f.name,
      category: f.category,
      location: f.location,
      website: f.website,
      domain: f.domain,
      phone: f.phone || "",
      email: f.email,
      instagram: f.instagram,
      whatsappUrl: f.whatsappUrl,
    },
    waNumber: f.waNumber,
    waNumberSource: f.waNumberSource,
    sources: f.sources,
    opportunities: f.opportunities,
    findings: f.findings,
    score: f.score,
    draft: introMessage(f.name),
    draftSource: "standard", // or "manual" once a person edits it
    importedMessage: f.importedMessage,
    stage: "pending_approval",
    owner: null,
    authorization: null,
    doNotContact: null,
    contactId: null,
    review: null,
    chatOpenedAt: null,
    contactedAt: null,
    contactedBy: null,
    contactedVia: null,
    lastInboundAt: null,
    classification: null,
    interestFlag: false,
    createdAt: now,
    createdBy: by,
    updatedAt: now,
    updatedBy: by,
    version: 1,
  };
}

/* ------------------------------ Import ------------------------------- */

// dryRun: validate and report, write nothing. Otherwise saves every valid,
// non-duplicate row as "pending_approval" in one batch.
// method: how the rows arrived. Manual uploads are "manual_csv" or
// "manual_json"; a future direct Astra Agent sync would pass "agent_sync"
// and reuse this same batch record and index. Nothing sets it today.
const BATCH_METHODS = {
  manual_csv: "CSV manual",
  manual_json: "JSON manual",
  agent_sync: "Sincronización Astra Agent",
};

async function importBatch({ text, format, filename, batchName, method }, by, dryRun) {
  const parsed = parseInput(text, format);
  if (parsed.error) return { error: parsed.error };
  if (!parsed.rows.length) return { error: "no_rows" };
  if (parsed.rows.length > MAX_ROWS) return { error: "too_many_rows", max: MAX_ROWS };

  const batchId = genId("bt");
  const report = [];
  const seen = {};
  let imported = 0;
  let duplicates = 0;
  let invalid = 0;
  const crmNames = await crm.companyIdsByName();

  // Saved before its first prospect: an import cut off midway still has a
  // batch, so it can be seen, continued or undone. Final counts at the end.
  const batch = {
    id: batchId,
    name: clean(batchName, 120) || "Astra " + new Date().toISOString().slice(0, 10),
    source: "astra",
    format: parsed.format,
    method: BATCH_METHODS[method] ? method : "manual_" + parsed.format,
    filename: clean(filename, 160),
    counts: { total: parsed.rows.length, imported: 0, duplicates: 0, invalid: 0 },
    createdAt: new Date().toISOString(),
    createdBy: by,
  };
  let batchSaved = false;

  for (let i = 0; i < parsed.rows.length; i++) {
    const { fields, errors, warnings } = validateRow(parsed.rows[i]);
    const line = { row: i + 1, name: fields.name || "(sin nombre)", waNumber: fields.waNumber, score: fields.score, errors, warnings, status: "" };
    if (errors.length) {
      line.status = "invalid";
      invalid++;
      report.push(line);
      continue;
    }
    // Duplicates inside the same file.
    const inFile = matchKeys(fields).find((k) => seen[k.key] !== undefined);
    if (inFile) {
      line.status = "duplicate";
      line.duplicateOf = { in: "file", kind: inFile.kind, row: seen[inFile.key] };
      line.errors = ["Repetido en este archivo (fila " + seen[inFile.key] + ", por " + KIND_LABEL[inFile.kind] + ")."];
      duplicates++;
      report.push(line);
      continue;
    }
    matchKeys(fields).forEach((k) => (seen[k.key] = i + 1));
    const dups = await findDuplicates(fields, crmNames);
    if (dups.length) {
      line.status = "duplicate";
      line.duplicateOf = dups[0];
      line.errors = dups.map((d) => (d.in === "crm" ? "Ya existe en el CRM" : "Ya existe en Astra") + " (por " + KIND_LABEL[d.kind] + ").");
      duplicates++;
      report.push(line);
      continue;
    }
    line.status = dryRun ? "ready" : "imported";
    if (!dryRun) {
      const p = buildProspect(fields, batchId, by);
      // Claim the keys first; a concurrent import of the same business loses.
      const keys = matchKeys(fields);
      let lost = null;
      for (const k of keys) {
        const won = await cmd(["set", k.key, p.id, "NX"]);
        if (won !== "OK") {
          lost = k;
          break;
        }
      }
      if (lost) {
        for (const k of keys) if ((await cmd(["get", k.key])) === p.id) await cmd(["del", k.key]);
        line.status = "duplicate";
        line.errors = ["Ya existe en Astra (por " + KIND_LABEL[lost.kind] + ")."];
        duplicates++;
        report.push(line);
        continue;
      }
      if (!batchSaved) {
        await cmd(["set", "ob:batch:" + batchId, JSON.stringify(batch)]);
        await cmd(["zadd", "ob:batches", String(Date.parse(batch.createdAt)), batchId]);
        batchSaved = true;
      }
      await saveProspect(p);
      await cmd(["zadd", "ob:prospects", String(Date.parse(p.createdAt)), p.id]);
      await cmd(["zadd", "ob:batchitems:" + batchId, String(Date.parse(p.createdAt)), p.id]);
      await audit(p, "imported", by, { batchId, row: i + 1 });
      line.id = p.id;
    }
    imported++;
    report.push(line);
  }

  const counts = { total: parsed.rows.length, imported, duplicates, invalid };
  if (batchSaved) {
    batch.counts = counts;
    await cmd(["set", "ob:batch:" + batchId, JSON.stringify(batch)]);
  }
  return { dryRun: Boolean(dryRun), format: parsed.format, counts, batch: batchSaved ? batch : null, report, ignoredColumns: ignoredColumns(parsed.rows) };
}

async function listBatches(limit) {
  const ids = (await cmd(["zrevrange", "ob:batches", "0", String((limit || 50) - 1)])) || [];
  const out = await Promise.all(ids.map((id) => getJson("ob:batch:" + id)));
  return out.filter(Boolean);
}

/* ---------------------------- Batch groups ---------------------------- */

const LEGACY_BATCH = "_legacy";
const APPROVED_STAGES = STAGES.filter((s) => s !== "pending_approval");
// "No interesado" can be set without any contact; contactedAt tells.
const CONTACTED_STAGES = ["contacted", "replied", "interested", "follow_up"];

function batchMethod(b) {
  if (b && BATCH_METHODS[b.method]) return b.method;
  return b && b.format === "json" ? "manual_json" : "manual_csv";
}

// One-time: index prospects imported before ob:batchitems existed. Only
// writes index keys; prospects themselves are never touched.
async function ensureBatchIndex() {
  if (await cmd(["get", "ob:batchindex:v1"])) return;
  const ids = (await cmd(["zrange", "ob:prospects", "0", "-1"])) || [];
  const known = {};
  const batchExists = async (id) => {
    if (!id) return false;
    if (known[id] === undefined) known[id] = Boolean(await cmd(["exists", "ob:batch:" + id]));
    return known[id];
  };
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = await Promise.all(ids.slice(i, i + 50).map((id) => getProspect(id)));
    for (const p of chunk) {
      if (!p) continue;
      const group = (await batchExists(p.batchId)) ? p.batchId : LEGACY_BATCH;
      await cmd(["zadd", "ob:batchitems:" + group, String(Date.parse(p.createdAt) || 0), p.id]);
    }
  }
  await cmd(["set", "ob:batchindex:v1", new Date().toISOString()]);
}

// Rebuild one batch's index from ob:prospects. Covers prospects written by
// code that predates the index (for example an older deployment sharing the
// same database after the one-time index ran). Adds index entries only.
async function repairBatchIndex(batchId) {
  const ids = (await cmd(["zrange", "ob:prospects", "0", "-1"])) || [];
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = await Promise.all(ids.slice(i, i + 50).map((id) => getProspect(id)));
    for (const p of chunk) {
      if (p && p.batchId === batchId) await cmd(["zadd", "ob:batchitems:" + batchId, String(Date.parse(p.createdAt) || 0), p.id]);
    }
  }
}

// How many prospects the batch should still hold, from its own record.
function expectedInBatch(b) {
  if (!b || !b.counts) return 0;
  return Math.max(0, (b.counts.imported || 0) - ((b.undo && b.undo.removedTotal) || 0));
}

async function batchProspects(session, batchId, b) {
  if (b && !b.legacy && ((await cmd(["zcard", "ob:batchitems:" + batchId])) || 0) < expectedInBatch(b)) await repairBatchIndex(batchId);
  const ids = (await cmd(["zrange", "ob:batchitems:" + batchId, "0", "-1"])) || [];
  const all = await Promise.all(ids.map((id) => getProspect(id)));
  return all.filter((p) => p && canSee(session, p));
}

// Counts are computed from the prospects' current stage on every request,
// and only over what this user may see.
function batchCounts(list) {
  return {
    visible: list.length,
    pending: list.filter((p) => p.stage === "pending_approval").length,
    approved: list.filter((p) => APPROVED_STAGES.indexOf(p.stage) !== -1).length,
    contacted: list.filter((p) => CONTACTED_STAGES.indexOf(p.stage) !== -1 || p.contactedAt).length,
    rejected: list.filter((p) => p.stage === "rejected").length,
  };
}

function batchSummary(session, b, list) {
  const mgr = isManager(session);
  const out = {
    id: b.id,
    name: b.name,
    createdAt: b.createdAt,
    method: batchMethod(b),
    methodLabel: BATCH_METHODS[batchMethod(b)],
    imported: b.counts ? b.counts.imported : list.length,
    counts: batchCounts(list),
    legacy: Boolean(b.legacy),
  };
  if (mgr && b.counts) {
    out.createdBy = b.createdBy;
    out.filename = b.filename || "";
    out.importReport = { total: b.counts.total, duplicates: b.counts.duplicates, invalid: b.counts.invalid };
    out.undo = b.undo || null;
  }
  return out;
}

const BATCH_PAGE_MAX = 25;

// Newest first. Sales only get batches holding a prospect assigned to
// them. Prospects with no batch record come last as one "legacy" group.
async function listBatchGroups(session, offset, limit) {
  await ensureBatchIndex();
  const start = Math.max(0, parseInt(offset, 10) || 0);
  const size = Math.min(BATCH_PAGE_MAX, Math.max(1, parseInt(limit, 10) || 10));
  const total = (await cmd(["zcard", "ob:batches"])) || 0;
  const out = [];
  let pos = start;
  while (out.length < size && pos < total) {
    const ids = (await cmd(["zrevrange", "ob:batches", String(pos), String(pos + size - 1)])) || [];
    if (!ids.length) break;
    const rows = await Promise.all(
      ids.map(async (id) => {
        const b = await getJson("ob:batch:" + id);
        return b ? { b, list: await batchProspects(session, id, b) } : null;
      })
    );
    for (const row of rows) {
      pos++;
      if (!row) continue;
      if (!isManager(session) && !row.list.length) continue;
      out.push(batchSummary(session, row.b, row.list));
      if (out.length >= size) break;
    }
  }
  const done = pos >= total;
  if (done) {
    const legacy = await batchProspects(session, LEGACY_BATCH);
    if (legacy.length) {
      const oldest = legacy.reduce((m, p) => (p.createdAt < m ? p.createdAt : m), legacy[0].createdAt);
      out.push(batchSummary(session, { id: LEGACY_BATCH, name: "Registros anteriores sin lote", createdAt: oldest, legacy: true }, legacy));
    }
  }
  return { batches: out, nextOffset: done ? null : pos, total };
}

async function getBatchGroup(session, id) {
  id = String(id || "");
  if (id !== LEGACY_BATCH && !ID_PATTERN.test(id)) return { error: "not_found" };
  await ensureBatchIndex();
  const b = id === LEGACY_BATCH ? { id, name: "Registros anteriores sin lote", legacy: true } : await getJson("ob:batch:" + id);
  if (!b) return { error: "not_found" };
  const list = await batchProspects(session, id, b);
  if (!isManager(session) && !list.length) return { error: "not_found" };
  if (b.legacy) b.createdAt = list.reduce((m, p) => (!m || p.createdAt < m ? p.createdAt : m), null);
  list.sort((a, c) => (c.score || 0) - (a.score || 0) || (a.createdAt < c.createdAt ? -1 : 1));
  return { batch: batchSummary(session, b, list), prospects: list.map((p) => view(session, p)) };
}

/* --------------------------- Undo an import --------------------------- */

// Why a prospect from the batch is kept when the import is undone. Only
// prospects nobody has worked on are removed; anything with a decision,
// an owner, a CRM link, a WhatsApp trace or a do-not-contact record stays.
async function undoBlocker(p) {
  if (p.stage === "rejected") return "reviewed";
  if (p.stage !== "pending_approval") return "in_progress";
  if (p.owner || p.contactId) return "in_progress";
  if (p.chatOpenedAt || p.contactedAt || p.lastInboundAt || p.classification) return "whatsapp";
  if (p.doNotContact) return "do_not_contact";
  if (p.waNumber && (await cmd(["exists", "wa:conv:phone:" + p.waNumber]))) return "whatsapp";
  return null;
}

async function undoPlan(batchId) {
  // Deleting is rare and permanent: always check the full prospect list.
  await repairBatchIndex(batchId);
  const ids = (await cmd(["zrange", "ob:batchitems:" + batchId, "0", "-1"])) || [];
  const all = (await Promise.all(ids.map((id) => getProspect(id)))).filter((p) => p && p.batchId === batchId);
  const remove = [];
  const keep = [];
  for (const p of all) {
    const reason = await undoBlocker(p);
    if (reason) keep.push({ id: p.id, name: p.business.name, stage: p.stage, reason });
    else remove.push(p);
  }
  return { remove, keep };
}

// Owner/manager. confirm=false only reports what would happen. Removes the
// batch's untouched prospects and frees their duplicate keys, so the same
// businesses can be imported again. Businesses that already existed before
// this file were reported as duplicates at import and never joined it.
async function undoImport(session, batchId, confirm) {
  if (!isManager(session)) return { error: "forbidden" };
  batchId = String(batchId || "");
  if (!ID_PATTERN.test(batchId)) return { error: "not_found" };
  await ensureBatchIndex();
  const b = await getJson("ob:batch:" + batchId);
  if (!b) return { error: "not_found" };
  const plan = await undoPlan(batchId);
  const summary = { batchId, name: b.name, removable: plan.remove.length, kept: plan.keep.length, keep: plan.keep };
  if (!confirm) return { dryRun: true, plan: summary };
  if (!plan.remove.length) return { error: "nothing_to_undo", plan: summary };

  const by = session.username;
  const removed = [];
  for (const p of plan.remove) {
    // Re-read right before deleting: someone may have acted on it meanwhile.
    const cur = await getProspect(p.id);
    if (!cur || (await undoBlocker(cur))) continue;
    for (const k of matchKeys({ name: cur.business.name, domain: cur.business.domain, waNumber: cur.waNumber, phone: cur.business.phone })) {
      if ((await cmd(["get", k.key])) === cur.id) await cmd(["del", k.key]);
    }
    await cmd(["zrem", "ob:prospects", cur.id]);
    await cmd(["zrem", "ob:batchitems:" + batchId, cur.id]);
    await cmd(["del", "ob:prospect:" + cur.id]);
    // The global audit log keeps the record; the per-prospect history goes.
    await audit(cur, "import_undone", by, { batchId, batchName: b.name });
    await cmd(["del", "ob:history:" + cur.id]);
    removed.push(cur.id);
  }
  const left = (await cmd(["zcard", "ob:batchitems:" + batchId])) || 0;
  if (!left) {
    await cmd(["del", "ob:batch:" + batchId]);
    await cmd(["del", "ob:batchitems:" + batchId]);
    await cmd(["zrem", "ob:batches", batchId]);
  } else {
    b.undo = { at: new Date().toISOString(), by, removed: removed.length, removedTotal: ((b.undo && b.undo.removedTotal) || 0) + removed.length, kept: left };
    await cmd(["set", "ob:batch:" + batchId, JSON.stringify(b)]);
  }
  return { removed: removed.length, kept: left, batchDeleted: !left, plan: summary };
}

/* ------------------------------ Access ------------------------------- */

function isManager(session) {
  return session.role === "owner" || session.role === "manager";
}

// Sales only sees what is assigned to them, and never the review queue.
function canSee(session, p) {
  if (isManager(session)) return true;
  return p.owner === session.username && p.stage !== "pending_approval" && p.stage !== "rejected";
}

function canWork(session, p) {
  return isManager(session) || p.owner === session.username;
}

// Whether this user may start a WhatsApp conversation with this prospect
// now. Returns { ok, reason } — reason is shown on the disabled button.
function contactCheck(session, p) {
  if (!p.waNumber) return { ok: false, reason: "no_phone" };
  if (p.doNotContact) return { ok: false, reason: "do_not_contact" };
  if (!p.authorization) return { ok: false, reason: "no_authorization" };
  if (CONTACTABLE_STAGES.indexOf(p.stage) === -1) return { ok: false, reason: p.stage === "not_interested" ? "not_interested" : "not_assigned" };
  if (!p.owner) return { ok: false, reason: "not_assigned" };
  if (!canWork(session, p)) return { ok: false, reason: "not_owner" };
  return { ok: true, reason: null };
}

function view(session, p) {
  const check = contactCheck(session, p);
  return Object.assign({}, p, { stageLabel: STAGE_LABELS[p.stage] || p.stage, canContact: check.ok, contactBlockedReason: check.reason });
}

async function listProspects(session, limit) {
  const ids = (await cmd(["zrevrange", "ob:prospects", "0", String((limit || 1000) - 1)])) || [];
  const all = await Promise.all(ids.map((id) => getProspect(id)));
  return all.filter((p) => p && canSee(session, p)).map((p) => view(session, p));
}

/* ------------------------------ Actions ------------------------------ */

function versionOk(p, expected) {
  return Number(expected) === Number(p.version);
}

function touch(p, by) {
  p.updatedAt = new Date().toISOString();
  p.updatedBy = by;
  p.version = (p.version || 0) + 1;
}

async function load(session, id, expectedVersion) {
  const p = await getProspect(String(id || ""));
  if (!p || !canSee(session, p)) return { error: "not_found" };
  if (expectedVersion !== undefined && !versionOk(p, expectedVersion)) return { error: "version_conflict", prospect: view(session, await resolveDraft(p)) };
  return { p: await resolveDraft(p) };
}

// Owner/manager: approve (needs an authorization basis) or reject.
async function review(session, id, body) {
  if (!isManager(session)) return { error: "forbidden" };
  const { p, error, prospect } = await load(session, id, body.version);
  if (error) return { error, prospect };
  if (p.stage !== "pending_approval" && p.stage !== "rejected") return { error: "already_reviewed" };
  const by = session.username;
  if (body.decision === "approve") {
    if (!AUTH_BASES[body.basis]) return { error: "authorization_required" };
    p.authorization = { basis: body.basis, note: clean(body.note, 300), by, at: new Date().toISOString() };
    p.review = { decision: "approved", by, at: new Date().toISOString(), reason: "" };
    const from = p.stage;
    p.stage = "approved";
    touch(p, by);
    await saveProspect(p);
    await audit(p, "approved", by, { from, basis: body.basis, note: p.authorization.note });
  } else if (body.decision === "reject") {
    const reason = clean(body.reason, 300);
    p.review = { decision: "rejected", by, at: new Date().toISOString(), reason };
    const from = p.stage;
    p.stage = "rejected";
    touch(p, by);
    await saveProspect(p);
    await audit(p, "rejected", by, { from, reason });
  } else return { error: "invalid_decision" };
  return { prospect: view(session, p) };
}

// Runs fn while holding a short per-prospect lock; a second click or
// person acting at the same moment gets "contact_in_progress" (409).
const LOCK_SECONDS = 30;

async function withLock(kind, id, fn) {
  const key = "ob:" + kind + "lock:" + id;
  const token = genId("lk");
  if ((await cmd(["set", key, token, "NX", "EX", String(LOCK_SECONDS)])) !== "OK") return { error: "contact_in_progress" };
  try {
    return await fn();
  } finally {
    if ((await cmd(["get", key])) === token) await cmd(["del", key]);
  }
}

// The open first-contact task of a prospect. Tasks created before
// firstTaskId was stored are found by the prospect link in their notes.
async function firstContactTask(p) {
  const tasks = require("./crm-tasks");
  if (p.firstTaskId) return tasks.getTask(p.firstTaskId);
  const list = p.contactId ? await tasks.listTasksForContact(p.contactId) : [];
  return list.find((t) => t.status === "open" && t.title.indexOf(FIRST_TASK_TITLE) === 0 && t.notes.indexOf("/admin/#/astra/" + p.id) !== -1) || null;
}

const FIRST_TASK_TITLE = "Primer contacto por WhatsApp: ";

// On reassignment the previous salesperson's open work on this prospect
// follows it: open tasks and the linked open deal. Records owned by
// anyone else keep their owner.
async function handOver(p, previous, owner, by, staff) {
  const tasks = require("./crm-tasks");
  const pipeline = require("./crm-pipeline");
  for (const t of await tasks.listTasksForContact(p.contactId)) {
    if (t.status === "open" && t.owner === previous) await tasks.updateTask(t.id, { owner }, t.version, by, staff);
  }
  const opp = p.pipeline && p.pipeline.oppId ? await pipeline.getOpp(p.pipeline.oppId) : null;
  if (opp && pipeline.isOpen(opp) && opp.owner === previous) await pipeline.updateOpp(opp.id, { owner }, opp.version, by, staff);
}

// Owner/manager: assign (or reassign) to an active staff member. The first
// assignment creates or links the CRM contact and a first-contact task.
async function assign(session, id, body, staff) {
  if (!isManager(session)) return { error: "forbidden" };
  if (!ID_PATTERN.test(String(id || ""))) return { error: "not_found" };
  return withLock("assign", id, () => assignLocked(session, id, body, staff));
}

async function assignLocked(session, id, body, staff) {
  const { p, error, prospect } = await load(session, id, body.version);
  if (error) return { error, prospect };
  if (p.stage === "pending_approval" || p.stage === "rejected") return { error: "not_approved" };
  const owner = clean(body.owner, 64).toLowerCase();
  if (!owner || staff.indexOf(owner) === -1) return { error: "invalid_owner" };
  const by = session.username;
  const previous = p.owner;
  if (previous === owner) return { prospect: view(session, p) };

  const tasks = require("./crm-tasks");
  let contact = p.contactId ? await crm.getContact(p.contactId) : null;
  if (!contact) {
    const created = await crm.createManualContact(
      { name: p.business.name, company: p.business.name, email: p.business.email, phone: p.waNumber ? "+" + p.waNumber : "", industry: p.business.category, website: p.business.website, owner },
      by
    );
    if (created.error === "email_exists") contact = await crm.getContact(created.contactId);
    else if (created.error) return { error: "crm_contact_" + created.error };
    else contact = created.contact;
    if (!contact) return { error: "crm_contact_missing" };
    p.contactId = contact.id;
    await crm.logActivity(contact.id, "outreach_linked", by, { prospectId: p.id, source: "astra", batchId: p.batchId });
    // Linked by email to a contact nobody owned yet.
    if (!contact.owner) await crm.updateContact(contact.id, { owner }, contact.version, by, staff);
  } else if (contact.owner !== owner) {
    await crm.updateContact(contact.id, { owner }, contact.version, by, staff);
  }
  if (previous) await handOver(p, previous, owner, by, staff);

  p.owner = owner;
  const from = p.stage;
  if (p.stage === "approved") p.stage = "assigned";
  touch(p, by);
  await saveProspect(p);
  await audit(p, previous ? "reassigned" : "assigned", by, { from: previous, to: owner, stageFrom: from, stageTo: p.stage });
  await crm.logActivity(contact.id, "outreach_assigned", by, { prospectId: p.id, owner, previous });

  if (!previous) {
    const t = await tasks.createTask(
      {
        title: FIRST_TASK_TITLE + p.business.name,
        notes: "Prospecto de Astra. Revisa el borrador y usa «Contactar por WhatsApp» en /admin/#/astra/" + p.id + ". Marca como contactado solo después de enviarlo.",
        owner,
        dueDate: tasks.localToday(),
        contactId: contact.id,
      },
      by
    );
    if (t.task) {
      p.firstTaskId = t.task.id;
      await saveProspect(p);
    }
  }
  return { prospect: view(session, p) };
}

async function setDraft(session, id, body) {
  const { p, error, prospect } = await load(session, id, body.version);
  if (error) return { error, prospect };
  if (!canWork(session, p)) return { error: "forbidden" };
  const draft = cleanMultiline(body.draft, 1000);
  touch(p, session.username);
  const before = p.draft;
  p.draft = draft;
  if (before !== draft) p.draftSource = "manual";
  await saveProspect(p);
  await audit(p, "draft_edited", session.username, { length: draft.length, changed: before !== draft });
  return { prospect: view(session, p) };
}

function waLink(number, text) {
  return "https://wa.me/" + number + (text ? "?text=" + encodeURIComponent(text) : "");
}

// Builds the Click-to-Chat link with the reviewed text and records that
// the chat was opened. Never records a sent message. Text edited in the box
// becomes the saved draft, unless the prospect changed since it was loaded.
async function openChat(session, id, body) {
  const { p, error } = await load(session, id);
  if (error) return { error };
  const check = contactCheck(session, p);
  if (!check.ok) return { error: "contact_blocked", reason: check.reason };
  const text = cleanMultiline(typeof body.text === "string" ? body.text : p.draft, 1000);
  const by = session.username;
  const from = p.stage;
  if (p.stage === "assigned") p.stage = "contact_pending";
  p.chatOpenedAt = new Date().toISOString();
  const edited = Boolean(text) && text !== p.draft && text !== p.importedMessage && body.version !== undefined && versionOk(p, body.version);
  if (edited) {
    p.draft = text;
    p.draftSource = "manual";
  }
  touch(p, by);
  await saveProspect(p);
  if (edited) await audit(p, "draft_edited", by, { length: text.length, changed: true });
  await audit(p, "chat_opened", by, { stageFrom: from, stageTo: p.stage, text });
  if (p.contactId) await crm.logActivity(p.contactId, "whatsapp_chat_opened", by, { prospectId: p.id, note: "Se abrió WhatsApp con el borrador. No confirma un envío." });
  return { url: waLink(p.waNumber, text), prospect: view(session, p) };
}

// Manual confirmation by the salesperson that the message went out. This
// is the first point where Astra touches the sales pipeline (see
// contact-pipeline.js): import, approval, assignment and opening the chat
// never do.
//
// Order, so a failure can't leave the two halves out of step:
//   1. claim a short lock on the prospect (concurrent clicks get 409)
//   2. pipeline transition (idempotent, keyed by the prospect id)
//   3. only then the Astra stage moves to "contacted"
// If 2 fails, Astra is unchanged and the person can retry. If 3 fails
// after 2, a retry finds the stored pipeline result and just finishes 3.
// A repeat after success returns the same result and changes nothing.
// via "stage": the person chose a stage that implies the contact happened.
// That also links prospects contacted before the pipeline step existed,
// keeping their original contact date.
async function confirmFirstContact(session, id, body, via) {
  const first = await load(session, id);
  if (first.error) return { error: first.error };
  let p = first.p;
  if (!canWork(session, p)) return { error: "forbidden" };
  if (p.contactedAt && p.pipeline && p.pipeline.oppId) {
    return { prospect: view(session, p), pipeline: Object.assign({}, p.pipeline, { repeated: true }) };
  }
  if (!versionOk(p, body.version)) return { error: "version_conflict", prospect: view(session, p) };
  if (via !== "stage" && ["assigned", "contact_pending"].indexOf(p.stage) === -1) return { error: "invalid_stage" };
  if (!p.authorization || p.doNotContact) return { error: "contact_blocked" };
  if (!p.owner) return { error: "not_assigned" };
  if (!p.contactId) return { error: "crm_contact_missing" };

  const by = session.username;
  return withLock("contact", p.id, async () => {
    const pipe = await contactPipeline.recordConfirmedContact({
      eventKey: "astra:" + p.id,
      contactId: p.contactId,
      title: p.business.name,
      owner: p.owner,
      channel: "whatsapp_manual",
      prospectId: p.id,
      date: p.contactedAt ? localDate(p.contactedAt) : null,
      by,
    });
    if (pipe.error) return { error: "pipeline_" + pipe.error };

    // Re-read: the lock keeps other confirmations out, not every edit.
    p = await getProspect(p.id);
    if (!p) return { error: "not_found" };
    const from = p.stage;
    const alreadyContacted = Boolean(p.contactedAt);
    if (["assigned", "contact_pending"].indexOf(p.stage) !== -1) p.stage = "contacted";
    p.contactedAt = p.contactedAt || new Date().toISOString();
    p.contactedBy = p.contactedBy || by;
    p.contactedVia = p.contactedVia || "manual";
    p.pipeline = { oppId: pipe.oppId, action: pipe.action, stage: pipe.stage, at: pipe.at };
    touch(p, by);
    await saveProspect(p);
    const note = clean(body.note, 300);
    if (!alreadyContacted) await audit(p, via === "stage" ? "stage_changed" : "marked_contacted", by, via === "stage" ? { from, to: p.stage, note } : { stageFrom: from, note, verified: false });
    await audit(p, "pipeline_linked", by, { oppId: pipe.oppId, action: pipe.action, stage: pipe.stage, channel: pipe.channel });
    if (!alreadyContacted) await crm.logActivity(p.contactId, "whatsapp_manual", by, { prospectId: p.id, text: "Marcado como contactado a mano" + (note ? ": " + note : "") + ". Registro manual, no verificado por la API." });
    await completeFirstTask(p, by);
    return { prospect: view(session, p), pipeline: p.pipeline };
  });
}

// The contact is already saved here: a task that can't be closed must not
// turn the confirmation into an error.
async function completeFirstTask(p, by) {
  try {
    const t = await firstContactTask(p);
    if (t && t.status === "open") await require("./crm-tasks").updateTask(t.id, { status: "done" }, t.version, by, []);
  } catch (err) {
    console.error("first_task_not_completed", p.id);
  }
}

// Calendar date of an instant in the agency's time zone.
function localDate(iso) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santo_Domingo" }).format(new Date(iso));
}

async function markContacted(session, id, body) {
  return confirmFirstContact(session, id, body || {}, "button");
}

async function setStage(session, id, body) {
  let { p, error, prospect } = await load(session, id, body.version);
  if (error) return { error, prospect };
  if (!canWork(session, p)) return { error: "forbidden" };
  const stage = String(body.stage || "");
  if (MANUAL_STAGES.indexOf(stage) === -1) return { error: "invalid_stage" };
  if (["pending_approval", "approved", "rejected"].indexOf(p.stage) !== -1) return { error: "not_assigned" };
  // "Contactado", "Respondió", "Interesado" and "Requiere seguimiento" all
  // mean the contact happened: same confirmation as the button, pipeline
  // included, before moving to the chosen stage. "No interesado" never
  // creates an opportunity. A prospect already contacted that can't be
  // contacted any more only changes stage.
  const linked = p.contactedAt && p.pipeline && p.pipeline.oppId;
  const blocked = !p.authorization || p.doNotContact;
  if (stage !== "not_interested" && !linked && !(p.contactedAt && blocked)) {
    const r = await confirmFirstContact(session, id, body, "stage");
    if (r.error || r.prospect.stage === stage) return r;
    p = await getProspect(p.id);
  }
  const by = session.username;
  if (stage === p.stage) {
    if (stage === "interested") await agentTasks().onProspect(p, by, clean(body.note, 300));
    return { prospect: view(session, p) };
  }
  const from = p.stage;
  p.stage = stage;
  touch(p, by);
  await saveProspect(p);
  const note = clean(body.note, 300);
  await audit(p, "stage_changed", by, { from, to: stage, note });
  if (p.contactId) await crm.logActivity(p.contactId, "outreach_stage", by, { prospectId: p.id, from: STAGE_LABELS[from], to: STAGE_LABELS[stage], note });
  await agentTasks().onProspect(p, by, note);
  return { prospect: view(session, p) };
}

// Owner/manager: change or revoke the authorization basis, and set or
// clear "do not contact" (anyone working the prospect may set it).
async function setAuthorization(session, id, body) {
  const { p, error, prospect } = await load(session, id, body.version);
  if (error) return { error, prospect };
  const by = session.username;
  if (body.doNotContact !== undefined) {
    if (!canWork(session, p)) return { error: "forbidden" };
    if (body.doNotContact) p.doNotContact = { reason: clean(body.reason, 300), by, at: new Date().toISOString() };
    else {
      if (!isManager(session)) return { error: "forbidden" };
      p.doNotContact = null;
    }
    touch(p, by);
    await saveProspect(p);
    await audit(p, body.doNotContact ? "do_not_contact_set" : "do_not_contact_cleared", by, { reason: clean(body.reason, 300) });
    await agentTasks().onProspect(p, by, "");
    return { prospect: view(session, p) };
  }
  if (!isManager(session)) return { error: "forbidden" };
  if (body.basis === null || body.basis === "") p.authorization = null;
  else if (AUTH_BASES[body.basis]) p.authorization = { basis: body.basis, note: clean(body.note, 300), by, at: new Date().toISOString() };
  else return { error: "invalid_basis" };
  touch(p, by);
  await saveProspect(p);
  await audit(p, p.authorization ? "authorization_set" : "authorization_revoked", by, { basis: body.basis || null, note: clean(body.note, 300) });
  return { prospect: view(session, p) };
}

// One prospect for the panel: the draft to offer and the linked deal's
// stage as it is now, not as it was when the contact was confirmed.
async function getProspectView(session, id) {
  const { p, error } = await load(session, id);
  if (error) return { error };
  const opp = p.pipeline && p.pipeline.oppId ? await require("./crm-pipeline").getOpp(p.pipeline.oppId) : null;
  if (opp) p.pipeline = Object.assign({}, p.pipeline, { stage: opp.stage });
  return { prospect: view(session, p) };
}

// Why WhatsApp must stay closed on a CRM contact that came from Astra:
// "do_not_contact", "no_authorization" or null. activity: the contact's
// timeline, which names the prospects linked to it.
async function contactBlock(phoneDigits, activity) {
  const ids = activity.filter((a) => a.type === "outreach_linked" || a.type === "outreach_assigned").map((a) => a.data && a.data.prospectId);
  const linked = (await Promise.all(Array.from(new Set(ids)).map((id) => getProspect(id)))).filter(Boolean);
  const byPhone = await getProspect(await prospectIdForNumber(phoneDigits));
  if (linked.concat(byPhone || []).some((p) => p.doNotContact)) return "do_not_contact";
  return linked.some((p) => !p.authorization) ? "no_authorization" : null;
}

/* ----------------------- Hooks from WhatsApp sync --------------------- */

async function prospectIdForNumber(digits) {
  return digits ? cmd(["get", "ob:key:p:" + digits]) : null;
}

// A verified message from the prospect arrived. Moves early stages to
// "replied"; never moves a prospect backwards.
async function onInbound(prospectId, at, simulated) {
  const p = await getProspect(prospectId);
  if (!p) return null;
  const from = p.stage;
  if (["assigned", "contact_pending", "contacted", "follow_up"].indexOf(p.stage) !== -1) p.stage = "replied";
  p.lastInboundAt = at;
  touch(p, "whatsapp");
  await saveProspect(p);
  if (from !== p.stage) await audit(p, "stage_changed", "whatsapp", { from, to: p.stage, auto: true, simulated: Boolean(simulated) });
  return p;
}

// A message the business sent from the WhatsApp Business app (Coexistence
// echo) reached this prospect: that is a verified first contact.
async function onOutboundEcho(prospectId, at, simulated) {
  const p = await getProspect(prospectId);
  if (!p) return null;
  if (["assigned", "contact_pending"].indexOf(p.stage) === -1) return p;
  const from = p.stage;
  p.stage = "contacted";
  p.contactedAt = at;
  p.contactedBy = p.owner;
  p.contactedVia = simulated ? "simulated_echo" : "api_echo";
  touch(p, "whatsapp");
  await saveProspect(p);
  await audit(p, "contacted_verified", "whatsapp", { from, to: "contacted", simulated: Boolean(simulated) });
  return p;
}

// Classification of a received message (automatic or a correction).
// Positive labels flag the prospect and move it on; negative ones are only
// shown — a person decides "not interested".
async function applyClassification(prospectId, cls, by) {
  const p = await getProspect(prospectId);
  if (!p) return null;
  const positive = ["interested", "meeting_requested", "more_info"].indexOf(cls.label) !== -1;
  const from = p.stage;
  p.classification = cls;
  p.interestFlag = positive;
  if (positive && ["contacted", "replied", "contact_pending", "assigned", "follow_up"].indexOf(p.stage) !== -1) {
    p.stage = cls.label === "more_info" ? "follow_up" : "interested";
  }
  touch(p, by || "whatsapp");
  await saveProspect(p);
  await audit(p, cls.source === "manual" ? "classification_corrected" : "classified", by || "whatsapp", { label: cls.label, source: cls.source, messageId: cls.messageId, from, to: p.stage });
  if (from !== p.stage && p.stage === "interested") await agentTasks().onProspect(p, by || "whatsapp", "");
  return { prospect: p, positive };
}

module.exports = {
  STAGES,
  ALL_STAGES,
  STAGE_LABELS,
  MANUAL_STAGES,
  AUTH_BASES,
  parseCsv,
  parseInput,
  validateRow,
  intlPhone,
  BATCH_METHODS,
  importBatch,
  listBatches,
  listBatchGroups,
  getBatchGroup,
  undoImport,
  ensureBatchIndex,
  getProspect,
  getProspectView,
  contactBlock,
  listProspects,
  listHistory,
  listAudit,
  view,
  canSee,
  canWork,
  isManager,
  contactCheck,
  review,
  assign,
  setDraft,
  openChat,
  markContacted,
  setStage,
  setAuthorization,
  prospectIdForNumber,
  onInbound,
  onOutboundEcho,
  applyClassification,
  waLink,
};
