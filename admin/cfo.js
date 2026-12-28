/* ====================================================================
   CFO Intelligence — the CFO agent's tab in Finanzas.

   Shows the report of /api/admin/cfo: every figure with its status,
   source and cut-off date, the alerts and the data that is missing. A
   question is prepared to paste into Claude or, when answers inside the
   CRM are on, sent from here. Nothing on this page edits a record; the
   only thing it saves is that a month's expenses are complete.
   ==================================================================== */
(function () {
  "use strict";

  var API = "/api/admin/cfo";
  var CLAUDE = "https://claude.ai/new";
  var STATUS = {
    disponible: ["real", "Disponible"],
    provisional: ["contract", "Provisional"],
    pendiente: ["proj", "Pendiente"],
    no_disponible: ["proj", "No disponible"],
  };
  var MAIN = ["cobrado", "por_cobrar", "gastos", "flujo", "contratado", "utilidad", "margen", "equilibrio"];
  var CONDITION = { contra_entrega: "Contra entrega", fecha: "Con fecha", otra: "Otra condición" };
  var QUESTIONS = [
    ["Diagnóstico inicial", "Haz el CFO Initial Financial Assessment: qué registros hay, qué período cubren, qué indicadores son fiables y qué documentos faltan."],
    ["Revisión semanal", "Prepara la Weekly CFO Review con los datos disponibles y termina con tres decisiones prioritarias."],
    ["Cierre del mes", "Prepara el cierre mensual provisional: resumen, resultados, flujo de caja, cuentas por cobrar, gastos por categoría, riesgos y recomendaciones."],
    ["Evaluar un gasto nuevo", "Quiero asumir un gasto nuevo: [qué es, costo inicial y costo mensual]. Evalúalo con el protocolo de decisiones y dime si aprobar, ajustar, posponer o rechazar."],
  ];
  var ERRORS = {
    forbidden: "Tu cuenta no tiene acceso a CFO Intelligence.",
    unauthenticated: "Tu sesión terminó. Vuelve a entrar.",
    invalid_month: "El CFO analiza el mes actual y los anteriores. Vuelve a un mes ya iniciado.",
    empty_question: "Escribe tu consulta.",
    ai_off: "Las respuestas dentro del CRM están apagadas. Prepara la consulta y pégala en Claude.",
    daily_limit: "Se alcanzó el límite de respuestas de hoy. Puedes preparar la consulta y pegarla en Claude.",
    ai_failed: "El CFO no pudo responder. Inténtalo de nuevo o prepara la consulta para Claude.",
    ai_refused: "El CFO no respondió a esta consulta. Escríbela de otra forma.",
    store_not_configured: "La base de datos no está conectada en este entorno.",
  };

  var root = null;
  var month = null;
  var data = null;
  var busy = false;

  function esc(s) {
    return String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }
  function $(sel) { return root.querySelector(sel); }
  function usd(cents) { return new Intl.NumberFormat("es-DO", { style: "currency", currency: "USD", minimumFractionDigits: 2 }).format(cents / 100); }
  // d: "YYYY-MM-DD"
  function day(d) { return new Intl.DateTimeFormat("es", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).format(new Date(d + "T12:00:00Z")); }
  function moment(ms) { return new Intl.DateTimeFormat("es", { timeZone: "America/Santo_Domingo", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(ms)); }
  function monthName(m) { return new Intl.DateTimeFormat("es", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(m + "-15T12:00:00Z")); }
  function message(res) { return ERRORS[res.data.error] || "No se pudo completar. Inténtalo de nuevo."; }
  function tag(status) { return '<em class="fin-tag fin-tag--' + STATUS[status][0] + '">' + STATUS[status][1] + "</em>"; }

  function request(url, body) {
    return fetch(url, {
      method: body ? "POST" : "GET",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, data: d }; });
    }, function () { return { ok: false, data: {} }; });
  }

  /* ------------------------------ Report ------------------------------- */
  function value(i) {
    if (i.status === "pendiente") return "Pendiente";
    if (i.status === "no_disponible") return "—";
    if (i.sales !== undefined) return i.sales + (i.sales === 1 ? " venta" : " ventas");
    if (i.ratio !== undefined) return (i.ratio * 100).toFixed(1).replace(".", ",") + "%";
    return usd(i.usdCents);
  }
  function kpi(i) {
    return '<div class="fin-kpi cfo-kpi is-' + i.status + '"><span>' + esc(i.label) + "</span><b>" + value(i) + "</b><small>" + tag(i.status) + " " + esc(i.note) + "</small></div>";
  }
  function table(head, rows) {
    return '<div class="admin-table-wrap"><table class="admin-table cfo-table"><thead><tr>' + head.map(function (h) { return "<th>" + h + "</th>"; }).join("") + "</tr></thead><tbody>" +
      rows.map(function (r) { return "<tr>" + r.map(function (c, n) { return '<td data-label="' + head[n] + '">' + c + "</td>"; }).join("") + "</tr>"; }).join("") + "</tbody></table></div>";
  }
  function expensesHtml(r) {
    var e = r.expenses, name = esc(monthName(r.month));
    var registered = e.count ? e.count + (e.count === 1 ? " gasto registrado" : " gastos registrados") + " por " + usd(e.usdCents) + "." : "Aún no hay gastos registrados.";
    return '<div class="fin-panel cfo-confirm' + (e.confirmed ? " is-done" : "") + '"><div><b>' + (e.confirmed ? "Gastos de " + name + " confirmados" : "¿Están completos los gastos de " + name + "?") + "</b>" +
      "<p>" + registered + " " + (e.confirmed ? "Lo confirmó " + esc(e.by) + " el " + esc(moment(Date.parse(e.at))) + "." : "La utilidad, el margen y el punto de equilibrio aparecen al confirmarlos.") + "</p></div>" +
      '<div class="admin-btn-row"><a class="admin-btn admin-btn--ghost" href="#/finance/gastos">Ver gastos</a>' +
      (data.canConfirm ? '<button type="button" class="admin-btn' + (e.confirmed ? " admin-btn--ghost" : "") + '" data-do="' + (e.confirmed ? "reopen" : "confirm") + '">' + (e.confirmed ? "Quitar confirmación" : "Están completos") + "</button>" : "") + "</div></div>";
  }
  function alertsHtml(r) {
    if (!r.alerts.length) return '<p class="admin-hint">Sin alertas en este momento.</p>';
    return '<ul class="cfo-alerts">' + r.alerts.map(function (a) {
      return '<li class="is-' + a.level + '"><span>' + esc(a.text) + "</span>" + (a.tab ? '<a href="#/finance/' + a.tab + '">Ver</a>' : "") + "</li>";
    }).join("") + "</ul>";
  }
  function receivablesHtml(r) {
    var x = r.receivables, a = x.aging;
    if (!x.rows.length) return '<p class="admin-hint">No hay saldos por cobrar.</p>';
    return '<div class="cfo-aging">' + [["1–30 días", a.d1_30], ["31–60", a.d31_60], ["61–90", a.d61_90], ["Más de 90", a.d90]].map(function (b) {
      return "<div><span>" + b[0] + "</span><b>" + usd(b[1]) + "</b></div>";
    }).join("") + '</div><p class="admin-hint">Días de atraso desde la fecha acordada.</p>' +
      table(["Cliente", "Saldo", "Condición", "Vence"], x.rows.map(function (d) {
        return ["<b>" + esc(d.client) + "</b>", usd(d.balanceUsdCents), CONDITION[d.condition] || esc(d.condition),
          (d.dueDate ? esc(day(d.dueDate)) : d.due ? "Entregado" : "Sin fecha") + (d.daysLate ? ' <span class="cfo-late">' + d.daysLate + (d.daysLate === 1 ? " día" : " días") + " de atraso</span>" : "")];
      }));
  }
  function movementsHtml(r) {
    var m = r.movements;
    return table(["Plazo", "Entra", "Sale", "Neto"], m.horizons.map(function (h) {
      return [h.days + " días", usd(h.contractualInUsdCents), usd(h.registeredOutUsdCents + h.recurringOutUsdCents), usd(h.netUsdCents)];
    })) + '<p class="admin-hint">Entra: saldos de contratos con fecha. Sale: gastos sin pagar y recurrentes. ' +
      (m.undatedInUsdCents ? "Aparte hay " + usd(m.undatedInUsdCents) + " por contrato sin fecha de cobro. " : "") + "El Pipeline no se cuenta y falta el saldo del banco.</p>";
  }
  function logHtml() {
    if (!data.log.length) return "";
    return '<details class="fin-defs cfo-log"><summary>Consultas anteriores (' + data.log.length + ")</summary>" + data.log.map(function (q) {
      return '<div class="cfo-log__item"><p><b>' + esc(q.question) + "</b></p><small>" + esc(moment(q.at)) + " · " + esc(q.by) + " · " + esc(monthName(q.month)) + (q.mode === "prepare" ? " · Preparada para Claude" : "") + "</small>" +
        (q.answer ? '<details><summary>Ver respuesta</summary><div class="ag-result">' + window.MGAgents.rich(q.answer) + "</div></details>" : "") + "</div>";
    }).join("") + "</details>";
  }

  function skeleton() {
    root.innerHTML =
      '<p class="admin-error-text" id="cfo-error" role="alert" hidden></p>' +
      '<div id="cfo-body"><div class="cfo-head"><img src="/admin/office/avatar-cfo.webp?v=3" width="120" height="120" alt="" /><div><h3>Corporate CFO</h3><p id="cfo-cutoff">Cargando…</p></div></div>' +
      '<div id="cfo-expenses"></div>' +
      '<div class="fin-kpis" id="cfo-kpis"></div>' +
      '<div class="fin-panel cfo-block"><h3 class="fin-panel__title">Alertas</h3><div id="cfo-alerts"></div></div>' +
      '<form class="fin-panel cfo-block cfo-ask" id="cfo-ask"><h3 class="fin-panel__title">Consultar al CFO</h3>' +
        '<div class="cfo-chips">' + QUESTIONS.map(function (q, i) { return '<button type="button" class="admin-btn admin-btn--ghost admin-btn--xs" data-question="' + i + '">' + q[0] + "</button>"; }).join("") + "</div>" +
        '<div class="admin-field"><label for="cfo-question">Tu consulta</label><textarea id="cfo-question" rows="3" maxlength="2000" placeholder="Ejemplo: ¿puedo asumir una suscripción de US$50 al mes?"></textarea></div>' +
        '<div class="admin-btn-row" id="cfo-actions"></div><p class="admin-hint" id="cfo-hint"></p><div id="cfo-answer" aria-live="polite"></div><div id="cfo-log"></div></form>' +
      '<div class="cfo-pair"><div class="fin-panel cfo-block"><h3 class="fin-panel__title">Por cobrar</h3><div id="cfo-receivables"></div></div>' +
      '<div class="fin-panel cfo-block"><h3 class="fin-panel__title">Movimientos previstos</h3><div id="cfo-movements"></div></div></div>' +
      '<div class="fin-panel cfo-block"><h3 class="fin-panel__title">Datos que faltan</h3><div id="cfo-missing"></div></div>' +
      '<details class="fin-defs"><summary>Estado, fuente y fecha de corte de cada indicador</summary><div id="cfo-sources"></div></details></div>';
    root.addEventListener("click", onClick);
    $("#cfo-ask").addEventListener("submit", function (e) { e.preventDefault(); send(data && data.ai ? "ask" : "prepare"); });
  }
  function paint() {
    var r = data.report, by = {};
    r.indicators.forEach(function (i) { by[i.id] = i; });
    $("#cfo-cutoff").innerHTML = "Datos al " + esc(day(r.cutoff)) + " · Cierre provisional · Solo lectura";
    $("#cfo-expenses").innerHTML = expensesHtml(r);
    $("#cfo-kpis").innerHTML = MAIN.map(function (id) { return kpi(by[id]); }).join("");
    $("#cfo-alerts").innerHTML = alertsHtml(r);
    $("#cfo-receivables").innerHTML = receivablesHtml(r);
    $("#cfo-movements").innerHTML = movementsHtml(r);
    $("#cfo-missing").innerHTML = '<ul class="cfo-missing">' + r.missing.map(function (m) { return "<li>" + esc(m) + "</li>"; }).join("") + "</ul>";
    $("#cfo-sources").innerHTML = table(["Indicador", "Estado", "Fuente", "Corte"], r.indicators.map(function (i) { return [esc(i.label), tag(i.status), esc(i.source), esc(day(i.cutoff))]; }));
    $("#cfo-log").innerHTML = logHtml();
    $("#cfo-actions").innerHTML = data.ai
      ? '<button type="submit" class="admin-btn">Preguntar</button><button type="button" class="admin-btn admin-btn--ghost" data-do="prepare">Preparar para Claude</button>'
      : '<button type="submit" class="admin-btn">Preparar consulta</button>';
    $("#cfo-hint").textContent = data.ai
      ? "El CFO lee el informe de este mes. Cada respuesta tiene un costo de uso."
      : "Une el prompt del CFO, el informe de este mes y tu consulta para pegarlos en Claude. El texto incluye datos financieros: úsalo solo en tu cuenta.";
  }

  /* ------------------------------ Actions ------------------------------ */
  function lock(on) {
    busy = on;
    Array.prototype.forEach.call(root.querySelectorAll("button"), function (b) { b.disabled = on; });
  }
  function fail(res) { $("#cfo-answer").innerHTML = '<p class="admin-error-text">' + esc(message(res)) + "</p>"; }
  function send(action) {
    if (busy || !data) return;
    var asked = month, question = $("#cfo-question").value.trim();
    if (!question) { fail({ data: { error: "empty_question" } }); $("#cfo-question").focus(); return; }
    lock(true);
    $("#cfo-answer").innerHTML = '<p class="admin-hint">' + (action === "ask" ? "El CFO está revisando el informe. Puede tardar hasta un minuto…" : "Preparando…") + "</p>";
    request(API, { action: action, question: question, month: asked }).then(function (res) {
      lock(false);
      if (!res.ok) return fail(res);
      if (action === "ask") {
        $("#cfo-answer").innerHTML = '<div class="ag-result cfo-result" tabindex="0">' + window.MGAgents.rich(res.data.entry.answer) + '</div><p class="admin-hint">Datos al ' + esc(day(res.data.entry.cutoff)) + ". Es un análisis de apoyo: revísalo antes de decidir.</p>";
      } else {
        $("#cfo-answer").innerHTML = '<div class="admin-field"><label for="cfo-text">Consulta lista</label><textarea id="cfo-text" class="cfo-text" rows="5" readonly></textarea></div>' +
          '<div class="admin-btn-row"><button type="button" class="admin-btn" data-do="copy">Copiar</button><a class="admin-btn admin-btn--ghost" href="' + CLAUDE + '" target="_blank" rel="noopener noreferrer">Abrir Claude ↗</a></div>';
        $("#cfo-text").value = res.data.text;
      }
      refresh();
    });
  }
  function copy(button) {
    var box = $("#cfo-text");
    var done = navigator.clipboard ? navigator.clipboard.writeText(box.value) : Promise.reject();
    done.then(function () { button.textContent = "Copiado"; }, function () { box.focus(); box.select(); button.textContent = "Selecciónalo y cópialo"; });
  }
  function confirmExpenses(complete) {
    var e = data.report.expenses, name = monthName(data.report.month);
    if (complete && !window.confirm("¿Confirmas que los gastos de " + name + " están completos?\n\nHay " + e.count + (e.count === 1 ? " gasto registrado" : " gastos registrados") + " por " + usd(e.usdCents) + ".")) return;
    lock(true);
    request(API, { action: "expenses", month: month, complete: complete }).then(function (res) {
      lock(false);
      if (!res.ok) return error(message(res));
      refresh();
    });
  }
  function onClick(e) {
    var b = e.target.closest("button");
    if (!b || busy) return;
    if (b.hasAttribute("data-question")) {
      var box = $("#cfo-question"), text = QUESTIONS[Number(b.getAttribute("data-question"))][1];
      box.value = text;
      box.focus();
      var from = text.indexOf("["); // the part to fill in is left selected
      if (from !== -1) box.setSelectionRange(from, text.indexOf("]") + 1);
      return;
    }
    var act = b.getAttribute("data-do");
    if (act === "prepare") send("prepare");
    else if (act === "copy") copy(b);
    else if (act === "confirm") confirmExpenses(true);
    else if (act === "reopen") confirmExpenses(false);
  }

  /* ------------------------------- Entry ------------------------------- */
  function error(text) {
    $("#cfo-error").textContent = text || "";
    $("#cfo-error").hidden = !text;
  }
  function refresh() {
    var wanted = month;
    return request(API + "?month=" + wanted).then(function (res) {
      if (wanted !== month) return;
      $("#cfo-body").classList.remove("is-loading");
      error(res.ok ? "" : message(res));
      $("#cfo-body").hidden = !res.ok;
      if (!res.ok) return;
      data = res.data;
      paint();
      if (busy) lock(true);
    });
  }
  function load(m) {
    if (!root) {
      root = document.getElementById("fin-cfo");
      skeleton();
    }
    if (month !== m) $("#cfo-answer").innerHTML = "";
    month = m;
    $("#cfo-body").classList.add("is-loading");
    refresh();
  }

  window.MGCfo = { load: load };
})();
