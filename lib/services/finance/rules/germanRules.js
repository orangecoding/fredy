/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * The German purchase rules: Kaufnebenkosten by Bundesland and an Annuitätendarlehen defined by
 * its Sollzins and Tilgung.
 *
 * One of the two adapters behind the purchase rules interface (see `index.js`). Everything the
 * calculation does differently per country lives in an adapter, so `financing.js` and
 * `affordability.js` never ask which country they are calculating for.
 */

import {
  DEFAULT_MAKLER_PCT,
  DEFAULT_NEBENKOSTEN_PCT,
  DEFAULT_NOTARY_PCT,
  GRUNDERWERBSTEUER,
  num,
  toFraction,
} from '../constants.js';

/**
 * The Grunderwerbsteuer rate to apply. An explicit override always wins, so a stale entry in the
 * built-in table never stands between the user and a correct result.
 *
 * @param {string} bundesland Two-letter code, e.g. 'NW'.
 * @param {number} [override] Explicit rate in percent.
 * @returns {number} Rate in percent.
 */
export function grunderwerbsteuerPct(bundesland, override) {
  if (override != null && Number.isFinite(Number(override))) {
    return Number(override);
  }
  return GRUNDERWERBSTEUER[bundesland] ?? 0;
}

/**
 * The percentages that make up the Kaufnebenkosten, as the user set them or as they default.
 *
 * @param {Object} financing The financing half of a profile.
 * @returns {{bundesland: string|null, grunderwerbsteuerPct: number, notaryPct: number, maklerPct: number}}
 */
function settingsOf(financing = {}) {
  return {
    bundesland: financing.bundesland ?? null,
    grunderwerbsteuerPct: grunderwerbsteuerPct(financing.bundesland, financing.grunderwerbsteuerPct),
    notaryPct: num(financing.notaryPct, DEFAULT_NOTARY_PCT),
    maklerPct: num(financing.maklerPct, DEFAULT_MAKLER_PCT),
  };
}

/**
 * The Kaufnebenkosten of a German purchase. On a 400.000 EUR house in NRW they add roughly
 * 46.000 EUR, which is why a calculation without them is wrong by 10-15 %.
 *
 * @param {number} price
 * @param {Object} financing
 * @returns {import('./index.js').ClosingCosts & {grunderwerbsteuer: number, notar: number, makler: number}}
 */
function closingCosts(price, financing) {
  const p = Math.max(0, num(price));
  const settings = settingsOf(financing);
  const grunderwerbsteuer = p * toFraction(settings.grunderwerbsteuerPct);
  const notar = p * toFraction(settings.notaryPct);
  const makler = p * toFraction(settings.maklerPct);
  return {
    country: 'de',
    grunderwerbsteuer,
    notar,
    makler,
    items: [
      { key: 'grunderwerbsteuer', amount: grunderwerbsteuer },
      { key: 'notar', amount: notar },
      { key: 'makler', amount: makler },
    ],
    total: grunderwerbsteuer + notar + makler,
    totalPct: settings.grunderwerbsteuerPct + settings.notaryPct + settings.maklerPct,
  };
}

/**
 * The highest price a monthly rate carries.
 *
 * `payment = loan * (Sollzins + Tilgung) / 12` and `loan = price * (1 + costShare) - equity`, both
 * linear in price, so the inverse is closed-form and cannot disagree with the forward calculation.
 * A typed instalment is ignored here, as it is the same at every price and so says nothing about
 * which price it carries.
 *
 * @param {number} rate
 * @param {import('../../../types/finance.js').RateScenario} scenario
 * @param {number} equity
 * @param {Object} financing
 * @returns {number}
 */
function priceForMonthlyRate(rate, scenario, equity, financing) {
  const share = toFraction(scenario.annualRate) + toFraction(scenario.tilgung);
  if (share <= 0 || rate <= 0) return 0;
  const loan = (rate * 12) / share;
  const costShare = closingCosts(100, financing).total / 100;
  return Math.max(0, (loan + equity) / (1 + costShare));
}

/** @type {import('./index.js').PurchaseRules} */
export const GERMAN_RULES = Object.freeze({
  country: 'de',
  closingCosts,
  // A German loan is set by its Tilgung, so the schedule derives the instalment from it.
  instalment: () => null,
  // No deduction for a home the owner lives in.
  taxBenefit: () => 0,
  termYears: () => null,
  // Banks finance part of the Kaufnebenkosten too; there is no hard cap to warn about.
  exceedsMaxLoan: () => false,
  priceForMonthlyRate,
  isFinancingComplete: (financing) =>
    financing?.bundesland != null &&
    (financing.bundesland in GRUNDERWERBSTEUER || Number.isFinite(Number(financing.grunderwerbsteuerPct))),
  rentSurcharge: (renting) => surchargeOf(renting?.nebenkostenPct, DEFAULT_NEBENKOSTEN_PCT),
  rentSurchargeField: 'nebenkostenPct',
  settings: settingsOf,
});

/**
 * A surcharge percentage the user may have left blank.
 *
 * "Not given" has to be told apart from "given as zero" before the value is coerced: `Number(null)`
 * and `Number('')` are both a finite 0, and reading a blank field as 0 % would judge every rental on
 * its base rent alone.
 *
 * @param {unknown} stored
 * @param {number} fallback
 * @returns {number} Percent.
 */
export function surchargeOf(stored, fallback) {
  if (stored == null || stored === '') return fallback;
  return Math.max(0, num(stored, fallback));
}
