"use strict";

const store = require("../_lib/store");
const auth = require("../_lib/auth");

module.exports = async (req, res) => {
  if (req.method !== "GET") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  const session = await auth.requireClientAuth(req, res);
  if (!session) return;

  const project = await store.getProject(session.clientId);
  res.status(200).json({
    username: session.username,
    clientId: session.clientId,
    businessName: project ? project.businessName : null,
  });
};
