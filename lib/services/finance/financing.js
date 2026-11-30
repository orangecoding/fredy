/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { DEFAULT_RATE, DEFAULT_TILGUNG, DEFAULT_ZINSBINDUNG_YEARS, num, toFraction } from './constants.js';
import { buildSchedule } from './amortization.js';
import { GERMAN_RULES } from './rules/index.js';
import { grunderwerbsteuerPct } from './rules/germanRules.js';

export { grunderwerbsteuerPct };

/**
 * The purchase costs on a price under a country's rules: Kaufnebenkosten by default, kosten koper
 * under the Dutch rules.
 *
 * @param {number} purchasePrice
 * @param {Object} [params] The financing half of a profile.
 * @param {import('./rules/index.js').PurchaseRules} [rules]
 * @returns {import('./rules/index.js').ClosingCosts}
 */
export function closingCosts(purchasePrice, params = {}, rules = GERMAN_RULES) {
  return rules.closingCosts(purchasePrice, params);
}

/**
 * Normalize a rate scenario, filling in the defaults a bank would quote.
 *
 * @param {Partial<import('../../types/finance.js').RateScenario>} scenario
 * @param {number} index
 * @returns {import('../../types/finance.js').RateScenario}
 */
export function normalizeScenario(scenario = {}, index = 0) {
  const annualRate = num(scenario.annualRate, DEFAULT_RATE);
  return {
    id: scenario.id ?? `scenario-${index + 1}`,
    label: scenario.label ?? `${annualRate} %`,
    annualRate,
    tilgung: num(scenario.tilgung, DEFAULT_TILGUNG),
    fixedYears: num(scenario.fixedYears, DEFAULT_ZINSBINDUNG_YEARS),
    // An explicit instalment overrides the Tilgung. The two are the same quantity seen from
    // different ends, so only one of them can be the source of truth at a time.
    monthlyPayment: scenario.monthlyPayment == null ? null : Math.max(0, num(scenario.monthlyPayment)),
    sondertilgungPerYear: Math.max(0, num(scenario.sondertilgungPerYear)),
  };
}

/**
 * The Tilgung that a given monthly instalment amounts to.
 *
 * Inverse of {@link annuity}. Lets the UI offer both fields and keep them in step: type a
 * Tilgung and the instalment follows, type an instalment and the Tilgung follows.
 *
 * @param {number} loanAmount
 * @param {number} annualRate Sollzins in percent.
 * @param {number} monthlyPayment
 * @returns {number} Tilgung in percent per year; 0 when the instalment only covers interest.
 */
export function tilgungFromPayment(loanAmount, annualRate, monthlyPayment) {
  const loan = num(loanAmount);
  if (loan <= 0) {
    return 0;
  }
  const tilgungFraction = (num(monthlyPayment) * 12) / loan - toFraction(annualRate);
  return Math.max(0, Math.round(tilgungFraction * 100 * 100) / 100);
}

/**
 * Size the loan and simulate every interest scenario against it.
 *
 * @param {import('../../types/finance.js').FinancingParams} params
 * @param {Object} [options]
 * @param {number} [options.extraPayment] Additional monthly payment (e.g. freed consumer-debt budget).
 * @param {number} [options.extraFromMonth] Month at which `extraPayment` starts.
 * @param {import('./rules/index.js').PurchaseRules} [options.rules] The country's purchase rules.
 * @returns {import('../../types/finance.js').FinancingResult}
 */
export function calculateFinancing(params = {}, options = {}) {
  const rules = options.rules ?? GERMAN_RULES;
  const purchasePrice = Math.max(0, num(params.purchasePrice));
  const equity = Math.max(0, num(params.equity));
  const costs = rules.closingCosts(purchasePrice, params);
  const totalCost = purchasePrice + costs.total;
  const loanAmount = Math.max(0, totalCost - equity);

  const rawScenarios = Array.isArray(params.scenarios) && params.scenarios.length > 0 ? params.scenarios : [{}];

  const scenarios = rawScenarios.map((raw, index) => {
    const scenario = normalizeScenario(raw, index);
    // A typed instalment wins. Otherwise the rules shape the loan: by its Tilgung (null here, the
    // schedule derives the instalment) or by a fixed term.
    const payment = scenario.monthlyPayment ?? rules.instalment(loanAmount, scenario, params);
    const schedule = buildSchedule({
      principal: loanAmount,
      annualRate: scenario.annualRate,
      initialTilgung: scenario.tilgung,
      monthlyPayment: payment,
      fixedYears: scenario.fixedYears,
      sondertilgungPerYear: scenario.sondertilgungPerYear,
      extraPayment: options.extraPayment,
      extraFromMonth: options.extraFromMonth,
    });
    const taxBenefit = rules.taxBenefit(loanAmount, scenario, purchasePrice, params);
    return {
      ...scenario,
      schedule,
      monthlyPayment: schedule.monthlyPayment,
      // What the household is left paying each month: the instalment less any tax deduction the
      // rules grant. Every affordability verdict reads this one.
      taxBenefit,
      netMonthlyPayment: Math.max(0, schedule.monthlyPayment - taxBenefit),
      termYears: rules.termYears(params),
      // Whichever field the user did not set is reported back, so the form can show both.
      tilgung:
        payment != null
          ? tilgungFromPayment(loanAmount, scenario.annualRate, schedule.monthlyPayment)
          : scenario.tilgung,
      payoffMonths: schedule.payoffMonths,
      totalInterest: schedule.totalInterest,
      restschuld: schedule.restschuld,
      neverPaysOff: schedule.neverPaysOff,
    };
  });

  return {
    country: rules.country,
    // The figures the rules calculated with, defaults filled in, so a form can show what is in
    // effect without restating the defaults.
    settings: rules.settings(params),
    purchasePrice,
    equity,
    closingCosts: costs,
    // More borrowed than a bank lends on the price (under the Dutch rules: the purchase costs are
    // not financed). A warning rather than a refusal; the calculation still runs.
    exceedsMaxLoanToValue: rules.exceedsMaxLoan(loanAmount, purchasePrice, params),
    totalCost,
    loanAmount,
    // Share of the total cost covered from own funds. Banks start asking questions below ~20 %.
    equityRatio: totalCost > 0 ? equity / totalCost : 0,
    scenarios,
    primary: scenarios[0],
  };
}
