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
 * Which adapter applies depends on what is being judged. A listing is judged with the rules of the
 * country its provider searches (`listingRules.js`). The calculator, which models a purchase with
 * no listing behind it, uses the rules the user picked on the finance page, stored in the finance
 * profile as `rulesCountry` ({@link financeContextOf}).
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
 * @param {unknown} country An ISO 3166-1 alpha-2 code.
 * @returns {PurchaseRules} The Dutch rules for `nl`, the German ones for everything else, including
 *   nothing - which is what the calculator applied everywhere before countries existed.
 */
export function rulesFor(country) {
  // Own keys only: the profile is stored as the user sent it, and `RULES.constructor` is Object.
  return typeof country === 'string' && Object.hasOwn(RULES, country) ? RULES[country] : GERMAN_RULES;
}

/**
 * The rules the calculator models a purchase with: the ones the user picked on the finance page.
 *
 * @param {{rulesCountry?: unknown}|null|undefined} profile A finance profile, stored or drafted.
 * @returns {PurchaseRules}
 */
export function calculatorRulesOf(profile) {
  return rulesFor(profile?.rulesCountry);
}

/**
 * The stored finance profile and the calculator's rules, from a user's settings row.
 *
 * Only for what has no listing behind it (the calculator, its ceilings). A listing is judged with
 * the rules of its own country, see `listingRules.js`.
 *
 * @param {{finance_profile?: Object|null}|null|undefined} settings
 * @returns {{profile: Object|null, rules: PurchaseRules}}
 */
export function financeContextOf(settings) {
  const stored = settings?.finance_profile;
  const profile = stored != null && typeof stored === 'object' ? stored : null;
  return { profile, rules: calculatorRulesOf(profile) };
}

export { DUTCH_RULES, GERMAN_RULES };
