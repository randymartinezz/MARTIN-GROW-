"use strict";

/* ====================================================================
   Read-only tools of the CRM's MCP server (ChatGPT, phase 6).

   Every tool reads through the same library functions the panel uses,
   so the figures match Resumen, Clientes, Proyectos and Finanzas. None
   writes CRM data (viewing a month still generates its recurring
   expenses once, exactly as opening that month in Finanzas does).

   Permissions, checked on every call with the account behind the token:
     finance tools   need the account's Finanzas access (fin.access):
                     "ver" for figures, "proyecciones" for break-even
     CRM tools       owner and manager (the only roles that can connect)
   Amounts are USD, in dollars (not cents), rounded to cents.
   ==================================================================== */

const fin = require("./finance");
const rev = require("./finance-revenue");
const pipeline = require("./crm-pipeline");
const crm = require("./crm");
const tasks = require("./crm-tasks");
const store = require("./store");
const model = require("./project-model");

const STAGE_NAMES = {
  nuevo_lead: "Nuevo lead",
  contacto_iniciado: "Contacto iniciado",
  llamada_agendada: "Llamada agendada",
  propuesta_enviada: "Propuesta enviada",
  negociacion: "Negociación",
  ganado: "Ganado",
  perdido: "Perdido",
};

const usd = (c) => (c === null || c === undefined ? null : Math.round(c) / 100);
const MONTH = { type: "string", pattern: "^\\d{4}-\\d{2}$", description: "Mes en formato AAAA-MM. Por defecto, el mes actual (hora de Santo Domingo)." };

function monthArg(args) {
  const m = args && args.mes;
  if (m === undefined || m === null || m === "") return { month: fin.currentMonth() };
  return fin.isMonth(m) ? { month: m } : { error: "Mes no válido. Usa AAAA-MM." };
}

function needFinance(user, perm) {
  const a = fin.access(user);
  return a[perm] || a.owner ? null : "Tu cuenta no tiene acceso a esta información financiera.";
}

async function label(contactId, cache) {
  if (!contactId) return "";
  if (cache[contactId] === undefined) {
    const c = await crm.getContact(contactId);
    cache[contactId] = c ? c.company || c.name || "" : "";
  }
  return cache[contactId];
}

