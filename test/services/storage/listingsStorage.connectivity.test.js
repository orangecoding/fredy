/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

import { filterMask, packMobile } from '../../../lib/services/connectivity/mobileBits.js';

/**
 * The connectivity columns and the queries that read them.
 *
 * Plain SQL on both sides, so the mocked connection is backed by a real in-memory database rather
 * than by assertions about statement strings - a bitmask comparison and a `>=` on a nullable column
 * are exactly the kind of thing that reads correctly and behaves otherwise.
 */
let db;

vi.mock('../../../lib/services/similarity-check/similarityCache.js', () => ({
  removeEntry: () => {},
  isListingKnownAndAddIfNot: () => false,
  initSimilarityCache: () => {},
  startSimilarityCacheReloader: () => {},
  checkAndAddEntry: () => false,
}));

const DAY = 24 * 60 * 60 * 1000;

/**
 * @param {string} id
 * @param {Object} [overrides]
 * @returns {void}
 */
async function addListing(id, overrides = {}) {
  const row = {
    id,
    job_id: 'job-1',
    provider: 'immoscout',
    latitude: 52.52,
    longitude: 13.405,
    is_active: 1,
    manually_deleted: 0,
    created_at: 1000,
    connectivity: null,
    connectivity_max_down: null,
    connectivity_fiber: null,
    connectivity_mobile: null,
    connectivity_at: null,
    ...overrides,
  };
  await db.execute(
    `INSERT INTO listings (id, job_id, provider, latitude, longitude, is_active, manually_deleted, created_at,
                           connectivity, connectivity_max_down, connectivity_fiber, connectivity_mobile, connectivity_at)
     VALUES (@id, @job_id, @provider, @latitude, @longitude, @is_active, @manually_deleted, @created_at,
             @connectivity, @connectivity_max_down, @connectivity_fiber, @connectivity_mobile, @connectivity_at)`,
    row,
  );
}

