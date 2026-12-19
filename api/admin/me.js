"use strict";

const auth = require("../_lib/auth");
const store = require("../_lib/store");

module.exports = async (req, res) => {
  if (req.method !== "GET") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  const session = await auth.requireRole(req, res, ["owner", "manager", "sales"]);
  if (!session) return;
  res.status(200).json({ username: session.username, role: session.role, store: store.describe() });
};
