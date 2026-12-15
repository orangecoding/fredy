/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * Which purchase rules judge a listing: those of the country its provider searches.
 *
 * A German listing is judged with Kaufnebenkosten and a Dutch one with kosten koper, whatever the
 * user is looking at: the verdict chip, the affordability filter, the listing's finance card and
 * the MCP `calculate_financing` answer for a listing all take the rules from here. The finance
 * profile's own `rulesCountry` only decides the calculator, which models a purchase with no
 * listing behind it.
 *
 * Decided per provider rather than per advert. The affordability filter is a SQL price range and
 * can only tell providers apart, so a per-advert answer (a provider serving two countries whose
 * advert says which) would let the chip on a row disagree with the filter that returned it. Every
 * provider whose declared countries all share one set of rules gets that set; any other provider,
 * and an unknown one, gets the German rules, which is what every listing was judged with before
 * the rules depended on a country.
 */

import { getCountriesByProvider, getProviderIdsForUser } from '../providers/providerCountries.js';
import { FINANCE_RULE_COUNTRIES, GERMAN_RULES, rulesFor } from './rules/index.js';

/**
 * The rules a set of countries shares, or the German ones when they do not share one.
 *
 * @param {string[]|null|undefined} countries
 * @returns {import('./rules/index.js').PurchaseRules}
 */
export function rulesForCountries(countries) {
  const sets = new Set((countries ?? []).map((country) => rulesFor(country)));
  return sets.size === 1 ? [...sets][0] : GERMAN_RULES;
}

/**
 * @typedef {Object} ListingRules
 * @property {(listing: {provider?: string|null}|null|undefined) => import('./rules/index.js').PurchaseRules} rulesOf
 *   The rules that judge a listing.
 * @property {(country: string) => string[]} providersFor The providers whose listings a country's
 *   rules judge. For the German rules this is every provider not listed for another country, so
 *   callers express it as "not in" the other countries' lists.
 * @property {string[]} countries The countries with rules of their own, German first.
 */

/**
 * Resolve the rules of every provider once, for a caller that judges many listings.
 *
 * @returns {Promise<ListingRules>}
 */
export async function listingRules() {
  const byProvider = new Map();
  for (const [id, countries] of await getCountriesByProvider()) {
    byProvider.set(id, rulesForCountries(countries));
  }
  return {
    rulesOf: (listing) => byProvider.get(listing?.provider) ?? GERMAN_RULES,
    providersFor: (country) => [...byProvider].filter(([, rules]) => rules.country === country).map(([id]) => id),
    countries: [...FINANCE_RULE_COUNTRIES],
  };
}

/**
 * The countries whose rules judge a user's listings: those of the providers across their jobs, in
 * the order the rules are listed. A user with no jobs gets the German rules' country, which is what
 * a listing with no provider is judged with.
 *
 * @param {string|null|undefined} userId
 * @returns {Promise<string[]>}
 */
export async function ruleCountriesForUser(userId) {
  const { rulesOf, countries } = await listingRules();
  const used = new Set(
    [...(userId == null ? [] : await getProviderIdsForUser(userId))].map((provider) => rulesOf({ provider }).country),
  );
  const ordered = countries.filter((country) => used.has(country));
  return ordered.length > 0 ? ordered : [GERMAN_RULES.country];
}

/**
 * The rules one listing is judged with.
 *
 * @param {{provider?: string|null}|null|undefined} listing
 * @returns {Promise<import('./rules/index.js').PurchaseRules>}
 */
export async function rulesForListing(listing) {
  return (await listingRules()).rulesOf(listing);
}
