/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * The purchase rules interface: everything the finance calculation does differently per country.
 *
 * Two adapters sit behind it, German and Dutch. The calculation (`financing.js`, `affordability.js`)
 * is handed one and never asks which country it is calculating for, so a country's rules - its
 * purchase costs, how its mortgage is shaped, its tax deduction, and the inverse that turns a
 * budget back into a price - change in one file.
 *
 * Which adapter applies is the user's `country` setting, read once where a request starts
 * ({@link financeContextOf}) and passed in from there. It is never written into the finance profile.
 */

import { DUTCH_RULES } from './dutchRules.js';
import { GERMAN_RULES } from './germanRules.js';

/**
 * @typedef {Object} ClosingCosts
 * @property {'de'|'nl'} country Whose rules produced them.
 * @property {Array<{key: string, amount: number}>} items Every cost, for a reader that draws them
 *   without knowing the country's names for them.
 * @property {number} total
 * @property {number} totalPct The total as a share of the price, in percent.
 */

/**
 * @typedef {Object} PurchaseRules
 * @property {'de'|'nl'} country
 * @property {(price: number, financing: Object) => ClosingCosts} closingCosts
 * @property {(loanAmount: number, scenario: Object, financing: Object) => number|null} instalment The
 *   instalment the loan's shape sets, or null when it follows from the scenario's Tilgung. A typed
 *   instalment overrides either; the caller applies that.
 * @property {(loanAmount: number, scenario: Object, price: number, financing: Object) => number} taxBenefit
 *   Monthly tax saving on the mortgage, taken off the instalment for every verdict.
 * @property {(financing: Object) => number|null} termYears The fixed term the loan is repaid in, or null.
 * @property {(loanAmount: number, price: number, financing: Object) => boolean} exceedsMaxLoan Whether
 *   the loan is more than a bank lends on the price.
 * @property {(rate: number, scenario: Object, equity: number, financing: Object) => number} priceForMonthlyRate
 *   The highest price whose monthly cost, after any deduction, fits the rate.
 * @property {(financing: Object) => boolean} isFinancingComplete Whether the purchase half holds
 *   everything these rules cannot default.
 * @property {(renting: Object|undefined) => number} rentSurcharge Percent added to a quoted rent.
 * @property {string} rentSurchargeField The key of `profile.renting` the surcharge is stored under.
 * @property {(financing: Object) => Object} settings The figures in effect, defaults filled in, for
 *   display.
 */

const RULES = Object.freeze({ de: GERMAN_RULES, nl: DUTCH_RULES });

/** The countries with rules of their own. Every other country is calculated with the German ones. */
export const FINANCE_RULE_COUNTRIES = Object.freeze(Object.keys(RULES));

/**
 * The purchase rules for a country code.
 *
 * @param {unknown} country The user's `country` setting.
 * @returns {PurchaseRules} The Dutch rules for `nl`, the German ones for everything else, including
 *   nothing - which is what the calculator applied everywhere before countries existed.
 */
export function rulesFor(country) {
  return RULES[country] ?? GERMAN_RULES;
}

/**
 * The stored finance profile and the rules to apply it with, from a user's settings row.
 *
 * The one place a request turns the `country` setting into rules, so no reader can forget it.
 *
 * @param {{finance_profile?: Object|null, country?: string|null}|null|undefined} settings
 * @returns {{profile: Object|null, rules: PurchaseRules}}
 */
export function financeContextOf(settings) {
  const profile = settings?.finance_profile;
  return {
    profile: profile != null && typeof profile === 'object' ? profile : null,
    rules: rulesFor(settings?.country),
  };
}

export { DUTCH_RULES, GERMAN_RULES };
