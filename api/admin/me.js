"use strict";

const auth = require("../_lib/auth");

module.exports = async (req, res) => {
  if (req.method !== "GET") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  const session = await auth.requireRole(req, res, ["owner", "manager"]);
  if (!session) return;
  res.status(200).json({ username: session.username, role: session.role });
};
