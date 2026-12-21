"use strict";
/* Throwaway VAPID key pair for tests only (generated per run). */
const crypto = require("crypto");

function setTestVapid() {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  process.env.VAPID_PUBLIC_KEY = ecdh.getPublicKey().toString("base64url");
  process.env.VAPID_PRIVATE_KEY = ecdh.getPrivateKey().toString("base64url");
  process.env.VAPID_SUBJECT = "mailto:test@example.com";
}

module.exports = { setTestVapid };
