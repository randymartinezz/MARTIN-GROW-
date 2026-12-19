/* ====================================================================
   Finanzas — pure calculations shared by the browser (simulator, break-
   even calculator) and the server/tests. All money in integer USD cents.
   Never writes anything.
   ==================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.MGFinanceCalc = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  function pct(v) {
    var n = Number(v);
    return isFinite(n) && n > 0 ? n : 0;
  }

  // Contribution margin of one sale and the sales needed to cover the
  // fixed costs. Zero or negative margin: no break-even is possible with
  // these assumptions (salesNeeded = null), never a division by zero.
  //   fixedCents          monthly fixed operating expenses
  //   ticketCents         average sale
  //   variableCents       execution cost per client
  //   commissionPct       sales commission, % of the sale
  //   processingPct       payment processing, % of the sale
  //   salesSoFar          sales already won this month
  function breakEven(input) {
    var fixed = Math.max(0, Math.round(Number(input.fixedCents) || 0));
    var ticket = Math.max(0, Math.round(Number(input.ticketCents) || 0));
    var variable = Math.max(0, Math.round(Number(input.variableCents) || 0));
    var pctCost = Math.round((ticket * (pct(input.commissionPct) + pct(input.processingPct))) / 100);
    var margin = ticket - variable - pctCost;
    var so = Math.max(0, Math.floor(Number(input.salesSoFar) || 0));
    if (margin <= 0) {
      return { contributionCents: margin, percentCostCents: pctCost, reachable: false, salesNeeded: null, additionalSales: null, marginRatio: ticket ? margin / ticket : null };
    }
    var needed = fixed === 0 ? 0 : Math.ceil(fixed / margin);
    return {
      contributionCents: margin,
      percentCostCents: pctCost,
      reachable: true,
      salesNeeded: needed,
      additionalSales: Math.max(0, needed - so),
      marginRatio: margin / ticket,
    };
  }

  // A labelled what-if: price, volume, fixed and variable costs.
  function simulate(input) {
    var price = Math.max(0, Math.round(Number(input.priceCents) || 0));
    var volume = Math.max(0, Math.floor(Number(input.volume) || 0));
    var fixed = Math.max(0, Math.round(Number(input.fixedCents) || 0));
    var variable = Math.max(0, Math.round(Number(input.variableCents) || 0));
    var be = breakEven({ fixedCents: fixed, ticketCents: price, variableCents: variable, commissionPct: input.commissionPct, processingPct: input.processingPct, salesSoFar: volume });
    var revenue = price * volume;
    var contribution = be.contributionCents * volume;
    var profit = contribution - fixed;
    return {
      revenueCents: revenue,
      variableTotalCents: (variable + be.percentCostCents) * volume,
      contributionTotalCents: contribution,
      profitCents: profit,
      marginRatio: revenue ? profit / revenue : null,
      breakEven: be,
    };
  }

  // Progress to a target, and the whole sales still needed at a ticket.
  function targetProgress(targetCents, actualCents, ticketCents) {
    var target = Math.max(0, Math.round(Number(targetCents) || 0));
    var actual = Math.round(Number(actualCents) || 0);
    if (!target) return { target: 0, actual: actual, remaining: 0, ratio: null, salesNeeded: null };
    var remaining = Math.max(0, target - actual);
    var ticket = Math.round(Number(ticketCents) || 0);
    return {
      target: target,
      actual: actual,
      remaining: remaining,
      ratio: actual / target,
      salesNeeded: remaining === 0 ? 0 : ticket > 0 ? Math.ceil(remaining / ticket) : null,
    };
  }

  // Linear month-end estimate at the current pace; labelled as a
  // projection wherever it is shown.
  function monthEndPace(soFarCents, dayOfMonth, daysInMonth) {
    var d = Math.max(1, Math.min(dayOfMonth, daysInMonth));
    return Math.round((soFarCents / d) * daysInMonth);
  }

  return { breakEven: breakEven, simulate: simulate, targetProgress: targetProgress, monthEndPace: monthEndPace };
});
