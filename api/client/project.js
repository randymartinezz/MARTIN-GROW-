"use strict";

/* ====================================================================
   GET /api/client/project — the authenticated client's own project.

   No id parameter of any kind: the project is looked up strictly by
   session.clientId, so there is nothing for one client to tamper with
   to see another client's data. The response is also a deliberately
   shaped "public view" (named fields only) rather than the raw stored
   blob (see project-model.publicView): draft updates, author
   usernames and any internal-only field never leave the server.
   ==================================================================== */

const store = require("../_lib/store");
const auth = require("../_lib/auth");
const model = require("../_lib/project-model");

module.exports = async (req, res) => {
  if (req.method !== "GET") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  const session = await auth.requireClientAuth(req, res);
  if (!session) return;

  if (!store.isConfigured()) {
    res.status(503).json({ error: "store_not_configured" });
    return;
  }

  const project = await store.getProject(session.clientId);
  if (!project) {
    res.status(404).json({ error: "not_found" });
    return;
  }

  res.setHeader("Cache-Control", "private, no-store");
  res.status(200).json({ project: model.publicView(project) });
};
