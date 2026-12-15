/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A rent's basis - with the charges or without, and what they come to - is stored with the rent,
 * so the similarity cache still knows it after its hourly reload from the table.
 */
describe('storeListings, the basis of a rent', () => {
  let db;
  let listingsStorage;

  beforeEach(async () => {
    vi.resetModules();
    const { addJobs, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addJobs('job-1');

    vi.doMock('../../lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));
    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  const listing = (hash, overrides = {}) => ({
    id: hash,
    price: 1140,
    currency: 'EUR',
    size: 37,
    rooms: 2,
    title: `Flat ${hash}`,
    image: null,
    description: 'nice',
    address: '75012 Paris',
    link: `https://example.com/${hash}`,
    ...overrides,
  });

  const stored = async (hash) => await db.get('SELECT charges_included, charges FROM listings WHERE hash = ?', [hash]);

  it('stores a rent without the charges, and the charges it was stated with', async () => {
    await listingsStorage.storeListings('job-1', 'leboncoin', [
      listing('net', { chargesIncluded: false, charges: 50 }),
    ]);
    expect(await stored('net')).toEqual({ charges_included: 0, charges: 50 });
  });

  it('stores a rent with the charges in it', async () => {
    await listingsStorage.storeListings('job-1', 'seloger', [listing('gross', { price: 1190, chargesIncluded: true })]);
    expect(await stored('gross')).toEqual({ charges_included: 1, charges: null });
  });

  it('stores an unknown basis as unknown', async () => {
    await listingsStorage.storeListings('job-1', 'immoscout', [listing('unknown')]);
    expect(await stored('unknown')).toEqual({ charges_included: null, charges: null });
  });

  it('hands the basis to the similarity cache when it reloads', async () => {
    await listingsStorage.storeListings('job-1', 'leboncoin', [
      listing('net', { chargesIncluded: false, charges: 50 }),
    ]);
    expect(await listingsStorage.getAllEntriesFromListings()).toEqual([
      expect.objectContaining({ provider: 'leboncoin', price: 1140, charges_included: 0, charges: 50 }),
    ]);
  });
});
