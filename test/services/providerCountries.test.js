/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  countriesForListing,
  normalizeCountries,
  unionCountries,
  DEFAULT_COUNTRIES,
} from '../../lib/services/providers/countries.js';

/**
 * Resolving which countries a geocode is about.
 *
 * The whole design rests on the default: `countries` is optional on `metaInformation`, absent means
 * Germany, and that is why not one provider file had to change and no existing installation moved.
 * Every case below is either that default holding, or something explicitly overriding it.
 */
const root = (await import('node:path')).resolve('.');
const modulePath = root + '/lib/services/providers/providerCountries.js';

/**
 * @param {string} id
 * @param {string[]} [countries]
 * @param {(listing: any) => any} [countryOf] How the provider narrows those countries to one listing.
 * @returns {Object}
 */
const provider = (id, countries, countryOf) => ({
  metaInformation: {
    id,
    ...(countries == null ? {} : { countries }),
    ...(countryOf == null ? {} : { countryOf }),
  },
});

/** Which market each of the fake three-country provider's adverts is on, by the host it links to. */
const BY_HOST = { 'flats.es': 'es', 'flats.it': 'it', 'flats.pt': 'pt' };

/**
 * A provider covering three markets that can tell them apart, which is idealista's shape.
 *
 * @param {(listing: any) => any} [countryOf] Overridden by the tests that ask what happens when a
 *   provider answers something it should not.
 * @returns {Object}
 */
const iberian = (countryOf = (listing) => BY_HOST[new URL(listing.link).hostname] ?? null) =>
  provider('threemarkets', ['es', 'it', 'pt'], countryOf);

/** @type {any} */
let providers;
/** @type {any[]} */
let jobs;
/** @type {any} */
/** The settings row per user id, for the user's own `country` setting. */
let userSettings;
let module_;

beforeEach(async () => {
  vi.resetModules();
  providers = [
    provider('immowelt'),
    provider('swissportal', ['ch']),
    provider('benelux', ['nl', 'be', 'lu']),
    iberian(),
  ];
  jobs = [];
  userSettings = {};

  vi.doMock(root + '/lib/utils.js', () => ({ getProviders: async () => providers }));
  vi.doMock(root + '/lib/services/storage/jobStorage.js', () => ({ getJobs: () => jobs }));
  vi.doMock(root + '/lib/services/storage/settingsStorage.js', () => ({
    getUserSettings: (userId) => userSettings[userId] ?? null,
  }));

  module_ = await import(modulePath);
});

describe('reading a countries declaration', () => {
  it('means Germany when there is none', () => {
    expect(normalizeCountries(undefined)).toEqual(['de']);
    expect(normalizeCountries(null)).toEqual(['de']);
  });

  it('lowercases what it is given', () => {
    expect(normalizeCountries(['DE', 'Fr'])).toEqual(['de', 'fr']);
  });

  it('drops anything that is not an alpha-2 code', () => {
    expect(normalizeCountries(['ch', 'germany', 'x', 42, null, ''])).toEqual(['ch']);
  });

  // A provider file is written by whoever contributes it. A typo in this field must not be able to
  // stop Fredy from starting, which is why nothing here throws; the build-time guard that a typo
  // does not go unnoticed is in test/provider/providerMetaInformation.test.js.
  it('falls back to Germany when nothing usable survives', () => {
    expect(normalizeCountries(['nonsense'])).toEqual(['de']);
    expect(normalizeCountries([])).toEqual(['de']);
    expect(normalizeCountries('de')).toEqual(['de']);
  });

  it('deduplicates and sorts, so equivalent declarations produce one request', () => {
    expect(normalizeCountries(['fr', 'DE', 'fr'])).toEqual(['de', 'fr']);
    expect(unionCountries([['fr'], ['de', 'fr']])).toEqual(['de', 'fr']);
  });

  it('leaves the exported default alone', () => {
    normalizeCountries(['fr']).push('xx');
    expect([...DEFAULT_COUNTRIES]).toEqual(['de']);
  });
});

describe('the countries of one provider', () => {
  it('is Germany for a provider that declares nothing', async () => {
    await expect(module_.getCountriesForProvider('immowelt')).resolves.toEqual(['de']);
  });

  it('is what it declared otherwise', async () => {
    await expect(module_.getCountriesForProvider('swissportal')).resolves.toEqual(['ch']);
  });

  // A listing outlives the provider that found it: the module can be deleted from lib/provider while
  // its rows are still in the database waiting for the geocoding sweep.
  it('is Germany for a provider that no longer exists', async () => {
    await expect(module_.getCountriesForProvider('deleted-last-year')).resolves.toEqual(['de']);
  });
});

