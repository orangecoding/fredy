/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

/**
 * The date the portal states, from the insert that writes it to the order the list reads in.
 *
 * Plain SQL on both sides, so the mocked connection is backed by a real in-memory database rather
 * than by assertions about statement strings. Whether `COALESCE` picks the stored date or the new
 * one, and whether an `ON CONFLICT` branch runs at all, are exactly the kind of thing that reads
 * correctly and behaves otherwise.
 */
let db;

vi.mock('../../../lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));

const USER = 'user-1';

/**
 * A parsed listing as the pipeline hands it to `storeListings`.
 *
 * @param {string} hash - The provider's own hash, which becomes the row's `hash`.
 * @param {Object} [overrides]
 * @returns {Object}
 */
const listing = (hash, overrides = {}) => ({
  id: hash,
  price: 1000,
  currency: 'EUR',
  size: 60,
  rooms: 2,
  title: `Flat ${hash}`,
  image: null,
  description: 'nice',
  address: 'Hauptstrasse 1',
  link: `https://example.com/${hash}`,
  ...overrides,
});

describe('listings published_at', () => {
  let listingsStorage;

  beforeEach(async () => {
    vi.resetModules();
    const { addUsers, createTestDb } = await import('../../helpers/testDb.js');
    db = await createTestDb();
    await addUsers(USER);
    await db.execute(`INSERT INTO jobs (id, user_id, name, deal_type) VALUES ('job-1', ?, 'Job', 'rent')`, [USER]);

    listingsStorage = await import('../../../lib/services/storage/listingsStorage.js');
  });

  /**
   * @param {string} hash
   * @returns {number|null}
   */
  const storedDate = async (hash) =>
    (await db.get('SELECT published_at FROM listings WHERE hash = ?', [hash])).published_at;

  describe('storeListings', () => {
    it('writes the date the provider read off the portal', async () => {
      await listingsStorage.storeListings('job-1', 'immowelt', [listing('dated', { publishedAt: 1757000000000 })]);

      expect(await storedDate('dated')).toBe(1757000000000);
    });

    it('leaves the column empty for a portal that states nothing', async () => {
      await listingsStorage.storeListings('job-1', 'immowelt', [listing('dateless')]);

      expect(await storedDate('dateless')).toBeNull();
    });

    it('refuses anything that is not an epoch, rather than storing it', async () => {
      await listingsStorage.storeListings('job-1', 'immowelt', [
        listing('a-string', { publishedAt: '2026-09-04' }),
        listing('not-a-number', { publishedAt: Number.NaN }),
        listing('null-date', { publishedAt: null }),
      ]);

      expect(await storedDate('a-string')).toBeNull();
      expect(await storedDate('not-a-number')).toBeNull();
      expect(await storedDate('null-date')).toBeNull();
    });

    it('fills a date the stored row is missing when a later run learns it', async () => {
      await listingsStorage.storeListings('job-1', 'immowelt', [listing('later')]);
      await listingsStorage.storeListings('job-1', 'immowelt', [listing('later', { publishedAt: 1757000000000 })]);

      expect((await db.get('SELECT COUNT(*) AS c FROM listings')).c).toBe(1);
      expect(await storedDate('later')).toBe(1757000000000);
    });

    it('keeps the date it already has when the run carries none', async () => {
      await listingsStorage.storeListings('job-1', 'immowelt', [listing('kept', { publishedAt: 1757000000000 })]);
      await listingsStorage.storeListings('job-1', 'immoscout', [listing('kept')]);

      expect(await storedDate('kept')).toBe(1757000000000);
    });

    it('still hands the conflicting row its own id back', async () => {
      const first = [listing('shared')];
      await listingsStorage.storeListings('job-1', 'immowelt', first);
      const second = [listing('shared', { publishedAt: 1757000000000 })];
      await listingsStorage.storeListings('job-1', 'immoscout', second);

      expect(second[0].id).toBe(first[0].id);
      expect(await db.get('SELECT 1 FROM listings WHERE id = ?', [second[0].id])).not.toBeUndefined();
    });
  });

  describe('queryListings', () => {
    /**
     * @param {string} id
     * @param {number} createdAt
     * @param {number|null} publishedAt
     * @returns {void}
     */
    const addRow = async (id, createdAt, publishedAt) => {
      await db.execute(
        `INSERT INTO listings (id, hash, provider, job_id, title, created_at, published_at, is_active)
         VALUES (?, ?, 'immowelt', 'job-1', ?, ?, ?, 1)`,
        [id, id, id, createdAt, publishedAt],
      );
    };

    /**
     * @param {Object} [params]
     * @returns {string[]}
     */
    const idsFrom = async (params = {}) =>
      (await listingsStorage.queryListings({ userId: USER, pageSize: 100, ...params })).result.map((row) => row.id);

    it('orders by the portal date by default, falling back to when Fredy found the listing', async () => {
      // Found in the order young, middle, old - the portal says the opposite.
      await addRow('found-first', 3000, 1000);
      await addRow('found-second', 2000, 3000);
      await addRow('never-dated', 2500, null);

      expect(await idsFrom()).toEqual(['found-second', 'never-dated', 'found-first']);
    });

    it('sorts by the same expression when the caller asks for published_at', async () => {
      await addRow('old-advert', 3000, 1000);
      await addRow('new-advert', 2000, 3000);
      await addRow('never-dated', 2500, null);

      expect(await idsFrom({ sortField: 'published_at', sortDir: 'asc' })).toEqual([
        'old-advert',
        'never-dated',
        'new-advert',
      ]);
    });

    it('still sorts by the date Fredy found the listing when asked for created_at', async () => {
      await addRow('found-first', 3000, 1000);
      await addRow('found-second', 2000, 3000);

      expect(await idsFrom({ sortField: 'created_at', sortDir: 'desc' })).toEqual(['found-first', 'found-second']);
    });
  });
});
