/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { getProviders } from '../../utils.js';
import { getJobs } from '../storage/jobStorage.js';
import { getUserSettings } from '../storage/settingsStorage.js';
import { canAccessJob } from '../security/access.js';
import logger from '../logger.js';
import { countriesForListing, DEFAULT_COUNTRIES, normalizeCountries, unionCountries } from './countries.js';

/** An ISO 3166-1 alpha-2 code as the settings store it, lowercase. */
const ISO_ALPHA_2 = /^[a-z]{2}$/;

/**
 * Resolving "which countries is this geocode about?" from whatever the caller has in hand.
 *
 * Four rules, most specific first. A geocode with a *listing* behind it lets the provider narrow
 * the answer to that one listing's country, which is the only way a provider covering several
 * markets can be asked about one flat. One with only a provider behind it uses that provider's
 * declaration. One coming from the job form uses the providers ticked in the form. Everything else
 * - home addresses, the listings map, the listing detail - has no provider at all, and falls back
 * to the union across the user's jobs.
 */

/**
 * `metaInformation` of every loaded provider, by id.
 *
 * @returns {Promise<Map<string, Object>>}
 */
async function metaById() {
  const providers = await getProviders();
  const map = new Map();
  for (const provider of providers ?? []) {
    const meta = provider?.metaInformation;
    if (typeof meta?.id === 'string' && meta.id.length > 0) {
      map.set(meta.id, meta);
    }
  }
  return map;
}

/**
 * The countries one provider serves.
 *
 * An id that matches no loaded provider answers with the default rather than nothing: the callers
 * are stored listings, and a listing may outlive the provider module that found it.
 *
 * The whole of what the provider serves, which for a provider covering several markets is wider
 * than any one of its listings. A caller holding a listing wants {@link getCountriesForListing}.
 *
 * @param {string|null|undefined} providerId
 * @returns {Promise<string[]>}
 */
export async function getCountriesForProvider(providerId) {
  const meta = (await metaById()).get(providerId);
  return normalizeCountries(meta?.countries);
}

/**
 * The countries one listing could be in.
 *
 * The same question as {@link getCountriesForProvider} asked about a single row, and the answer
 * differs only for a provider that covers several markets and can tell them apart - see
 * `countriesForListing` in `countries.js` for why that matters and what a provider may narrow to.
 * Every caller that holds a listing should ask this one: a geocode, a coverage lookup and the cache
 * scope that pairs with them are all about one address, never about a provider's whole reach.
 *
 * @param {string|null|undefined} providerId The provider the listing was found by. Kept separate
 *   from the listing because the pipeline knows it before a listing has one stored on it.
 * @param {any} listing The listing being placed.
 * @returns {Promise<string[]>}
 */
export async function getCountriesForListing(providerId, listing) {
  return countriesForListing((await metaById()).get(providerId), listing);
}

/**
 * The countries several providers serve between them.
 *
 * @param {string[]|null|undefined} providerIds
 * @returns {Promise<string[]>}
 */
export async function getCountriesForProviderIds(providerIds) {
  if (!Array.isArray(providerIds) || providerIds.length === 0) {
    return [...DEFAULT_COUNTRIES];
  }

  const map = await metaById();
  const lists = [];
  for (const id of providerIds) {
    const meta = map.get(id);
    // An unknown id contributes nothing. Answering with the default for it would let one stale id
    // in a query parameter drag Germany into a union that has nothing to do with it.
    if (meta != null) {
      lists.push(normalizeCountries(meta.countries));
    }
  }
  return unionCountries(lists);
}

/**
 * Every country a shipped provider covers, from the providers' own `countries` declarations.
 *
 * This is the list a user may pick their own country from (Settings → Preferences): a country no
 * provider searches would add nothing a job could ever find there. Derived rather than kept by
 * hand, so a provider for a new country makes it selectable with no other edit.
 *
 * @returns {Promise<string[]>} Sorted ISO 3166-1 alpha-2 codes.
 */
