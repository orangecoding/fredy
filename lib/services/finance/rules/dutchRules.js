/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * The Dutch purchase rules: kosten koper, NHG, a 30-year annuity and the mortgage interest
 * deduction.
 *
 * One of the two adapters behind the purchase rules interface (see `index.js`). The forward
 * calculation (what a price costs each month) and its inverse (which price a monthly budget
 * carries) are built from the same functions here, so the two cannot drift apart: the inverse
 * searches the forward calculation rather than restating it.
 */

import { DEFAULT_NL_RENT_SURCHARGE_PCT, NL_FINANCE_DEFAULTS, num, toFraction } from '../constants.js';
import { surchargeOf } from './germanRules.js';

/**
 * The Dutch figures in effect: the user's own where given, the 2026 defaults where not, plus the
 * three choices that decide the transfer tax, the NHG fee and the deduction.
 *
 * @param {Object} financing The financing half of a profile.
 * @returns {typeof NL_FINANCE_DEFAULTS & {starter: boolean, ownerOccupied: boolean, nhg: boolean}}
 */
function settingsOf(financing = {}) {
  const own = financing?.nl && typeof financing.nl === 'object' ? financing.nl : {};
  const figures = Object.fromEntries(
    Object.entries(NL_FINANCE_DEFAULTS).map(([key, fallback]) => [key, Math.max(0, num(own[key], fallback))]),
  );
  return {
    ...figures,
    starter: own.starter === true,
    // A home bought to live in is the common case and the cheaper one, so it is what an
    // unanswered question means.
    ownerOccupied: own.ownerOccupied !== false,
    nhg: own.nhg !== false,
  };
}

/**
 * The transfer tax (overdrachtsbelasting) on a price, in percent: the investor rate on a home that
 * is let out, nothing for a starter up to the cap, the owner-occupier rate otherwise.
 *
 * @param {number} price
 * @param {ReturnType<typeof settingsOf>} nl
 * @returns {number}
 */
function transferTaxPct(price, nl) {
  if (!nl.ownerOccupied) return nl.investorTransferTaxPct;
  if (nl.starter && price <= nl.starterPriceCap) return 0;
  return nl.transferTaxPct;
}

/**
 * The kosten koper: transfer tax, the fixed fees, and the NHG fee on purchases up to its limit.
 * The NHG fee is taken on the price, which is what is borrowed when the home is financed in full
 * and the costs are paid from savings - the only way a Dutch bank lends.
 *
 * @param {number} price
 * @param {Object} financing
 * @returns {import('./index.js').ClosingCosts}
 */
function closingCosts(price, financing) {
  const p = Math.max(0, num(price));
  const nl = settingsOf(financing);
  const taxPct = transferTaxPct(p, nl);
  const transferTax = p * toFraction(taxPct);
  const nhgFee = nl.nhg && p <= nl.nhgLimit ? p * toFraction(nl.nhgFeePct) : 0;
  const items = [
    { key: 'transferTax', amount: transferTax },
    { key: 'notary', amount: nl.notaryFee },
    { key: 'valuation', amount: nl.valuationFee },
    { key: 'advice', amount: nl.adviceFee },
    { key: 'buyerAgent', amount: nl.buyerAgentFee },
    { key: 'nhgFee', amount: nhgFee },
  ];
  const total = items.reduce((sum, item) => sum + item.amount, 0);
  return {
    country: 'nl',
    transferTax,
    transferTaxPct: taxPct,
    notary: nl.notaryFee,
    valuation: nl.valuationFee,
    advice: nl.adviceFee,
    buyerAgent: nl.buyerAgentFee,
    nhgFee,
    items,
    total,
    totalPct: p > 0 ? (total / p) * 100 : 0,
  };
}

/**
 * The monthly instalment of an annuity repaid in full over `termYears`, rounded up to the cent as a
 * bank quotes it. Rounded to the nearest, floating-point dust left a few millicents owing after the
 * last month and stretched a 30-year term by one.
 *
 * @param {number} loanAmount
 * @param {number} annualRate Percent.
 * @param {number} termYears
 * @returns {number}
 */
function annuityInstalment(loanAmount, annualRate, termYears) {
  const loan = Math.max(0, num(loanAmount));
  const months = Math.max(1, Math.round(num(termYears) * 12));
  const monthlyRate = toFraction(annualRate) / 12;
  const exact = monthlyRate <= 0 ? loan / months : (loan * monthlyRate) / (1 - (1 + monthlyRate) ** -months);
  return Math.ceil(exact * 100) / 100;
}

