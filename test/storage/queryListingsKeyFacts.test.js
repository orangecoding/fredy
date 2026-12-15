/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

/**
 * The key facts of the overview filter (price, price per square metre, living space, rooms, place)
 * against a real database.
 *
 * Real SQLite because two of the things worth testing are SQLite's: that NULL drops out of a bound
 * instead of passing it, and that the place rule runs as a function inside the WHERE clause, where
 * the count, the page and the bulk delete all read it.
 */

let db;

vi.mock('../../lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));

const USER = 'user-1';

describe('queryListings by key facts against a real database', () => {
  let listingsStorage;
  // Imported after the module reset alongside the storage, so `instanceof` compares the same class.
  let MixedCurrencyError;

  beforeEach(async () => {
    vi.resetModules();
    const { addUsers, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addUsers(USER);
    await db.execute(`INSERT INTO jobs (id, user_id, name, deal_type) VALUES ('job-1', ?, 'Taunus', 'buy')`, [USER]);
    await db.execute(`INSERT INTO jobs (id, user_id, name, deal_type) VALUES ('job-ch', ?, 'Zürich', 'buy')`, [USER]);

    const insert = (params) =>
      db.execute(
        `INSERT INTO listings (id, job_id, address, price, currency, size, rooms, price_per_sqm)
       VALUES (@id, @job, @address, @price, @currency, @size, @rooms, @sqm)`,
        params,
      );
    const row = (id, address, price, size, rooms, extra = {}) => ({
      id,
      job: 'job-1',
      address,
      price,
      currency: 'EUR',
      size,
      rooms,
      sqm: price != null && size != null ? price / size : null,
      ...extra,
    });
    await insert(row('fischbach', 'Kelkheim (Taunus), Fischbach', 549000, 131.5, 5));
    await insert(row('hornau', 'Kelkheim (Taunus), Hornau', 528000, 126, 4.5));
    await insert(row('too-dear', 'Kelkheim (Taunus), Mitte', 790000, 160, 6));
    await insert(row('too-small', 'Kelkheim (Taunus), Münster', 420000, 95, 3));
    await insert(row('no-size', 'Kelkheim (Taunus), Eppenhain', 480000, null, null));
    await insert(row('on-request', 'Kelkheim (Taunus), Ruppertshain', null, 140, 5));
    await insert(row('hofheim', 'Hofheim am Taunus, Marxheim', 575000, 149, 6));
    await insert(row('bilk', 'Fleher Straße 1, 40223 Düsseldorf, Bilk', 350000, 80, 3));
    await insert(row('unterbilk', '40217 Düsseldorf, Unterbilk', 360000, 82, 3));
    await insert(row('oelberg', 'Am Ölberg 3, 65779 Kelkheim', 610000, 150, 5));
    await insert(row('no-address', null, 300000, 100, 4));
    await insert(row('zurich', 'Seefeld, 8008 Zürich', 1200000, 120, 4.5, { job: 'job-ch', currency: 'CHF' }));

    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
    ({ MixedCurrencyError } = await import('../../lib/errors.js'));
  });

  /**
   * @param {Object} params
   * @returns {string[]}
   */
  const idsFrom = async (params) =>
    (await listingsStorage.queryListings({ userId: USER, pageSize: 100, ...params })).result
      .map((row) => row.id)
      .sort();

  describe('ranges', () => {
    it('keeps the houses under a price ceiling with at least the asked space and rooms', async () => {
      expect(await idsFrom({ jobIdFilter: 'job-1', maxPrice: 600000, minSize: 120, minRooms: 3 })).toEqual([
        'fischbach',
        'hofheim',
        'hornau',
      ]);
    });

    it('drops a listing that does not state the bounded figure', async () => {
      const ids = await idsFrom({ jobIdFilter: 'job-1', minSize: 1 });

      expect(ids).not.toContain('no-size');
      expect(ids).toContain('on-request');
    });

    it('keeps a listing without a price when only its size is bounded', async () => {
      expect(await idsFrom({ jobIdFilter: 'job-1', minSize: 135, maxSize: 145 })).toEqual(['on-request']);
    });

    it('takes half rooms as they are', async () => {
      expect(await idsFrom({ jobIdFilter: 'job-1', minRooms: 4.5, maxRooms: 4.5 })).toEqual(['hornau']);
    });

    it('bounds the price per square metre', async () => {
      expect(await idsFrom({ jobIdFilter: 'job-1', maxPricePerSqm: 4000 })).toEqual(['hofheim', 'no-address']);
    });

    it('matches nothing when the lower bound is above the upper one', async () => {
      expect(await idsFrom({ jobIdFilter: 'job-1', minPrice: 600000, maxPrice: 500000 })).toEqual([]);
    });
  });

  describe('places', () => {
    it('matches a place as a whole word of the address, so Bilk does not catch Unterbilk', async () => {
      expect(await idsFrom({ places: ['Bilk'] })).toEqual(['bilk']);
    });

    it('ignores case beyond ASCII', async () => {
      expect(await idsFrom({ places: ['ölberg'] })).toEqual(['oelberg']);
    });

    it('takes a listing in any of several places', async () => {
      expect(await idsFrom({ places: ['Hofheim', 'Unterbilk'] })).toEqual(['hofheim', 'unterbilk']);
    });

    it('drops a listing without an address', async () => {
      expect(await idsFrom({ jobIdFilter: 'job-1', places: ['Kelkheim'] })).not.toContain('no-address');
    });

    it('combines with the ranges', async () => {
      expect(await idsFrom({ places: ['Kelkheim'], maxPrice: 600000, minSize: 120 })).toEqual(['fischbach', 'hornau']);
    });
  });

  describe('currencies', () => {
    it('refuses a price per square metre bound across currencies, as it does a price bound', async () => {
      await expect(listingsStorage.queryListings({ userId: USER, maxPricePerSqm: 5000 })).rejects.toThrow(
        MixedCurrencyError,
      );
      await expect(listingsStorage.queryListings({ userId: USER, maxPrice: 600000 })).rejects.toThrow(
        MixedCurrencyError,
      );
    });

    it('takes a money bound across currencies once a currency is picked', async () => {
      expect(await idsFrom({ maxPrice: 1500000, currencyFilter: 'CHF' })).toEqual(['zurich']);
    });

    it('does not ask for a currency for size or rooms', async () => {
      expect(await idsFrom({ minSize: 120, minRooms: 4.5, maxRooms: 4.5 })).toEqual(['hornau', 'zurich']);
    });

    it('lists the currencies of a selection, the most common first, whatever currency or price is asked', async () => {
      expect(await listingsStorage.getListingCurrencies({ userId: USER })).toEqual(['EUR', 'CHF']);
      expect(
        await listingsStorage.getListingCurrencies({
          userId: USER,
          currencyFilter: 'CHF',
          maxPrice: 100,
          maxPricePerSqm: 1,
        }),
      ).toEqual(['EUR', 'CHF']);
      expect(await listingsStorage.getListingCurrencies({ userId: USER, jobIdFilter: 'job-ch' })).toEqual(['CHF']);
    });

    it('lists the currencies of what the other filters leave', async () => {
      expect(await listingsStorage.getListingCurrencies({ userId: USER, places: ['Zürich'] })).toEqual(['CHF']);
    });
  });

  describe('the bulk delete', () => {
    it('deletes exactly what the page shows for the same filter', async () => {
      const filters = { userId: USER, places: ['Kelkheim'], maxPrice: 600000, minRooms: 4 };
      const shown = await idsFrom(filters);

      const { changes } = await listingsStorage.deleteListingsByFilter(filters);
      const deleted = (await db.query('SELECT id FROM listings WHERE manually_deleted = 1 ORDER BY id')).map(
        (row) => row.id,
      );

      expect(shown).toEqual(['fischbach', 'hornau']);
      expect(deleted).toEqual(shown);
      expect(changes).toBe(shown.length);
    });
  });
});
