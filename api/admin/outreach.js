"use strict";

/* ====================================================================
   /api/admin/outreach?r=<resource> — Astra prospecting, the WhatsApp
   inbox and notifications. One function to keep the function count down.

   Astra prospects (owner, manager: everything; sales: only their own,
   assigned prospects, never the review queue or imports)
   GET   r=prospects                   list (+ stages, bases, batches)
   GET   r=prospect&id=                one prospect + history + conversation id
   POST  r=import {text, format?, filename?, batchName?, dryRun?}
   POST  r=review {id, version, decision:"approve"|"reject", basis?, note?, reason?}
   POST  r=assign {id, version, owner}
   PATCH r=draft {id, version, draft}
   POST  r=chat {id, version?, text}   returns the wa.me link; records "chat opened"
                                       (edited text is saved as the draft)
   POST  r=contacted {id, version, note?}   manual confirmation
   PATCH r=stage {id, version, stage, note?}
   PATCH r=authorization {id, version, basis|null, note?}
                         {id, version, doNotContact:true|false, reason?}
   GET   r=audit                       owner, manager: latest manual actions

   WhatsApp inbox
   GET   r=status                      integration status (no secrets)
   GET   r=conversations&q=&unread=1
   GET   r=conversation&id=
   POST  r=read {id}
   POST  r=reply {id, text}            Production + WHATSAPP_SEND only
   PATCH r=classification {messageId, label}
   POST  r=simulate {prospectId|phone, text, kind?:"message"|"echo", redeliver?}
                                       Preview only, owner/manager

   Notifications
   GET   r=notifications
   POST  r=notifications-read {ids:[...]|"all"}
   GET   r=push                        {configured, publicKey, devices, prefs}
   POST  r=push {subscription}         this device
   DELETE r=push {endpoint}
   POST  r=push-test                   sends a test notification to my devices
   PATCH r=notification-prefs {preview}
   ==================================================================== */

const store = require("../_lib/store");
const auth = require("../_lib/auth");
const outreach = require("../_lib/outreach");
const inbox = require("../_lib/wa-inbox");
const whatsapp = require("../_lib/whatsapp");
const notify = require("../_lib/notify");
const classifier = require("../_lib/wa-classify");

const STAFF_ROLES = ["owner", "manager", "sales"];
const MAX_IMPORT_CHARS = 2 * 1024 * 1024;

function parseBody(req) {
  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch (e) {
      body = {};
    }
  }
  return body && typeof body === "object" ? body : {};
}

async function staffUsernames() {
  const users = await store.listUsers();
  return users.filter((u) => !u.disabled && STAFF_ROLES.indexOf(u.role) !== -1).map((u) => u.username);
}

