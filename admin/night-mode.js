/* ====================================================================
   Modo nocturno — a global red monochrome filter for the internal CRM,
   like the iPhone's Color Tint accessibility filter set to intense red.

   Not a theme: the existing interface is rendered unchanged and then
   passed through one SVG color matrix on the root element, so images,
   text, icons, charts, glass, modals and toasts are all filtered while
   luminance, shadows and contrast are kept.

   At intensity t (0..1) each pixel becomes
       R' = (1 - t)·R + t·L      L = 0.2126 R + 0.7152 G + 0.0722 B
       G' = (1 - t)·G
       B' = (1 - t)·B
   so at 100 % green and blue are suppressed, red carries the luminance
   and black stays black. Turning it off removes the filter entirely:
   the page is exactly as before.

   The filter is set on <html>. A filter on the root element does not
   become the containing block of fixed elements, so fixed positioning,
   scrolling, dialogs and drag-and-drop behave as without it.

   Used only by /admin (the internal CRM). The public site and the
   Client Portal never load this file.
   ==================================================================== */
(function (root) {
  "use strict";

  var FILTER_ID = "mg-night-filter";
  var SVG_NS = "http://www.w3.org/2000/svg";
  var matrixEl = null;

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

  function ensureFilter() {
    if (matrixEl) return matrixEl;
    var svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.setAttribute("width", "0");
    svg.setAttribute("height", "0");
    svg.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none;";
    var filter = document.createElementNS(SVG_NS, "filter");
    filter.setAttribute("id", FILTER_ID);
    filter.setAttribute("color-interpolation-filters", "sRGB");
    matrixEl = document.createElementNS(SVG_NS, "feColorMatrix");
    matrixEl.setAttribute("type", "matrix");
    filter.appendChild(matrixEl);
    svg.appendChild(filter);
    document.body.appendChild(svg);
    return matrixEl;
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
      html.style.removeProperty("filter");
      html.classList.remove("mg-night");
      return;
    }
    ensureFilter().setAttribute("values", matrix(t));
    html.style.setProperty("filter", "url(#" + FILTER_ID + ")");
    html.classList.add("mg-night");
  }

  var api = { apply: apply, matrix: matrix, clampIntensity: clampIntensity };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MGNightMode = api;
})(typeof self !== "undefined" ? self : this);