describe('the countries of several providers', () => {
  it('unions them', async () => {
    await expect(module_.getCountriesForProviderIds(['swissportal', 'benelux'])).resolves.toEqual([
      'be',
      'ch',
      'lu',
      'nl',
    ]);
  });

  it('folds an undeclared provider in as Germany', async () => {
    await expect(module_.getCountriesForProviderIds(['immowelt', 'swissportal'])).resolves.toEqual(['ch', 'de']);
  });

  // Otherwise one stale id in a query parameter would drag Germany into a union it has nothing to
  // do with, and the map would open wider than the job it belongs to.
  it('lets an unknown id contribute nothing', async () => {
    await expect(module_.getCountriesForProviderIds(['swissportal', 'ghost'])).resolves.toEqual(['ch']);
  });

  it('answers with the default when given nothing at all', async () => {
    await expect(module_.getCountriesForProviderIds([])).resolves.toEqual(['de']);
    await expect(module_.getCountriesForProviderIds(null)).resolves.toEqual(['de']);
  });
});

describe('the countries the providers cover', () => {
  // What a user may pick as their own country, so a provider for a new country makes it selectable.
  it('is the union of every provider declaration, Germany for one that declares nothing', async () => {
    await expect(module_.getProviderCountries()).resolves.toEqual(['be', 'ch', 'de', 'es', 'it', 'lu', 'nl', 'pt']);
  });
});

describe('the countries in scope for a user', () => {
  it('unions every provider across their jobs', async () => {
    jobs = [
      { userId: 'u1', provider: [{ id: 'immowelt' }] },
      { userId: 'u1', provider: [{ id: 'swissportal' }] },
    ];

    await expect(module_.getCountriesForUser('u1')).resolves.toEqual(['ch', 'de']);
  });

  it('ignores the jobs of other users', async () => {
    jobs = [
      { userId: 'u1', provider: [{ id: 'immowelt' }] },
      { userId: 'u2', provider: [{ id: 'swissportal' }] },
    ];

    await expect(module_.getCountriesForUser('u1')).resolves.toEqual(['de']);
  });

  // The maps read the same job list `GET /api/jobs` returns, which includes shared jobs. If the two
  // disagreed, a shared job's listings would sit outside the box the map allows.
  it('counts a job shared with them', async () => {
    jobs = [{ userId: 'u2', shared_with_user: ['u1'], provider: [{ id: 'swissportal' }] }];

    await expect(module_.getCountriesForUser('u1')).resolves.toEqual(['ch']);
  });

  it('is Germany for a user with no jobs yet', async () => {
    await expect(module_.getCountriesForUser('u1')).resolves.toEqual(['de']);
    await expect(module_.getCountriesForUser(null)).resolves.toEqual(['de']);
  });

  // Otherwise a user whose jobs all search Germany could not look up an address, or pan the map,
  // in the country they said they are looking in.
  it('adds the country the user set to the countries their jobs search', async () => {
    jobs = [{ userId: 'u1', provider: [{ id: 'immowelt' }] }];
    userSettings.u1 = { country: 'nl' };

    await expect(module_.getCountriesForUser('u1')).resolves.toEqual(['de', 'nl']);
  });

  it('is only the country the user set when they have no jobs yet', async () => {
    userSettings.u1 = { country: 'nl' };

    await expect(module_.getCountriesForUser('u1')).resolves.toEqual(['nl']);
  });

  it('ignores a stored setting that is no country code, as the map does', async () => {
    userSettings.u1 = { country: 'Netherlands' };

    await expect(module_.getCountriesForUser('u1')).resolves.toEqual(['de']);
  });

  it('keeps the country one user set away from every other user', async () => {
    userSettings.u2 = { country: 'nl' };

    await expect(module_.getCountriesForUser('u1')).resolves.toEqual(['de']);
  });
});

describe('running a country resolution with a fallback', () => {
  it('answers whatever the resolver answers', async () => {
    await expect(module_.resolveCountries(async () => ['fr'])).resolves.toEqual(['fr']);
  });

  // Resolving reads the provider modules and the job storage, neither of which the caller itself
  // needs - so a storage that is having a bad day must cost a Germany-scoped answer, not the
  // search suggestion or the save the caller came for.
  it('answers with the default rather than failing when the resolver throws', async () => {
    await expect(
      module_.resolveCountries(async () => {
        throw new Error('storage is having a moment');
      }),
    ).resolves.toEqual([...DEFAULT_COUNTRIES]);
  });

  // A fresh array, so a caller patching its answer cannot reach into the exported constant.
  it('hands back a copy of the default, not the default itself', async () => {
    const fallback = await module_.resolveCountries(async () => {
      throw new Error('no');
    });
    expect(fallback).toEqual([...DEFAULT_COUNTRIES]);
    fallback.push('zz');
    expect(DEFAULT_COUNTRIES).not.toContain('zz');
  });
});