/**
 * The monthly tax saving of the mortgage interest deduction (hypotheekrenteaftrek), first month.
 *
 * The interest times the deduction rate, less the same rate on the eigenwoningforfait - a notional
 * income of a share of the home's WOZ value, taken here as the price. It shrinks as the loan is
 * repaid; the first month is what a bank and the household plan with. Below zero it is clamped: the
 * forfait is then offset, not taxed. A home bought to let out has no deduction at all.
 *
 * @param {number} loanAmount
 * @param {number} annualRate Percent.
 * @param {number} price
 * @param {ReturnType<typeof settingsOf>} nl
 * @returns {number}
 */
function deduction(loanAmount, annualRate, price, nl) {
  if (!nl.ownerOccupied) return 0;
  const interest = (Math.max(0, num(loanAmount)) * toFraction(annualRate)) / 12;
  const forfait = (Math.max(0, num(price)) * toFraction(nl.eigenwoningforfaitPct)) / 12;
  return Math.max(0, toFraction(nl.deductionRatePct) * (interest - forfait));
}

/**
 * What a price costs each month after the deduction, on the 30-year annuity - the forward
 * calculation the inverse searches. A typed instalment is left out: it is the same at every price,
 * so it says nothing about which price a budget carries.
 *
 * @param {number} price
 * @param {number} annualRate
 * @param {number} equity
 * @param {Object} financing
 * @returns {number}
 */
function netMonthlyAt(price, annualRate, equity, financing) {
  const nl = settingsOf(financing);
  const loan = Math.max(0, price + closingCosts(price, financing).total - equity);
  return Math.max(0, annuityInstalment(loan, annualRate, nl.termYears) - deduction(loan, annualRate, price, nl));
}

/** Search steps per price band: enough to pin a price to well under a cent. */
const SEARCH_STEPS = 64;

/** No search looks past this price. A budget that carries more than this carries any home. */
const PRICE_CEILING = 1e9;

/**
 * The highest price whose monthly cost after the deduction fits a budget.
 *
 * The costs step at the starter cap (the transfer tax starts) and at the NHG limit (the NHG fee
 * stops), so the monthly cost is not monotonic across those two prices - just above the NHG limit
 * can be cheaper than just below it. Between them it is, so each band is searched on its own with
 * the forward calculation and the highest price any band carries wins.
 *
 * @param {number} rate The net monthly amount available.
 * @param {import('../../../types/finance.js').RateScenario} scenario
 * @param {number} equity
 * @param {Object} financing
 * @returns {number}
 */
function priceForMonthlyRate(rate, scenario, equity, financing) {
  if (!(rate > 0)) return 0;
  const nl = settingsOf(financing);
  const cost = (price) => netMonthlyAt(price, scenario.annualRate, equity, financing);
  const steps = [];
  if (nl.starter && nl.ownerOccupied) steps.push(nl.starterPriceCap);
  if (nl.nhg) steps.push(nl.nhgLimit);
  const edges = [0, ...[...new Set(steps)].sort((a, b) => a - b), PRICE_CEILING];

  let best = 0;
  for (let i = 0; i + 1 < edges.length; i++) {
    // Each band is (lower, upper]: the caps and the limit count as "up to and including".
    const lower = i === 0 ? 0 : edges[i] + 0.01;
    const upper = edges[i + 1];
    if (cost(lower) > rate) continue;
    if (cost(upper) <= rate) {
      best = Math.max(best, upper);
      continue;
    }
    let low = lower;
    let high = upper;
    for (let step = 0; step < SEARCH_STEPS; step++) {
      const middle = (low + high) / 2;
      if (cost(middle) <= rate) low = middle;
      else high = middle;
    }
    best = Math.max(best, low);
  }
  return best >= PRICE_CEILING ? PRICE_CEILING : best;
}

/** @type {import('./index.js').PurchaseRules} */
export const DUTCH_RULES = Object.freeze({
  country: 'nl',
  closingCosts,
  instalment: (loanAmount, scenario, financing) =>
    annuityInstalment(loanAmount, scenario.annualRate, settingsOf(financing).termYears),
  taxBenefit: (loanAmount, scenario, price, financing) =>
    deduction(loanAmount, scenario.annualRate, price, settingsOf(financing)),
  termYears: (financing) => settingsOf(financing).termYears,
  // Banks lend at most the value of the home, so the kosten koper have to come from savings.
  exceedsMaxLoan: (loanAmount, price, financing) =>
    price > 0 && loanAmount > price * toFraction(settingsOf(financing).maxLoanToValuePct) + 0.5,
  priceForMonthlyRate,
  // Every Dutch figure has a working default, so nothing is left unanswered.
  isFinancingComplete: () => true,
  rentSurcharge: (renting) => surchargeOf(renting?.nlSurchargePct, DEFAULT_NL_RENT_SURCHARGE_PCT),
  rentSurchargeField: 'nlSurchargePct',
  settings: settingsOf,
});
