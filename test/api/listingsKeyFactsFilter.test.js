/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';

// What the overview's key fact filters become on the way in, for the page and for the bulk delete,
// which have to read the same request the same way.
vi.mock('../../lib/services/storage/listingsStorage.js', () => ({
  queryListings: vi.fn(() => ({ totalNumber: 0, page: 1, result: [] })),
  getAvailableProviders: vi.fn(() => []),
  getListingCurrencies: vi.fn(() => []),
  getListingsForMap: vi.fn(() => []),
  getListingById: vi.fn(() => null),
  deleteListingsByFilter: vi.fn(() => ({ changes: 0 })),
}));
vi.mock('../../lib/services/storage/watchListStorage.js', () => ({ toggleWatch: vi.fn(), ensureWatch: vi.fn() }));
vi.mock('../../lib/services/storage/jobStorage.js', () => ({ getJob: vi.fn(() => null) }));
vi.mock('../../lib/services/storage/listingMediaStorage.js', () => ({ getListingGallery: vi.fn(() => []) }));
vi.mock('../../lib/services/storage/settingsStorage.js', () => ({
  getSettings: vi.fn(async () => ({})),
  getUserSettings: vi.fn(() => ({})),
}));
vi.mock('../../lib/services/tracking/Tracker.js', () => ({ trackPoi: vi.fn() }));
vi.mock('../../lib/services/logger.js', () => ({ default: { error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('../../lib/api/security.js', () => ({ isAdmin: vi.fn(() => false) }));

import {
  deleteListingsByFilter,
  getListingCurrencies,
  queryListings,
} from '../../lib/services/storage/listingsStorage.js';
import listingsPlugin from '../../lib/api/routes/listingsRouter.js';
import { MixedCurrencyError } from '../../lib/errors.js';

async function buildApp() {
  const app = Fastify();
  app.addHook('onRequest', async (request) => {
    request.session = { currentUser: 'user-1' };
  });
  await app.register(listingsPlugin);
  await app.ready();
  return app;
}

const lastQuery = () => queryListings.mock.calls.at(-1)[0];

beforeEach(() => {
  vi.clearAllMocks();
  queryListings.mockReturnValue({ totalNumber: 0, page: 1, result: [] });
  getListingCurrencies.mockReturnValue([]);
});

describe('GET /table key facts', () => {
  it('passes the bounds on as numbers and drops the ones that are not', async () => {
    const app = await buildApp();
    await app.inject({
      method: 'GET',
      url: '/table?minPrice=300000&maxPrice=abc&minSize=120&maxRooms=-2&minRooms=2.5&maxPricePerSqm=',
    });

    expect(lastQuery()).toMatchObject({
      minPrice: 300000,
      maxPrice: null,
      minSize: 120,
      maxSize: null,
      minRooms: 2.5,
      maxRooms: null,
      minPricePerSqm: null,
      maxPricePerSqm: null,
    });
    await app.close();
  });

  it('reads one place and several places alike, trimmed and without repeats', async () => {
    const app = await buildApp();

    await app.inject({ method: 'GET', url: '/table?places=Kelkheim' });
    expect(lastQuery().places).toEqual(['Kelkheim']);

    await app.inject({ method: 'GET', url: '/table?places=%20Hofheim%20&places=Kelkheim&places=hofheim' });
    expect(lastQuery().places).toEqual(['Hofheim', 'Kelkheim']);

    await app.inject({ method: 'GET', url: '/table' });
    expect(lastQuery().places).toBeNull();
    await app.close();
  });

  it('takes a currency code in any case and nothing that is not one', async () => {
    const app = await buildApp();

    await app.inject({ method: 'GET', url: '/table?maxPrice=900000&currencyFilter=chf' });
    expect(lastQuery().currencyFilter).toBe('CHF');

    await app.inject({ method: 'GET', url: "/table?maxPrice=900000&currencyFilter=CH'F" });
    expect(lastQuery().currencyFilter).toBeNull();
    await app.close();
  });

  it('says which currencies a price bound could be asked in', async () => {
    getListingCurrencies.mockReturnValue(['EUR', 'CHF']);
    const app = await buildApp();

    const response = await app.inject({ method: 'GET', url: '/table?places=Kelkheim' });

    expect(response.json().currencies).toEqual(['EUR', 'CHF']);
    expect(getListingCurrencies.mock.calls.at(-1)[0]).toMatchObject({ places: ['Kelkheim'], userId: 'user-1' });
    await app.close();
  });

  it('answers a price bound across currencies with a 400 that names them, not a 500', async () => {
    const refusal = new MixedCurrencyError();
    queryListings.mockImplementation(() => {
      throw refusal;
    });
    getListingCurrencies.mockReturnValue(['EUR', 'CHF']);
    const app = await buildApp();

    const response = await app.inject({ method: 'GET', url: '/table?maxPrice=600000' });

    expect(response.statusCode).toBe(400);
    // The currencies are what the overview needs to settle on one and ask again.
    expect(response.json()).toEqual({ error: refusal.message, currencies: ['EUR', 'CHF'] });
    await app.close();
  });
});

describe('DELETE /filtered key facts', () => {
  it('deletes by the same key facts the page was filtered by', async () => {
    const app = await buildApp();

    const response = await app.inject({
      method: 'DELETE',
      url: '/filtered',
      payload: { maxPrice: 600000, currencyFilter: 'EUR', minSize: 120, places: ['Kelkheim'] },
    });

    expect(response.statusCode).toBe(200);
    expect(deleteListingsByFilter.mock.calls.at(-1)[0]).toMatchObject({
      maxPrice: 600000,
      currencyFilter: 'EUR',
      minSize: 120,
      places: ['Kelkheim'],
    });
    await app.close();
  });
});