describe('the providers of a set of countries', () => {
  it('finds the undeclared ones under Germany', async () => {
    await expect(module_.getProviderIdsForCountries(['de'])).resolves.toEqual(['immowelt']);
  });

  it('finds a provider by any one of the countries it declared', async () => {
    await expect(module_.getProviderIdsForCountries(['lu'])).resolves.toEqual(['benelux']);
  });

  it('takes everything overlapping a wider set', async () => {
    await expect(module_.getProviderIdsForCountries(['de', 'ch'])).resolves.toEqual(['immowelt', 'swissportal']);
  });

  it('answers with nothing when no provider serves the country', async () => {
    await expect(module_.getProviderIdsForCountries(['pl'])).resolves.toEqual([]);
  });
});

/**
 * Narrowing the answer to one listing.
 *
 * A provider covering several markets answers for all of them at once, and that is the right answer
 * to "where does this provider search" and the wrong one to "where is this flat": the geocoder can
 * hand back a Spanish street for an Italian address, and the connectivity sweep sends the listing
 * to whichever of the provider's countries happens to have a register, which spends a throttled
 * request on it and stamps the row empty until the answer goes stale. So a provider may narrow it
 * per listing, and everything that cannot be narrowed is left exactly as wide as it was.
 */
describe('the countries of one listing', () => {
  const meta = (countryOf) => iberian(countryOf).metaInformation;

  it('is the one country the provider names for it', () => {
    expect(countriesForListing(meta(), { link: 'https://flats.it/a/1' })).toEqual(['it']);
    expect(countriesForListing(meta(), { link: 'https://flats.es/a/1' })).toEqual(['es']);
  });

  // Everything with nothing to narrow by keeps the declaration, which is the behaviour every
  // provider had before one of them could narrow at all.
  it('is the whole declaration when nobody narrowed it', () => {
    expect(countriesForListing(meta(), { link: 'https://example.org/a/1' })).toEqual(['es', 'it', 'pt']);
    expect(countriesForListing(meta(), null)).toEqual(['es', 'it', 'pt']);
    expect(countriesForListing(provider('swissportal', ['ch']).metaInformation, { link: 'x' })).toEqual(['ch']);
    expect(countriesForListing(undefined, { link: 'x' })).toEqual(['de']);
  });

  /**
   * A narrowing may not widen. `countries` is what the job form flags a provider with, what the
   * map takes its bounds from and what "which providers cover this country" is answered from, and
   * one call site must not be able to search somewhere all of those say the provider never goes.
   */
  it('discards a country the provider never declared', () => {
    expect(
      countriesForListing(
        meta(() => 'fr'),
        { link: 'x' },
      ),
    ).toEqual(['es', 'it', 'pt']);
  });

  it('reads a code the way the declaration is read', () => {
    expect(
      countriesForListing(
        meta(() => ' IT '),
        { link: 'x' },
      ),
    ).toEqual(['it']);
    expect(
      countriesForListing(
        meta(() => 'italy'),
        { link: 'x' },
      ),
    ).toEqual(['es', 'it', 'pt']);
    expect(
      countriesForListing(
        meta(() => 42),
        { link: 'x' },
      ),
    ).toEqual(['es', 'it', 'pt']);
  });

  /**
   * This runs inside a sweep over the whole database, once per row, on a function that lives in a
   * provider module. A throwing one must cost its own narrowing and nothing else.
   */
  it('survives a provider that throws instead of answering', () => {
    const throwing = meta(() => {
      throw new Error('the link is unreadable');
    });

    expect(countriesForListing(throwing, { link: 'x' })).toEqual(['es', 'it', 'pt']);
  });

  it('resolves through the provider the listing names', async () => {
    await expect(module_.getCountriesForListing('threemarkets', { link: 'https://flats.pt/a/1' })).resolves.toEqual([
      'pt',
    ]);
    await expect(module_.getCountriesForListing('threemarkets', { link: 'https://flats.it/a/1' })).resolves.toEqual([
      'it',
    ]);
  });

  it('answers like the provider itself where there is nothing to narrow', async () => {
    await expect(module_.getCountriesForListing('swissportal', { link: 'https://flats.it/a/1' })).resolves.toEqual([
      'ch',
    ]);
    await expect(module_.getCountriesForListing('deleted-last-year', { link: 'x' })).resolves.toEqual(['de']);
  });
});
