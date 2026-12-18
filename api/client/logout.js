"use strict";

const auth = require("../_lib/auth");

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  await auth.clientLogout(req, res);
  res.status(200).json({ ok: true });
};
