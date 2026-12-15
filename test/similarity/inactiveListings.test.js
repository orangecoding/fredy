/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

/**
 * A listing the alive-checker took off the market must stop standing in for the flat. While it still
 * sat in the similarity cache, the same flat turning up again on another portal was soft-deleted as
 * a duplicate of the dead ad, and the property stayed hidden although it was back on the market.
 *
 * These run the real storage against the real cache, because the bug lived in how the two are kept
 * in step: the reload, the deactivation, the reactivation and the hard deletes all move rows in or
 * out, and each of them has to agree on which rows the cache holds.
 */
describe('inactive listings and the similarity cache', () => {
  let db;
  let listingsStorage;
  let similarityCache;

  const DAY = 24 * 60 * 60 * 1000;
  const NOW = 1_800_000_000_000;

  const BROKER_COPY =
    'Diese ansprechende Wohnung befindet sich im zweiten Obergeschoss eines gepflegten ' +
    'Mehrfamilienhauses und ueberzeugt durch ihren durchdachten Grundriss. Der Balkon nach ' +
    'Sueden laedt zum Verweilen ein. Die Kueche ist voll ausgestattet.';

  const scout = {
    provider: 'immoscout',
    title: 'Helle 3-Zimmer-Wohnung mit Balkon in Stadtamhof',
    address: 'Stadtamhof, Regensburg',
    price: 1450,
    size: 78,
    rooms: 3,
    description: BROKER_COPY,
  };

  // The same flat on a second portal, as the pipeline hands it to the cache.
  const welt = {
    jobId: 'job-1',
    provider: 'immowelt',
    title: '3-Zimmer-Wohnung mit Balkon, Regensburg-Stadtamhof',
    address: '93059 Stadtamhof, Regensburg',
    price: 1180,
    size: 78,
    rooms: 3,
    description: BROKER_COPY,
  };

  beforeEach(async () => {
    vi.resetModules();
    const { addJobs, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addJobs('job-1');

    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
    similarityCache = await import('../../lib/services/similarity-check/similarityCache.js');
  });

  const addListing = async (id, listing, { isActive = 1, deleted = 0, inactiveSince = null, duplicate = 0 } = {}) =>
    await db.execute(
      `INSERT INTO listings (id, job_id, provider, title, address, price, size, rooms, description,
                               is_active, manually_deleted, inactive_since, hidden_as_duplicate)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id,
        'job-1',
        listing.provider,
        listing.title,
        listing.address,
        listing.price,
        listing.size,
        listing.rooms,
        listing.description,
        isActive,
        deleted,
        inactiveSince,
        duplicate,
      ],
    );

  it('lets the flat back in from another portal once the first ad went offline', async () => {
    await addListing('scout', scout);
    await similarityCache.initSimilarityCache();

    await listingsStorage.deactivateListings(['scout'], NOW);

    expect(similarityCache.checkAndAddEntry(welt)).toBe(false);
  });

  it('leaves inactive listings out when it reloads', async () => {
    await addListing('scout', scout, { isActive: 0, inactiveSince: NOW });
    await similarityCache.initSimilarityCache();

    expect(similarityCache.checkAndAddEntry(welt)).toBe(false);
  });

  it('keeps listings whose activity was never determined', async () => {
    // NULL is "never checked", not "gone". The flat is still on the market as far as Fredy knows.
    await addListing('scout', scout, { isActive: null });
    await similarityCache.initSimilarityCache();

    expect(similarityCache.checkAndAddEntry(welt)).toBe(true);
  });

  it('still catches the duplicate while the first ad is online', async () => {
    await addListing('scout', scout);
    await similarityCache.initSimilarityCache();

    expect(similarityCache.checkAndAddEntry(welt)).toBe(true);
  });

  it('takes the listing back when a user marks it as available again', async () => {
    await addListing('scout', scout, { isActive: 0, inactiveSince: NOW });
    await similarityCache.initSimilarityCache();

    await listingsStorage.reactivateListings(['scout']);

    expect(similarityCache.checkAndAddEntry(welt)).toBe(true);
  });

  it('does not count a listing twice when reactivating one that was active already', async () => {
    const exact = { provider: 'immoscout', title: 'A', address: 'Main 1', price: 1000, size: null, rooms: null };
    await addListing('a', exact);
    await similarityCache.initSimilarityCache();

    await listingsStorage.reactivateListings(['a']);
    await listingsStorage.deactivateListings(['a'], NOW);

    expect(similarityCache.checkAndAddEntry({ jobId: 'job-1', ...exact })).toBe(false);
  });

  it('does not take a hidden listing back on reactivation', async () => {
    await addListing('scout', scout, { isActive: 0, deleted: 1, inactiveSince: NOW });
    await similarityCache.initSimilarityCache();

    await listingsStorage.reactivateListings(['scout']);

    expect(similarityCache.checkAndAddEntry(welt)).toBe(false);
  });

  // Two stored rows can share an exact content hash. Evicting a row the cache does not hold would
  // drop the other one's count instead, and the twin would be notified again.
  describe('rows the cache does not hold are not evicted', () => {
    const exact = { provider: 'immoscout', title: 'A', address: 'Main 1', price: 1000, size: null, rooms: null };

    it('when an inactive listing is deactivated again', async () => {
      await addListing('online', exact);
      await addListing('offline', exact, { isActive: 0, inactiveSince: NOW - DAY });
      await similarityCache.initSimilarityCache();

      await listingsStorage.deactivateListings(['offline'], NOW);

      expect(similarityCache.checkAndAddEntry({ jobId: 'job-1', ...exact })).toBe(true);
    });

    it('when the retention purge deletes an inactive listing', async () => {
      await addListing('online', exact);
      await addListing('offline', exact, { isActive: 0, inactiveSince: NOW - 30 * DAY });
      await similarityCache.initSimilarityCache();

      await listingsStorage.purgeExpiredInactiveListings({ retentionDays: 14, now: NOW });

      expect(await db.query(`SELECT id FROM listings`)).toEqual([{ id: 'online' }]);
      expect(similarityCache.checkAndAddEntry({ jobId: 'job-1', ...exact })).toBe(true);
    });
  });

  // The other direction: the second portal's copy arrived while the first was online, so the
  // similarity check hid it. When the first goes offline, the hidden copy is the flat still on the
  // market, and nothing else would ever bring it back - its hash is stored, so no run sees it again.
  describe('copies hidden as duplicates', () => {
    const kleinanzeigen = {
      provider: 'kleinanzeigen',
      title: 'Schoene 3 Zi Whg mit Balkon',
      address: '93059 Stadtamhof, Regensburg',
      price: 1450,
      size: 78,
      rooms: 3,
      description: BROKER_COPY,
    };

    const visible = async (id) =>
      await db.get(`SELECT manually_deleted, hidden_as_duplicate FROM listings WHERE id = ?`, [id]);

    it('marks the copy the pipeline hides', async () => {
      await addListing('welt', welt);

      await listingsStorage.hideAsDuplicates(['welt']);

      expect(await visible('welt')).toEqual({ manually_deleted: 1, hidden_as_duplicate: 1 });
    });

    it('brings the copy back when the original goes offline', async () => {
      await addListing('scout', scout);
      await addListing('welt', welt, { deleted: 1, duplicate: 1 });
      await similarityCache.initSimilarityCache();

      await listingsStorage.deactivateListings(['scout'], NOW);

      expect(await visible('welt')).toEqual({ manually_deleted: 0, hidden_as_duplicate: 0 });
      // And it stands for the flat now: a third portal's copy is its duplicate.
      expect(similarityCache.checkAndAddEntry({ jobId: 'job-1', ...kleinanzeigen })).toBe(true);
    });

    it('brings back only one of two hidden copies', async () => {
      await addListing('scout', scout);
      await addListing('welt', welt, { deleted: 1, duplicate: 1 });
      await addListing('ka', kleinanzeigen, { deleted: 1, duplicate: 1 });
      await similarityCache.initSimilarityCache();

      await listingsStorage.deactivateListings(['scout'], NOW);

      const back = [await visible('welt'), await visible('ka')].filter((row) => row.manually_deleted === 0);
      expect(back).toHaveLength(1);
    });

    it('keeps the copy hidden while another copy is still online', async () => {
      await addListing('scout', scout);
      await addListing('ka', kleinanzeigen);
      await addListing('welt', welt, { deleted: 1, duplicate: 1 });
      await similarityCache.initSimilarityCache();

      await listingsStorage.deactivateListings(['scout'], NOW);

      expect((await visible('welt')).manually_deleted).toBe(1);
    });

    it('leaves a copy alone that was hidden for a different flat', async () => {
      await addListing('scout', scout);
      await addListing(
        'other',
        { ...welt, title: 'Dachgeschoss mit Galerie', size: 120, rooms: 5, description: null },
        {
          deleted: 1,
          duplicate: 1,
        },
      );
      await similarityCache.initSimilarityCache();

      await listingsStorage.deactivateListings(['scout'], NOW);

      expect((await visible('other')).manually_deleted).toBe(1);
    });

    it('leaves a listing the user hid alone', async () => {
      await addListing('scout', scout);
      await addListing('welt', welt, { deleted: 1 });
      await similarityCache.initSimilarityCache();

      await listingsStorage.deactivateListings(['scout'], NOW);

      expect((await visible('welt')).manually_deleted).toBe(1);
    });

    it('leaves a copy alone the user hid again after restoring it', async () => {
      await addListing('scout', scout);
      await addListing('welt', welt, { deleted: 1, duplicate: 1 });
      await similarityCache.initSimilarityCache();

      await listingsStorage.restoreListingsById(['welt']);
      await listingsStorage.deleteListingsById(['welt']);
      await listingsStorage.deactivateListings(['scout'], NOW);

      expect(await visible('welt')).toEqual({ manually_deleted: 1, hidden_as_duplicate: 0 });
    });

    it('brings nothing back when the user deletes the original', async () => {
      // Deleting says "not this flat", which is not the same as the flat leaving the market.
      await addListing('scout', scout);
      await addListing('welt', welt, { deleted: 1, duplicate: 1 });
      await similarityCache.initSimilarityCache();

      await listingsStorage.deleteListingsById(['scout'], true);

      expect((await visible('welt')).manually_deleted).toBe(1);
    });
  });
});
