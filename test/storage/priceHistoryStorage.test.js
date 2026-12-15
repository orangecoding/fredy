/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

import { formatPriceChange } from '../../lib/utils/formatListing.js';
import { toPriceChangeListing } from '../../lib/notification/priceChangeMessage.js';

/**
 * The price tracking storage functions, run against a real database built by the real migrations.
 *
 * Worth its own suite rather than being folded into the service tests, which mock storage away: the
 * due query has to stay cheap and correctly bounded, and getting its predicates wrong is how a run
 * either re-probes the same handful of listings forever or walks the entire table in one go.
 */
describe('price history storage', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = 1_800_000_000_000;

  let db;
  let storage;

  beforeEach(async () => {
    vi.resetModules();
    const { addJobs, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addJobs('job-1');

    vi.doMock('../../lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));
    storage = await import('../../lib/services/storage/listingsStorage.js');
  });

  const addListing = async (
    id,
    { price = 1000, isActive = 1, deleted = 0, link = `https://x.de/${id}`, checked = null } = {},
  ) => {
    await db.execute(
      `INSERT INTO listings (id, job_id, provider, title, address, link, price, size, rooms, image_url, created_at,
                             is_active, manually_deleted, last_price_check_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id,
        'job-1',
        'immowelt',
        'flat',
        'Hauptstraße 1',
        link,
        price,
        60,
        2,
        `https://x.de/${id}.jpg`,
        NOW - 30 * DAY,
        isActive,
        deleted,
        checked,
      ],
    );
  };
  const setCharges = async (id, chargesIncluded, charges) =>
    await db.execute('UPDATE listings SET charges_included = ?, charges = ? WHERE id = ?', [
      chargesIncluded,
      charges,
      id,
    ]);
  const chargesOf = async (id) => await db.get('SELECT charges_included, charges FROM listings WHERE id = ?', [id]);
  const dueIds = async (opts = {}) =>
    (await storage.getListingsDueForPriceCheck({ now: NOW, ...opts })).map((row) => row.id);

  describe('getListingsDueForPriceCheck', () => {
    it('returns never-checked listings with everything the probe needs', async () => {
      await addListing('a');
      const [row] = await storage.getListingsDueForPriceCheck({ now: NOW });
      expect(row).toMatchObject({
        id: 'a',
        link: 'https://x.de/a',
        provider: 'immowelt',
        price: 1000,
        job_id: 'job-1',
      });
    });

    // A price change notification renders the listing from this row.
    it('returns the listing fields a price change notification shows', async () => {
      await addListing('a');
      const [row] = await storage.getListingsDueForPriceCheck({ now: NOW });
      const change = formatPriceChange({
        listing: { ...row, price: 1100 },
        oldPrice: 1000,
        newPrice: 1100,
        changePercent: 10,
        direction: 'up',
      });
      expect(toPriceChangeListing(change)).toMatchObject({
        title: 'Price increased: flat',
        address: 'Hauptstraße 1',
        size: '60 m²',
        rooms: '2 rooms',
      });
      // Price change notifications carry no photo.
      expect(row).not.toHaveProperty('image');
    });

    it('prices a change in the currency stored on the row', async () => {
      await addListing('a');
      await db.execute(`UPDATE listings SET currency = 'CHF' WHERE id = 'a'`);
      const [row] = await storage.getListingsDueForPriceCheck({ now: NOW });
      const change = formatPriceChange({
        listing: { ...row, price: 1100 },
        oldPrice: 1000,
        newPrice: 1100,
        changePercent: 10,
        direction: 'up',
      });
      expect(change).toMatchObject({ price: '1.100 CHF', oldPrice: '1.000 CHF', newPrice: '1.100 CHF' });
    });

    it('leaves out inactive and manually deleted listings', async () => {
      await addListing('active');
      await addListing('gone', { isActive: 0 });
      await addListing('hidden', { deleted: 1 });
      expect(await dueIds()).toEqual(['active']);
    });

    it('leaves out listings with no link to probe', async () => {
      await addListing('a', { link: null });
      expect(await dueIds()).toEqual([]);
    });

    it('only returns listings older than the staleness window', async () => {
      await addListing('fresh', { checked: NOW - 1 * DAY });
      await addListing('stale', { checked: NOW - 8 * DAY });
      expect(await dueIds({ staleAfterMs: 7 * DAY })).toEqual(['stale']);
    });

    // Never-probed first, then oldest first, so a listing cannot be starved by a busy instance
    // whose per-run limit never reaches the end of the table.
    it('puts never-checked listings first, then the least recently checked', async () => {
      await addListing('old', { checked: NOW - 30 * DAY });
      await addListing('never');
      await addListing('older', { checked: NOW - 60 * DAY });
      expect(await dueIds({ staleAfterMs: 7 * DAY })).toEqual(['never', 'older', 'old']);
    });

    it('honours the limit', async () => {
      await addListing('a');
      await addListing('b');
      await addListing('c');
      expect(await dueIds({ limit: 2 })).toHaveLength(2);
    });
  });

  describe('markListingsPriceChecked', () => {
    it('takes a listing out of the due set even though no price was found', async () => {
      await addListing('a');
      await storage.markListingsPriceChecked(['a'], NOW);
      expect(await dueIds({ staleAfterMs: 7 * DAY })).toEqual([]);
    });
  });

  describe('recordPriceObservation and applyPriceChange', () => {
    it('appends to the history and moves the listing to the new price', async () => {
      await addListing('a', { price: 1200 });
      await storage.recordPriceObservation('a', 1100, NOW, 'priceProbe');
      await storage.applyPriceChange('a', 1100, NOW);

      const row = await db.get('SELECT price, previous_price, price_changed_at FROM listings WHERE id = ?', ['a']);
      expect(row).toEqual({ price: 1100, previous_price: 1200, price_changed_at: NOW });
      expect(await storage.getPriceHistory('a')).toEqual([{ price: 1100, observed_at: NOW, source: 'priceProbe' }]);
    });

    it('forgets the stated charges of a rent quoted with them', async () => {
      await addListing('a', { price: 1400 });
      await setCharges('a', 1, 250);
      await storage.applyPriceChange('a', 1300, NOW);

      expect(await chargesOf('a')).toEqual({ charges_included: 1, charges: null });
    });

    it('keeps the charges stated beside a rent quoted without them', async () => {
      await addListing('a', { price: 900 });
      await setCharges('a', 0, 180);
      await storage.applyPriceChange('a', 850, NOW);

      expect(await chargesOf('a')).toEqual({ charges_included: 0, charges: 180 });
    });

    it('moves the price per square metre with the price', async () => {
      // Stored at 1000 for 60 m², which is 16.67 per square metre.
      await addListing('a', { price: 1000 });
      await db.execute('UPDATE listings SET price_per_sqm = 16.67 WHERE id = ?', ['a']);
      await storage.applyPriceChange('a', 900, NOW);

      expect((await db.get('SELECT price_per_sqm FROM listings WHERE id = ?', ['a'])).price_per_sqm).toBe(15);
    });

    it('leaves no price per square metre where the size cannot carry one', async () => {
      await addListing('unknown');
      await addListing('tiny');
      await db.execute('UPDATE listings SET size = NULL, price_per_sqm = 20 WHERE id = ?', ['unknown']);
      await db.execute('UPDATE listings SET size = 2, price_per_sqm = 500 WHERE id = ?', ['tiny']);
      await storage.applyPriceChange('unknown', 900, NOW);
      await storage.applyPriceChange('tiny', 900, NOW);

      const perSqm = async (id) =>
        (await db.get('SELECT price_per_sqm FROM listings WHERE id = ?', [id])).price_per_sqm;
      expect(await perSqm('unknown')).toBeNull();
      expect(await perSqm('tiny')).toBeNull();
    });

    it('refuses an unusable price rather than writing a zero', async () => {
      await addListing('a', { price: 1200 });
      await storage.recordPriceObservation('a', null, NOW, 'priceProbe');
      await storage.applyPriceChange('a', NaN, NOW);

      expect(await storage.getPriceHistory('a')).toEqual([]);
      expect((await db.get('SELECT price FROM listings WHERE id = ?', ['a'])).price).toBe(1200);
    });

    it('returns the history oldest first', async () => {
      await addListing('a');
      await storage.recordPriceObservation('a', 1000, NOW - 2 * DAY, 'x');
      await storage.recordPriceObservation('a', 900, NOW, 'x');
      await storage.recordPriceObservation('a', 950, NOW - 1 * DAY, 'x');
      expect((await storage.getPriceHistory('a')).map((row) => row.price)).toEqual([1000, 950, 900]);
    });
  });

  // The retention purge knows nothing about price history; the foreign key is what keeps the two
  // from drifting apart.
  it('drops a listing history along with the listing', async () => {
    await addListing('a');
    await storage.recordPriceObservation('a', 1000, NOW, 'x');
    await db.execute('DELETE FROM listings WHERE id = ?', ['a']);
    expect(await storage.getPriceHistory('a')).toEqual([]);
  });
});