export async function getProviderCountries() {
  const lists = [...(await metaById()).values()].map((meta) => normalizeCountries(meta.countries));
  return unionCountries(lists);
}

/**
 * Every shipped provider's declared countries, by provider id.
 *
 * For a caller that has to decide something per provider for many rows at once - which finance
 * rules judge a provider's listings - and must not resolve each row on its own.
 *
 * @returns {Promise<Map<string, string[]>>}
 */
export async function getCountriesByProvider() {
  const byProvider = new Map();
  for (const [id, meta] of await metaById()) {
    byProvider.set(id, normalizeCountries(meta.countries));
  }
  return byProvider;
}

/**
 * The countries in scope for a user, with no provider in hand.
 *
 * Home addresses have no provider behind them, and neither do the listings map or the listing
 * detail map. For those, "where does this user search?" is the closest available answer: the union
 * over every provider configured across the jobs they can see. Same job set as `GET /api/jobs`,
 * so the maps and the geocoder cannot disagree about it.
 *
 * The user's own `country` setting joins the union. Without it a user whose jobs all search
 * Germany - or who has no job yet - could not look up an address in the country they are moving
 * to, because nothing they had configured named it.
 *
 * @param {string|null|undefined} userId
 * @returns {Promise<string[]>}
 */
export async function getCountriesForUser(userId) {
  if (userId == null) {
    return [...DEFAULT_COUNTRIES];
  }

  const providerIds = await getProviderIdsForUser(userId);
  const fromJobs = providerIds.size > 0 ? await getCountriesForProviderIds([...providerIds]) : [];
  // The same check the UI applies to the setting, so the map's bounds and the address search beside
  // it can never be built from two different answers.
  const own = (await getUserSettings(userId))?.country;
  return unionCountries([fromJobs, typeof own === 'string' && ISO_ALPHA_2.test(own) ? [own] : []]);
}

/**
 * Every provider configured across the jobs a user can see, disabled jobs included. The same job
 * set as `GET /api/jobs`.
 *
 * @param {string} userId
 * @returns {Set<string>}
 */
export async function getProviderIdsForUser(userId) {
  const user = { id: userId };
  const providerIds = new Set();
  for (const job of await getJobs({ includeDisabled: true })) {
    if (!canAccessJob(user, job)) continue;
    for (const entry of job.provider ?? []) {
      if (typeof entry?.id === 'string' && entry.id.length > 0) {
        providerIds.add(entry.id);
      }
    }
  }
  return providerIds;
}

/**
 * Run a country resolution, and fall back to the default rather than letting it fail the caller.
 *
 * Resolving reads the provider modules and the job storage, neither of which the caller itself
 * needs - an address lookup wants suggestions, an address save wants to store its entries. If one
 * of them is having a bad day the user should get a Germany-scoped answer and a line in the log,
 * not a lost search suggestion or a lost save.
 *
 * @param {() => Promise<string[]>} resolve
 * @returns {Promise<string[]>} ISO 3166-1 alpha-2 codes.
 */
export async function resolveCountries(resolve) {
  try {
    return await resolve();
  } catch (error) {
    logger.error('Could not resolve the countries for an address, falling back to the default', error);
    return [...DEFAULT_COUNTRIES];
  }
}

/**
 * Every provider serving at least one of these countries.
 *
 * Only the geocode cache needs this. That cache matches stored coordinates by address text alone,
 * and a street name that exists in two countries would otherwise hand back the wrong one; scoping
 * the lookup to the providers of the countries being asked about is what stops it.
 *
 * @param {string[]|null|undefined} countries
 * @returns {Promise<string[]>} Provider ids.
 */
export async function getProviderIdsForCountries(countries) {
  const wanted = new Set(normalizeCountries(countries));
  const ids = [];
  for (const [id, meta] of await metaById()) {
    if (normalizeCountries(meta.countries).some((code) => wanted.has(code))) {
      ids.push(id);
    }
  }
  return ids;
}