const STATUS = {
  not_found: 404,
  forbidden: 403,
  version_conflict: 409,
  already_reviewed: 409,
  contact_blocked: 409,
  window_closed: 409,
  sending_disabled: 409,
  sync_unavailable: 409,
  nothing_to_undo: 409,
  sync_already_requested: 409,
  invalid_sync_type: 400,
  simulation_disabled: 403,
  graph_error: 502,
  network_error: 502,
  contact_in_progress: 409,
  not_assigned: 409,
  pipeline_opp_busy: 409,
  pipeline_crm_contact_missing: 409,
  crm_contact_missing: 409,
};

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!store.isConfigured()) {
    res.status(503).json({ error: "store_not_configured" });
    return;
  }
  const session = await auth.requireRole(req, res, STAFF_ROLES);
  if (!session) return;
  const r = String((req.query && req.query.r) || "");
  const m = req.method;
  const body = m === "GET" ? {} : parseBody(req);
  const q = req.query || {};
  const manager = outreach.isManager(session);

  function reply(result, okStatus) {
    if (result && result.error) {
      res.status(STATUS[result.error] || 400).json(result);
      return;
    }
    res.status(okStatus || 200).json(result);
  }

  try {
    /* ---------------- Astra prospects ---------------- */
    if (m === "GET" && r === "prospects") {
      const prospects = await outreach.listProspects(session);
      return reply({
        prospects,
        stages: outreach.ALL_STAGES.map((s) => ({ id: s, label: outreach.STAGE_LABELS[s] })),
        manualStages: outreach.MANUAL_STAGES,
        bases: Object.keys(outreach.AUTH_BASES).map((k) => ({ id: k, label: outreach.AUTH_BASES[k] })),
        batches: manager ? await outreach.listBatches(20) : [],
        owners: manager ? await staffUsernames() : [],
        whatsapp: whatsapp.status(),
        me: { username: session.username, role: session.role },
      });
    }
    if (m === "GET" && r === "prospect") {
      const { prospect: p, error } = await outreach.getProspectView(session, q.id);
      if (error) return reply({ error });
      return reply({ prospect: p, history: await outreach.listHistory(p.id, 100), conversationId: p.waNumber ? inbox.convIdFor(p.waNumber) : null });
    }
    if (m === "GET" && r === "batches") return reply(await outreach.listBatchGroups(session, q.offset, q.limit));
    if (m === "GET" && r === "batch") return reply(await outreach.getBatchGroup(session, q.id));
    if (m === "POST" && r === "batch-undo") return reply(await outreach.undoImport(session, body.id, body.confirm === true));
    if (m === "POST" && r === "import") {
      if (!manager) return reply({ error: "forbidden" });
      if (typeof body.text !== "string" || body.text.length > MAX_IMPORT_CHARS) return reply({ error: "invalid_file" });
      // method stays server-chosen: manual uploads only. Agent sync is not enabled.
      return reply(await outreach.importBatch(Object.assign({}, body, { method: undefined }), session.username, Boolean(body.dryRun)));
    }
    if (m === "POST" && r === "review") return reply(await outreach.review(session, body.id, body));
    if (m === "POST" && r === "assign") return reply(await outreach.assign(session, body.id, body, await staffUsernames()));
    if (m === "PATCH" && r === "draft") return reply(await outreach.setDraft(session, body.id, body));
    if (m === "POST" && r === "chat") return reply(await outreach.openChat(session, body.id, body));
    if (m === "POST" && r === "contacted") return reply(await outreach.markContacted(session, body.id, body));
    if (m === "PATCH" && r === "stage") return reply(await outreach.setStage(session, body.id, body));
    if (m === "PATCH" && r === "authorization") return reply(await outreach.setAuthorization(session, body.id, body));
    if (m === "GET" && r === "audit") {
      if (!manager) return reply({ error: "forbidden" });
      return reply({ audit: await outreach.listAudit(200) });
    }

    /* ---------------- WhatsApp inbox ---------------- */
    if (m === "GET" && r === "status") {
      return reply(Object.assign({ whatsapp: whatsapp.status(), push: notify.pushConfig(), classifier: classifier.aiEnabled() ? "ai" : "rules", errors: manager ? await inbox.listErrors(20) : [] }, manager ? await inbox.syncState() : {}));
    }
    // Coexistence: one-time contacts/history sync (owner, Production).
    if (m === "POST" && r === "wa-sync") return reply(await inbox.requestSync(session, body.kind));
    if (m === "GET" && r === "conversations") {
      return reply({ conversations: await inbox.listConversations(session, { q: q.q, unread: q.unread === "1" }), whatsapp: whatsapp.status(), wa: manager ? await inbox.syncState() : null, labels: classifier.LABELS.map((l) => ({ id: l, label: classifier.LABEL_TEXT[l] })) });
    }
    if (m === "GET" && r === "conversation") return reply(await inbox.getConversation(session, q.id));
    if (m === "POST" && r === "read") return reply(await inbox.markRead(session, body.id));
    if (m === "POST" && r === "reply") return reply(await inbox.reply(session, body.id, body.text));
    if (m === "PATCH" && r === "classification") return reply(await inbox.correctClassification(session, body.messageId, body.label));
    if (m === "POST" && r === "simulate") return reply(await inbox.simulate(session, body));

    /* ---------------- Notifications ---------------- */
    if (m === "GET" && r === "notifications") {
      const n = await notify.list(session.username, 50);
      return reply(Object.assign(n, { unreadConversations: await inbox.unreadCount(session) }));
    }
    if (m === "POST" && r === "notifications-read") return reply(await notify.markRead(session.username, body.ids === "all" ? "all" : body.ids));
    if (r === "push") {
      if (m === "GET") {
        const devices = await notify.listSubscriptions(session.username);
        return reply(Object.assign(notify.pushConfig(), { devices: devices.map((d) => ({ id: d.id, ua: d.ua, at: d.at })), prefs: await notify.getPrefs(session.username) }));
      }
      if (m === "POST") {
        if (!notify.pushConfig().configured) return reply({ error: "push_not_configured" });
        return reply(await notify.subscribe(session.username, body.subscription, req.headers && req.headers["user-agent"]), 201);
      }
      if (m === "DELETE") return reply(await notify.unsubscribe(session.username, body.endpoint));
    }
    if (m === "POST" && r === "push-test") {
      // Goes only to the signed-in person's own devices. No WhatsApp
      // message, no other user, no external service besides the browser's
      // push service.
      const result = await notify.notify(session.username, { type: "test", title: "Prueba de notificaciones", body: "Si ves esto, Web Push funciona en este dispositivo. Tócala para abrir la bandeja.", url: "/admin/#/inbox" });
      return reply({ push: result.push });
    }
    if (m === "PATCH" && r === "notification-prefs") return reply({ prefs: await notify.setPrefs(session.username, body) });

    res.status(404).json({ error: "unknown_resource" });
  } catch (err) {
    console.error("outreach_error", JSON.stringify({ r, message: String((err && err.message) || "").slice(0, 120) }));
    res.status(500).json({ error: "server_error" });
  }
};
