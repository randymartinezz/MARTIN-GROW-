/* ====================================================================
   Modo nocturno — a global red monochrome filter for the internal CRM,
   like the iPhone's Color Tint accessibility filter set to intense red.

   Not a theme: the existing interface is rendered unchanged and then
   passed through two click-through layers on top of it, so images,
   text, icons, charts, glass, modals and toasts are all filtered while
   luminance, shadows and contrast are kept.

   At intensity t (0..1) each pixel becomes
       R' = (1 - t)·R + t·L      L = 0.2126 R + 0.7152 G + 0.0722 B
       G' = (1 - t)·G
       B' = (1 - t)·B
   so at 100 % green and blue are suppressed, red carries the luminance
   and black stays black. Turning it off removes the layers entirely:
   the page is exactly as before.

   Used only by /admin (the internal CRM). The public site and the
   Client Portal never load this file.
   ==================================================================== */
(function (root) {
  "use strict";

  var LAYER_GRAY = "mg-night-gray";
  var LAYER_RED = "mg-night-red";

  // The same transform, written as the color matrix it is equivalent to
  // (used by the tests and as documentation).
  function matrix(t) {
    var k = 1 - t;
    var r = function (n) { return Math.round(n * 10000) / 10000; };
    return [
      r(k + t * 0.2126), r(t * 0.7152), r(t * 0.0722), 0, 0,
      0, r(k), 0, 0, 0,
      0, 0, r(k), 0, 0,
      0, 0, 0, 1, 0,
    ].join(" ");
  }

  // Two fixed, click-through layers above everything:
  //   1. backdrop-filter: grayscale(t)  -> luminance (Rec. 709 weights)
  //   2. multiply by rgb(255, 255(1-t), 255(1-t)) -> keeps red, removes
  //      green and blue in proportion to t; black stays black.
  // Nothing is set on the page itself, so fixed positioning, scrolling,
  // dialogs and drag-and-drop are untouched, and removing the layers
  // restores the exact original rendering. Works in Safari and Chrome
  // (SVG url() filters on the root element are ignored by Safari).
  function layer(id, css) {
    var el = document.getElementById(id);
    if (!el) {
      el = document.createElement("div");
      el.id = id;
      el.setAttribute("aria-hidden", "true");
      el.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483647;" + css;
      document.documentElement.appendChild(el);
    }
    return el;
  }

  function clampIntensity(v) {
    var n = Math.round(Number(v));
    if (!isFinite(n)) return 100;
    return Math.max(0, Math.min(100, n));
  }

  // on: boolean, intensity: 0..100
  function apply(on, intensity) {
    var html = document.documentElement;
    var t = clampIntensity(intensity) / 100;
    if (!on || t === 0) {
      [LAYER_GRAY, LAYER_RED].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) el.parentNode.removeChild(el);
      });
      html.classList.remove("mg-night-on");
      return;
    }
    var gray = layer(LAYER_GRAY, "background:transparent;");
    var f = "grayscale(" + t + ")";
    gray.style.setProperty("-webkit-backdrop-filter", f);
    gray.style.setProperty("backdrop-filter", f);
    var red = layer(LAYER_RED, "mix-blend-mode:multiply;");
    var gb = Math.round(255 * (1 - t));
    red.style.backgroundColor = "rgb(255," + gb + "," + gb + ")";
    html.classList.add("mg-night-on");
  }

  var api = { apply: apply, matrix: matrix, clampIntensity: clampIntensity };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MGNightMode = api;
})(typeof self !== "undefined" ? self : this);
