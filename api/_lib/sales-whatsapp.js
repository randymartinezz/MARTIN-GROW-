"use strict";

/* ====================================================================
   The corporate sales WhatsApp number of MARTIN GROW®.

   The one number the business uses for sales on WhatsApp: the website's
   floating button, the CRM and, once connected, the WhatsApp inbox,
   message sync and push notifications. Every server-side caller reads it
   from here instead of repeating the digits.

   It can be changed without a code change through the Vercel environment
   variable MG_SALES_WHATSAPP (any format: "+1 (809) 457-2452",
   "18094572452"...). An invalid value is ignored and the default stays.

   This is only the number. It does not connect the WhatsApp Cloud API
   and nothing here sends a message.
   ==================================================================== */

const comms = require("./int-comms");

const DEFAULT_NUMBER = "18094572452";

const GREETING = "Hola, equipo de MARTIN GROW®. Me gustaría conocer más sobre sus servicios de transformación digital.";

// "18094572452" -> "+1 (809) 457-2452"; other countries keep "+<digits>".
function display(number) {
  const m = /^1(\d{3})(\d{3})(\d{4})$/.exec(number);
  return m ? "+1 (" + m[1] + ") " + m[2] + "-" + m[3] : "+" + number;
}

function chatUrl(number, text) {
  return "https://wa.me/" + number + (text ? "?text=" + encodeURIComponent(text) : "");
}

function get() {
  const fromEnv = comms.waNumber(process.env.MG_SALES_WHATSAPP || "");
  const number = fromEnv || DEFAULT_NUMBER;
  return {
    number,
    display: display(number),
    url: chatUrl(number),
    source: fromEnv ? "env" : "default",
  };
}

module.exports = { DEFAULT_NUMBER, GREETING, get, display, chatUrl };
