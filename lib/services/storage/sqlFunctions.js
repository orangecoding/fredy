/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { compileExcludedLocations, matchesExcludedLocation } from '../../utils/excludedLocations.js';

/**
 * The SQL name of {@link addressHasPlace}, as the listing filters write it into their WHERE clause.
 * @type {string}
 */
export const ADDRESS_HAS_PLACE = 'fredy_address_has_place';

/**
 * The SQL name of {@link textContainsCi}, as `containsCi` in sqlDialect.js writes it for SQLite.
 * @type {string}
 */
export const CONTAINS_CI = 'fredy_contains_ci';

/** How many compiled places are kept. A page asks for a handful, so this only bounds hand-made URLs. */
const MATCHER_CACHE_SIZE = 100;

/** @type {Map<string, RegExp[]>} */
const matcherCache = new Map();

/**
 * @param {string} place
 * @returns {RegExp[]}
 */
function matchersFor(place) {
  let matchers = matcherCache.get(place);
  if (matchers == null) {
    matchers = compileExcludedLocations([place]);
    if (matcherCache.size >= MATCHER_CACHE_SIZE) {
      matcherCache.delete(matcherCache.keys().next().value);
    }
    matcherCache.set(place, matchers);
  }
  return matchers;
}

/**
 * Whether a listing's address names a place, by the rule a job's excluded locations use: the place
 * as a whole word, ignoring case, so "Bilk" does not match "Unterbilk".
 *
 * A SQL function rather than `LIKE`, because the overview filters, pages and bulk deletes in SQL,
 * and SQLite can do neither the word boundary nor case folding beyond ASCII. One rule for both
 * places means a town a job excludes and a town the overview filters by are the same town.
 *
 * @param {string|null} address
 * @param {string|null} place
 * @returns {0|1} A number, since SQLite functions cannot return booleans.
 */
export function addressHasPlace(address, place) {
  if (typeof place !== 'string') return 0;
  return matchesExcludedLocation(address, matchersFor(place)) ? 1 : 0;
}

/**
 * Whether a text contains another one, ignoring the case and composed/decomposed spelling of all
 * letters. SQLite's own LIKE and lower() fold ASCII only.
 *
 * @param {string|null} text
 * @param {string|null} search
 * @returns {0|1} A number, since SQLite functions cannot return booleans.
 */
export function textContainsCi(text, search) {
  if (typeof text !== 'string' || typeof search !== 'string') return 0;
  return text.normalize('NFC').toLowerCase().includes(search.normalize('NFC').toLowerCase()) ? 1 : 0;
}

/**
 * Make Fredy's own SQL functions available on a connection. Called once when it is opened.
 *
 * @param {import('better-sqlite3').Database} db
 * @returns {void}
 */
export function registerSqlFunctions(db) {
  db.function(ADDRESS_HAS_PLACE, { deterministic: true }, addressHasPlace);
  db.function(CONTAINS_CI, { deterministic: true }, textContainsCi);
}