const TOOLS = [
  {
    name: "resumen_financiero",
    title: "Resumen financiero del mes",
    description: "Ventas contratadas, dinero cobrado, reembolsos, gastos operativos, beneficio y cuentas por cobrar de Mvrtin Grow® en un mes. Contratado (ventas ganadas) y cobrado (pagos recibidos) son cifras distintas y nunca se suman.",
    inputSchema: { type: "object", properties: { mes: MONTH }, additionalProperties: false },
    async run(args, user) {
      const deny = needFinance(user, "ver");
      if (deny) return { error: deny };
      const m = monthArg(args);
      if (m.error) return m;
      const s = await rev.summary(m.month, user.username);
      const c = s.current;
      return {
        mes: m.month,
        moneda: "USD",
        ventas_contratadas: usd(c.contractedUsdCents),
        numero_de_ventas: c.contractedCount,
        cobrado: usd(c.collectedUsdCents),
        reembolsos: usd(c.refundsUsdCents),
        gastos_totales: usd(c.expensesUsdCents),
        gastos_fijos: usd(c.fixedUsdCents),
        gastos_variables: usd(c.variableUsdCents),
        gastos_pagados: usd(c.expensesPaidUsdCents),
        gastos_confirmados_completos: s.expensesConfirmed,
        aviso_beneficio: s.expensesConfirmed ? null : "PENDIENTE: nadie ha confirmado que los gastos del mes estén completos. No presentes estas cifras de beneficio como reales.",
        beneficio_sobre_lo_cobrado: usd(c.realProfitUsdCents),
        beneficio_proyectado_sobre_lo_contratado: usd(c.projectedProfitUsdCents),
        flujo_de_caja: usd(c.cashFlowUsdCents),
        por_cobrar_total: usd(s.receivableUsdCents),
        ventas_con_saldo: s.receivableDeals,
        pagos_con_fecha_por_confirmar: s.undatedPayments,
        ticket_medio_90_dias: usd(s.ticket.ticketUsdCents),
        meta_de_ingresos: s.target && s.target.revenue.target ? { meta: usd(s.target.revenue.target), cobrado: usd(s.target.revenue.actual), falta: usd(s.target.revenue.remaining), ventas_necesarias: s.target.revenue.salesNeeded } : null,
        meta_de_beneficio: s.target && s.target.profit.target ? { meta: usd(s.target.profit.target), actual: usd(s.target.profit.actual), falta: usd(s.target.profit.remaining) } : null,
        ventas_en_dop_sin_tasa: s.dealsWithoutRate,
      };
    },
  },
  {
    name: "gastos_del_mes",
    title: "Gastos operativos del mes",
    description: "Gastos de un mes por categoría (fijos y variables), con lo pagado y lo pendiente.",
    inputSchema: { type: "object", properties: { mes: MONTH }, additionalProperties: false },
    async run(args, user) {
      const deny = needFinance(user, "ver");
      if (deny) return { error: deny };
      const m = monthArg(args);
      if (m.error) return m;
      await fin.ensureRecurring(m.month, user.username);
      const list = (await fin.listExpensesInMonth(m.month)).filter((e) => !e.archived);
      const settings = await fin.getSettings();
      const t = fin.totals(list);
      const names = {};
      settings.categories.forEach((cat) => { names[cat.id] = cat.name; });
      return {
        mes: m.month,
        moneda: "USD",
        total: usd(t.totalUsdCents),
        pagado: usd(t.paidUsdCents),
        fijos: usd(t.fixedUsdCents),
        variables: usd(t.variableUsdCents),
        por_categoria: Object.keys(t.byCategory || {}).map((id) => ({ categoria: names[id] || id, total: usd(t.byCategory[id]) })),
        gastos: list.slice(0, 100).map((e) => ({ nombre: e.name, proveedor: e.vendor || null, categoria: names[e.category] || e.category, tipo: e.kind, importe: usd(e.amountUsdCents), fecha: e.date, estado: e.status })),
      };
    },
  },
  {
    name: "punto_de_equilibrio_y_metas",
    title: "Punto de equilibrio y metas",
    description: "Cuántas ventas hacen falta para cubrir los gastos fijos del mes (punto de equilibrio) y para llegar a las metas de ingresos y de beneficio, con el ritmo estimado a fin de mes.",
    inputSchema: { type: "object", properties: { mes: MONTH }, additionalProperties: false },
    async run(args, user) {
      const deny = needFinance(user, "proyecciones");
      if (deny) return { error: deny };
      const m = monthArg(args);
      if (m.error) return m;
      const p = await rev.projections(m.month, user.username);
      const be = p.breakEven;
      const margin = be.contributionCents;
      const profitLeft = p.progress && p.progress.profit ? p.progress.profit.remaining : null;
      // Beyond break-even, each sale adds its contribution margin.
      const forProfit = profitLeft === null || !be.reachable ? null : (be.salesNeeded || 0) + Math.ceil(profitLeft / margin) - p.suggested.salesSoFar;
      return {
        mes: m.month,
        moneda: "USD",
        supuestos: {
          gastos_fijos_del_mes: usd(p.suggested.fixedCents),
          ticket_medio: usd(p.suggested.ticketCents),
          coste_variable_por_cliente: usd(p.suggested.variableCents),
          comision_pct: p.suggested.commissionPct,
          procesamiento_pct: p.suggested.processingPct,
          ventas_ganadas_este_mes: p.suggested.salesSoFar,
        },
        punto_de_equilibrio: be.reachable
          ? { ventas_necesarias: be.salesNeeded, ventas_adicionales: be.additionalSales, margen_por_venta: usd(margin) }
          : { alcanzable: false, motivo: "El margen por venta es cero o negativo con los supuestos actuales." },
        meta_de_ingresos: p.progress && p.progress.revenue.target ? { meta: usd(p.progress.revenue.target), cobrado: usd(p.progress.revenue.actual), falta: usd(p.progress.revenue.remaining), ventas_adicionales: p.progress.revenue.salesNeeded } : null,
        meta_de_beneficio: p.progress && p.progress.profit.target ? { meta: usd(p.progress.profit.target), actual: usd(p.progress.profit.actual), falta: usd(profitLeft), ventas_adicionales_estimadas: forProfit === null ? null : Math.max(0, forProfit) } : null,
        estimacion_fin_de_mes: p.monthEnd ? { ingresos: usd(p.monthEnd.revenuePaceUsdCents), costes: usd(p.monthEnd.costsUsdCents), beneficio: usd(p.monthEnd.profitUsdCents), dia: p.monthEnd.dayOfMonth, dias_del_mes: p.monthEnd.daysInMonth, nota: "Proyección lineal al ritmo actual." + (p.expensesConfirmed ? "" : " Beneficio PENDIENTE: falta confirmar que los gastos del mes están completos.") } : null,
      };
    },
  },
  {
    name: "clientes_con_saldo",
    title: "Clientes con saldo pendiente",
    description: "Ventas ganadas que aún tienen saldo por cobrar: contratado, cobrado, saldo y estado de pago.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run(args, user) {
      const a = fin.access(user);
      if (!(a.owner || a.ver || a.ingresos)) return { error: "Tu cuenta no tiene acceso a esta información financiera." };
      const rows = await rev.receivables();
      const open = rows.filter((r) => r.balanceUsdCents === null || r.balanceUsdCents > 0);
      return {
        moneda: "USD",
        total_por_cobrar: usd(open.reduce((s, r) => s + (r.balanceUsdCents || 0), 0)),
        clientes: open.map((r) => ({ cliente: r.client || r.title, venta: r.title, contratado: usd(r.contractUsdCents), cobrado: usd(r.collectedUsdCents), saldo: usd(r.balanceUsdCents), estado_de_pago: r.paymentStatus, cerrada: r.closedAt ? r.closedAt.slice(0, 10) : null })),
      };
    },
  },
  {
    name: "prospectos_y_seguimientos",
    title: "Prospectos y seguimientos pendientes",
    description: "Oportunidades abiertas del pipeline por etapa, seguimientos vencidos o próximos (7 días) y oportunidades sin contacto reciente.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run() {
      const today = new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10);
      const week = new Date(Date.now() - 4 * 3600e3 + 7 * 86400e3).toISOString().slice(0, 10);
      const opps = (await pipeline.listOpps()).filter((o) => o.stage !== "ganado" && o.stage !== "perdido");
      const cache = {};
      const porEtapa = {};
      const items = [];
      for (const o of opps) {
        porEtapa[STAGE_NAMES[o.stage] || o.stage] = (porEtapa[STAGE_NAMES[o.stage] || o.stage] || 0) + 1;
        items.push({
          contacto: await label(o.contactId, cache),
          oportunidad: o.title || "",
          etapa: STAGE_NAMES[o.stage] || o.stage,
          valor: o.value === null || o.value === undefined ? null : o.value,
          moneda: o.currency || "USD",
          responsable: o.owner || null,
          ultimo_contacto: o.lastContactAt || null,
          proximo_seguimiento: o.nextFollowUpAt || null,
          proxima_accion: o.nextAction || null,
          seguimiento_vencido: Boolean(o.nextFollowUpAt && o.nextFollowUpAt < today),
        });
      }
      const open = (await tasks.listOpenTasks()).filter((k) => k.dueDate && k.dueDate <= week);
      const tareas = [];
      for (const k of open) tareas.push({ tarea: k.title, vence: k.dueDate, vencida: k.dueDate < today, contacto: await label(k.contactId, cache), responsable: k.owner || null });
      return {
        hoy: today,
        oportunidades_abiertas: items.length,
        por_etapa: porEtapa,
        oportunidades: items.sort((x, y) => (x.proximo_seguimiento || "9") < (y.proximo_seguimiento || "9") ? -1 : 1).slice(0, 100),
        seguimientos: tareas.sort((x, y) => (x.vence < y.vence ? -1 : 1)),
      };
    },
  },
  {
    name: "proyectos_activos",
    title: "Estado de los proyectos activos",
    description: "Proyectos de clientes en curso o en pausa: fase, progreso por hitos, día del calendario, fecha de entrega y aprobaciones pendientes.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run() {
      const out = [];
      for (const id of (await store.listClientIds()) || []) {
        const p = await store.getProject(id);
        if (!p || p.status === "delivered") continue;
        const mt = model.computeMetrics(p) || {};
        out.push({
          cliente: p.businessName || id,
          proyecto: p.projectName || null,
          estado: p.status === "paused" ? "En pausa" : "En curso",
          fase: p.phase || null,
          progreso_pct: mt.verifiedProgressPercent,
          hitos: mt.milestonesTotal === undefined ? null : { completados: mt.milestonesDone, total: mt.milestonesTotal, esperando_aprobacion: mt.milestonesAwaitingApproval },
          dia: mt.calendarDay === undefined ? null : { dia: mt.calendarDay, de: mt.totalDays, estado: mt.calendarState },
          inicio: p.startDate || null,
          entrega: model.deliveryDateOf(p) || null,
          actividad_actual: p.currentActivity || null,
          proximos_pasos: p.nextSteps || null,
        });
      }
      return { proyectos_activos: out.length, proyectos: out };
    },
  },
];

function list() {
  return TOOLS.map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }));
}

async function call(name, args, user) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return null;
  return tool.run(args || {}, user);
}

module.exports = { list, call, TOOLS };
