/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { useMemo } from 'react';
import { useSelector } from '../services/state/store.js';
import { DEFAULT_COUNTRIES } from '../components/map/countryBounds.js';

/**
 * Which countries the maps should cover.
 *
 * Costs no request. `/api/jobs/provider` answers with each provider's `metaInformation` verbatim, so
 * the optional `countries` declaration arrives in the store's `provider` slice on its own, and both
 * that slice and the user's jobs are loaded at boot in `App.jsx`.
 */

/**
 * Fold a set of provider ids into the countries they serve between them.
 *
 * @param {Array<{id: string, countries?: string[]}>} providers - The `provider` store slice.
 * @param {Iterable<string>} providerIds - Ids to resolve.
 * @returns {string[]} Sorted alpha-2 codes, falling back to the default when nothing resolves.
 */
function countriesOf(providers, providerIds) {
  const byId = new Map((providers ?? []).map((provider) => [provider?.id, provider]));
  const codes = new Set();

  for (const id of providerIds) {
    // An id matching no provider contributes nothing: it is a job pointing at a provider that has
    // since been removed. Every provider that does exist declares its countries; the fallback below
    // only covers a malformed declaration, the same way the server's resolver does.
    if (!byId.has(id)) continue;
    const declared = byId.get(id)?.countries;
    for (const code of Array.isArray(declared) && declared.length > 0 ? declared : DEFAULT_COUNTRIES) {
      if (typeof code === 'string') {
        codes.add(code.toLowerCase());
      }
    }
  }

  return codes.size === 0 ? [...DEFAULT_COUNTRIES] : [...codes].sort();
}

/**
 * The countries served by a given set of providers.
 *
 * For the job form, which knows exactly which providers are ticked right now.
 *
 * @param {Array<{id: string}>} [providerData] - The job's configured providers, `{id, url}` each.
 * @returns {string[]} Alpha-2 codes.
 */
export function useCountriesForProviders(providerData) {
  const providers = useSelector((state) => state.provider);
  const ids = (providerData ?? []).map((entry) => entry?.id).filter((id) => typeof id === 'string');
  // Joined rather than passed as an array, so a re-render handing over an equal-but-new array does
  // not produce a new result and, through it, a needless `setMaxBounds` on the live map.
  const key = ids.join(',');

  return useMemo(() => countriesOf(providers, key.length > 0 ? key.split(',') : []), [providers, key]);
}

/**
 * The countries in scope for the whole account.
 *
 * For the maps with no provider in hand - the listings map and the listing detail - where the
 * closest available answer to "where does this user search?" is the union over every provider
 * configured across their jobs. Same rule the server applies to home addresses.
 *
 * @returns {string[]} Alpha-2 codes.
 */
export function useProviderCountries() {
  const providers = useSelector((state) => state.provider);
  const jobs = useSelector((state) => state.jobsData.jobs);
  // The country the user said they are looking in (Settings → Preferences), the same addition the
  // server makes to address lookups. Without it the map could not be panned to a country no job
  // searches yet, and the address search beside it would not find anything there either.
  const ownCountry = useSelector((state) => state.userSettings?.settings?.country);

  return useMemo(() => {
    const ids = new Set();
    for (const job of jobs ?? []) {
      for (const entry of job?.provider ?? []) {
        if (typeof entry?.id === 'string') {
          ids.add(entry.id);
        }
      }
    }
    return withOwnCountry(ids.size > 0 ? countriesOf(providers, ids) : [], ownCountry);
  }, [providers, jobs, ownCountry]);
}

/**
 * The countries of the user's jobs with their own country added, sorted and without repeats.
 *
 * @param {string[]} fromJobs Empty when the user has no jobs.
 * @param {unknown} ownCountry The `country` setting, if any.
 * @returns {string[]} Never empty: no jobs and no setting is the default, as before.
 */
export function withOwnCountry(fromJobs, ownCountry) {
  const codes = new Set(fromJobs);
  if (typeof ownCountry === 'string' && /^[a-z]{2}$/.test(ownCountry)) {
    codes.add(ownCountry);
  }
  return codes.size === 0 ? [...DEFAULT_COUNTRIES] : [...codes].sort();
}

/**
 * The countries a user can say they are looking in: every country a provider declares it covers,
 * read off the provider list the app already holds. The server derives the same list from the same
 * declarations (`getProviderCountries`) and refuses anything else, so a provider for a new
 * country makes it selectable with no edit here.
 *
 * @param {Array<{countries?: string[]}>|null|undefined} providers
 * @returns {string[]}
 */
export function selectableCountries(providers) {
  const codes = new Set();
  for (const provider of providers ?? []) {
    for (const code of provider?.countries ?? []) {
      if (typeof code === 'string' && /^[a-z]{2}$/.test(code)) codes.add(code);
    }
  }
  return [...codes];
}