describe('listingsStorage connectivity', () => {
  let storage;

  beforeEach(async () => {
    vi.resetModules();
    const { addUsers, createTestDb } = await import('../../helpers/testDb.js');
    db = await createTestDb();
    await addUsers('user-1');
    await db.execute(`INSERT INTO jobs (id, name, deal_type, user_id) VALUES ('job-1', 'Job', 'rent', 'user-1')`);
    storage = await import('../../../lib/services/storage/listingsStorage.js');
  });

  describe('the work list', () => {
    it('picks up a listing nobody has asked about yet', async () => {
      await addListing('never-asked');

      const due = await storage.getListingsToEnrichConnectivity({ limit: 10, maxAgeDays: 180, now: 10 * DAY });

      expect(due.map((row) => row.id)).toEqual(['never-asked']);
    });

    it('leaves a fresh answer alone and picks up a stale one', async () => {
      await addListing('fresh', { connectivity_at: 100 * DAY });
      await addListing('stale', { connectivity_at: 1 * DAY });

      const due = await storage.getListingsToEnrichConnectivity({ limit: 10, maxAgeDays: 30, now: 120 * DAY });

      expect(due.map((row) => row.id)).toEqual(['stale']);
    });

    it('skips a listing with no coordinates to look up', async () => {
      await addListing('nowhere', { latitude: null, longitude: null });
      // -1/-1 is what the geocoder stores for "looked and found nothing", not a place in the sea.
      await addListing('not-found', { latitude: -1, longitude: -1 });
      await addListing('located');

      const due = await storage.getListingsToEnrichConnectivity({ limit: 10, maxAgeDays: 180, now: 10 * DAY });

      expect(due.map((row) => row.id)).toEqual(['located']);
    });

    it('skips inactive and hidden listings', async () => {
      await addListing('inactive', { is_active: 0 });
      await addListing('hidden', { manually_deleted: 1 });
      await addListing('live');

      const due = await storage.getListingsToEnrichConnectivity({ limit: 10, maxAgeDays: 180, now: 10 * DAY });

      expect(due.map((row) => row.id)).toEqual(['live']);
    });

    it('honours the batch size, so a backlog is worked through over several runs', async () => {
      for (let index = 0; index < 5; index += 1) {
        await addListing(`l${index}`);
      }

      expect(await storage.getListingsToEnrichConnectivity({ limit: 2, maxAgeDays: 180, now: 10 * DAY })).toHaveLength(
        2,
      );
    });

    it('takes the never-asked listings before the ones merely due again', async () => {
      // Otherwise an instance upgrading into the feature would keep re-checking the handful it has
      // already done while the back catalogue waits.
      await addListing('asked-long-ago', { connectivity_at: 1 * DAY });
      await addListing('never-asked');

      const due = await storage.getListingsToEnrichConnectivity({ limit: 10, maxAgeDays: 30, now: 120 * DAY });

      expect(due.map((row) => row.id)).toEqual(['never-asked', 'asked-long-ago']);
    });
  });

  describe('storing an answer', () => {
    it('writes the payload and the columns the filters read', async () => {
      await addListing('l1');
      const connectivity = { maxDownMbit: 1000, fiber: true, source: 'de-bba' };

      await storage.updateListingConnectivity('l1', connectivity, { maxDown: 1000, fiber: 1, mobile: 6 }, 5000);

      const row = await db.get(`SELECT * FROM listings WHERE id = 'l1'`);
      expect(JSON.parse(row.connectivity)).toEqual(connectivity);
      expect(row.connectivity_max_down).toBe(1000);
      expect(row.connectivity_fiber).toBe(1);
      expect(row.connectivity_mobile).toBe(6);
      expect(row.connectivity_at).toBe(5000);
    });

    it('stamps a lookup that found nothing, so it is not retried every run', async () => {
      await addListing('l1');

      await storage.updateListingConnectivity('l1', null, { maxDown: null, fiber: null, mobile: null }, 5000);

      const row = await db.get(`SELECT * FROM listings WHERE id = 'l1'`);
      expect(row.connectivity).toBeNull();
      expect(row.connectivity_at).toBe(5000);
      expect(
        (await storage.getListingsToEnrichConnectivity({ limit: 10, maxAgeDays: 180, now: 5000 })).map((r) => r.id),
      ).toEqual([]);
    });
  });

  describe('filtering the overview', () => {
    /** @param {Object} filters @returns {string[]} */
    const idsFor = async (filters) =>
      (await storage.queryListings({ isAdmin: true, ...filters })).result.map((row) => row.id).sort();

    beforeEach(async () => {
      await addListing('gigabit-fibre', {
        connectivity_max_down: 1000,
        connectivity_fiber: 1,
        connectivity_mobile: packMobile({ operators: { dt: { '5g': true } } }),
        connectivity_at: 1,
      });
      await addListing('gigabit-cable', {
        connectivity_max_down: 1000,
        connectivity_fiber: 0,
        connectivity_mobile: packMobile({ operators: { vf: { '4g': true } } }),
        connectivity_at: 1,
      });
      await addListing('slow', {
        connectivity_max_down: 50,
        connectivity_fiber: 0,
        connectivity_mobile: packMobile({ neutral: { '4g': true } }),
        connectivity_at: 1,
      });
      await addListing('never-enriched');
    });

    it('returns everything when no connectivity filter is set', async () => {
      expect(await idsFor({})).toEqual(['gigabit-cable', 'gigabit-fibre', 'never-enriched', 'slow']);
    });

    it('keeps only the addresses that reach the speed floor', async () => {
      expect(await idsFor({ connectivityMinDown: 100 })).toEqual(['gigabit-cable', 'gigabit-fibre']);
      expect(await idsFor({ connectivityMinDown: 30 })).toEqual(['gigabit-cable', 'gigabit-fibre', 'slow']);
    });

    it('drops a listing nobody has looked up yet', async () => {
      // The same answer the commute filter gives for a listing it has never measured: a filter can
      // only speak about what it knows, and a NULL is not a promise of anything.
      expect(await idsFor({ connectivityMinDown: 30 })).not.toContain('never-enriched');
      expect(await idsFor({ connectivityFiberOnly: true })).not.toContain('never-enriched');
    });

    it('tells fibre apart from a cable line that happens to be just as fast', async () => {
      expect(await idsFor({ connectivityFiberOnly: true })).toEqual(['gigabit-fibre']);
    });

    it('finds a technology whoever provides it', async () => {
      expect(await idsFor({ connectivityMobileMask: filterMask('4g') })).toEqual(['gigabit-cable', 'slow']);
    });

    it('does not answer for the wrong operator', async () => {
      expect(await idsFor({ connectivityMobileMask: filterMask('5g', 'dt') })).toEqual(['gigabit-fibre']);
      expect(await idsFor({ connectivityMobileMask: filterMask('5g', 'vf') })).toEqual([]);
    });

    it('combines with the other filters rather than replacing them', async () => {
      expect(await idsFor({ connectivityMinDown: 100, connectivityFiberOnly: true })).toEqual(['gigabit-fibre']);
    });
  });
});
