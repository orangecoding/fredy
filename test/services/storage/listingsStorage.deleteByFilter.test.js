/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

/**
 * The bulk delete behind the listings overview.
 *
 * Backed by a real in-memory database rather than by assertions about statement strings: the whole
 * point of this function is that it removes exactly the rows `queryListings` returns, and the only
 * honest way to check that is to ask both and compare.
 */
let db;

const evicted = [];

vi.mock('../../../lib/services/similarity-check/similarityCache.js', () => ({
  removeEntry: (entry) => evicted.push(entry),
  isListingKnownAndAddIfNot: () => false,
  initSimilarityCache: () => {},
  startSimilarityCacheReloader: () => {},
  checkAndAddEntry: () => false,
}));

/**
 * @param {string} id
 * @param {Object} [overrides]
 */
async function addListing(id, overrides = {}) {
  const row = {
    id,
    job_id: 'alice-job',
    provider: 'immoscout',
    title: `Flat ${id}`,
    address: 'Somewhere 1',
    price: 1000,
    size: 60,
    rooms: 2,
    is_active: 1,
    manually_deleted: 0,
    created_at: 1000,
    ...overrides,
  };
  await db.execute(
    `INSERT INTO listings (id, job_id, provider, title, address, price, size, rooms, is_active,
                           manually_deleted, created_at)
     VALUES (@id, @job_id, @provider, @title, @address, @price, @size, @rooms, @is_active,
             @manually_deleted, @created_at)`,
    row,
  );
}

const remainingIds = async () => (await db.query(`SELECT id FROM listings ORDER BY id`)).map((row) => row.id);

const hiddenIds = async () =>
  (await db.query(`SELECT id FROM listings WHERE manually_deleted = 1 ORDER BY id`)).map((row) => row.id);

describe('listingsStorage.deleteListingsByFilter', () => {
  let storage;

  beforeEach(async () => {
    evicted.length = 0;
    vi.resetModules();
    const { addUsers, createTestDb } = await import('../../helpers/testDb.js');
    db = await createTestDb();
    await addUsers('alice', 'bob');
    await db.execute(
      `INSERT INTO jobs (id, name, deal_type, user_id, shared_with_user)
       VALUES ('alice-job', 'Alice Job', 'rent', 'alice', '[]'),
              ('bob-job', 'Bob Job', 'rent', 'bob', '[]'),
              ('shared-job', 'Shared Job', 'rent', 'bob', '["alice"]')`,
    );
    storage = await import('../../../lib/services/storage/listingsStorage.js');
  });

  it('soft deletes every listing the filter matches, across all pages', async () => {
    for (let i = 0; i < 5; i++) {
      await addListing(`a${i}`, { provider: 'immoscout' });
    }
    await addListing('keep', { provider: 'immowelt' });

    const { changes } = await storage.deleteListingsByFilter({ userId: 'alice', providerFilter: 'immoscout' });

    expect(changes).toBe(5);
    expect(await hiddenIds()).toEqual(['a0', 'a1', 'a2', 'a3', 'a4']);
    expect(await remainingIds()).toContain('keep');
  });

  it('removes exactly the rows the same filter would have listed', async () => {
    await addListing('active-immo', { provider: 'immoscout', is_active: 1 });
    await addListing('inactive-immo', { provider: 'immoscout', is_active: 0 });
    await addListing('active-welt', { provider: 'immowelt', is_active: 1 });

    const filters = { userId: 'alice', providerFilter: 'immoscout', activityFilter: true };
    const listed = (await storage.queryListings({ ...filters, pageSize: 100 })).result.map((row) => row.id);

    await storage.deleteListingsByFilter(filters);

    expect(listed).toEqual(['active-immo']);
    expect(await hiddenIds()).toEqual(listed);
  });

  it('hard deletes and evicts the removed rows from the similarity cache', async () => {
    await addListing('gone', { title: 'Nice flat' });
    await addListing('stays', { provider: 'immowelt' });

    const { changes } = await storage.deleteListingsByFilter({ userId: 'alice', providerFilter: 'immoscout' }, true);

    expect(changes).toBe(1);
    expect(await remainingIds()).toEqual(['stays']);
    expect(evicted).toEqual([
      {
        jobId: 'alice-job',
        provider: 'immoscout',
        title: 'Nice flat',
        address: 'Somewhere 1',
        price: 1000,
        size: 60,
        rooms: 2,
      },
    ]);
  });

  it('never reaches another user’s listings, even with no filter set', async () => {
    await addListing('mine', { job_id: 'alice-job' });
    await addListing('shared-with-me', { job_id: 'shared-job' });
    await addListing('not-mine', { job_id: 'bob-job' });

    await storage.deleteListingsByFilter({ userId: 'alice' }, true);

    expect(await remainingIds()).toEqual(['not-mine']);
  });

  it('lets an admin through the scoping clause', async () => {
    await addListing('mine', { job_id: 'alice-job' });
    await addListing('not-mine', { job_id: 'bob-job' });

    await storage.deleteListingsByFilter({ userId: 'root', isAdmin: true }, true);

    expect(await remainingIds()).toEqual([]);
  });

  it('leaves already hidden listings alone, and only the hidden view touches them', async () => {
    await addListing('visible');
    await addListing('hidden', { manually_deleted: 1 });

    expect((await storage.deleteListingsByFilter({ userId: 'alice' })).changes).toBe(1);

    await storage.deleteListingsByFilter({ userId: 'alice', hiddenOnly: true }, true);

    expect(await remainingIds()).toEqual([]);
  });

  it('narrows by job, free text and status like the overview does', async () => {
    await addListing('wanted', { job_id: 'alice-job', title: 'Altbau with balcony' });
    await addListing('other-job', { job_id: 'shared-job', title: 'Altbau with balcony' });
    await addListing('other-title', { job_id: 'alice-job', title: 'Neubau' });

    await storage.deleteListingsByFilter({ userId: 'alice', jobIdFilter: 'alice-job', freeTextFilter: 'Altbau' }, true);

    expect(await remainingIds()).toEqual(['other-job', 'other-title']);
  });

  it('is a no-op when the filter matches nothing', async () => {
    await addListing('untouched');

    const { changes } = await storage.deleteListingsByFilter({ userId: 'alice', providerFilter: 'nonexistent' }, true);

    expect(changes).toBe(0);
    expect(await remainingIds()).toEqual(['untouched']);
  });
});
