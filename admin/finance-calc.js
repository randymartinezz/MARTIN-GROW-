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

  // Commercial terms of one sale (all USD cents).
  //   priceCents       service price before discount
  //   discountType     "monto" (discountCents) or "porcentaje" (discountPct)
  //   downPaymentCents agreed down payment (0 = none)
  // The other form of the discount is derived: an amount gives its
  // percentage (2 decimals) and a percentage gives its amount (rounded to
  // the cent). Returns { error } for impossible inputs.
  function commercialTerms(input) {
    var price = Math.round(Number(input.priceCents));
    if (!isFinite(price) || price <= 0) return { error: "invalid_price" };
    var type = input.discountType === "porcentaje" ? "porcentaje" : "monto";
    var discount, discountPct;
    if (type === "porcentaje") {
      discountPct = Number(input.discountPct || 0);
      if (!isFinite(discountPct) || discountPct < 0 || discountPct > 100) return { error: "invalid_discount" };
      discountPct = Math.round(discountPct * 100) / 100;
      discount = Math.round((price * discountPct) / 100);
    } else {
      discount = Math.round(Number(input.discountCents || 0));
      if (!isFinite(discount) || discount < 0 || discount > price) return { error: "invalid_discount" };
      discountPct = Math.round((discount / price) * 10000) / 100;
    }
    var finalCents = price - discount;
    if (finalCents <= 0) return { error: "invalid_discount" };
    var down = Math.round(Number(input.downPaymentCents || 0));
    if (!isFinite(down) || down < 0 || down > finalCents) return { error: "invalid_down_payment" };
    return { priceCents: price, discountType: type, discountCents: discount, discountPct: discountPct, finalCents: finalCents, downPaymentCents: down };
  }

  // Payment position of one client against its contract.
  function paymentProgress(contractCents, collectedCents) {
    var contract = Math.max(0, Math.round(Number(contractCents) || 0));
    var collected = Math.round(Number(collectedCents) || 0);
    var balance = Math.max(0, contract - collected);
    var paidPct = contract ? Math.round(Math.min(collected, contract) / contract * 10000) / 100 : 0;
    var status = collected <= 0 ? "pendiente" : collected >= contract ? "pagado" : "parcial";
    return {
      contractCents: contract, collectedCents: collected, balanceCents: balance,
      overpaidCents: Math.max(0, collected - contract),
      paidPct: paidPct, outstandingPct: contract ? Math.round((100 - paidPct) * 100) / 100 : 0,
      status: status,
    };
  }

  return { breakEven: breakEven, simulate: simulate, targetProgress: targetProgress, monthEndPace: monthEndPace, commercialTerms: commercialTerms, paymentProgress: paymentProgress };
});
