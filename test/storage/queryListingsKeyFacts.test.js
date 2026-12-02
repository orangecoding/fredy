/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';

import { registerSqlFunctions } from '../../lib/services/storage/sqlFunctions.js';

/**
 * The key facts of the overview filter (price, price per square metre, living space, rooms, place)
 * against a real database.
 *
 * Real SQLite because two of the things worth testing are SQLite's: that NULL drops out of a bound
 * instead of passing it, and that the place rule runs as a function inside the WHERE clause, where
 * the count, the page and the bulk delete all read it.
 */

let db;

vi.mock('../../lib/services/storage/SqliteConnection.js', () => ({
  default: {
    query: (sql, params) => db.prepare(sql).all(params ?? {}),
    execute: (sql, params) => db.prepare(sql).run(params ?? {}),
    withTransaction: (fn) => db.transaction(fn)(db),
  },
}));
vi.mock('../../lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));

const USER = 'user-1';

describe('queryListings by key facts against real SQLite', () => {
  let listingsStorage;
  // Imported after the module reset alongside the storage, so `instanceof` compares the same class.
  let MixedCurrencyError;

  beforeEach(async () => {
    db = new Database(':memory:');
    registerSqlFunctions(db);
    db.exec(`
      CREATE TABLE jobs (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        name TEXT,
        shared_with_user TEXT DEFAULT '[]',
        deal_type TEXT
      );
      CREATE TABLE listings (
        id TEXT PRIMARY KEY,
        job_id TEXT,
        provider TEXT,
        address TEXT,
        price REAL,
        currency TEXT NOT NULL DEFAULT 'EUR',
        size REAL,
        rooms INTEGER,
        price_per_sqm REAL,
        title TEXT,
        link TEXT,
        status TEXT,
        distances TEXT,
        created_at INTEGER DEFAULT 0,
        published_at INTEGER,
        is_active INTEGER DEFAULT 1,
        manually_deleted INTEGER DEFAULT 0
      );
      CREATE TABLE watch_list (id TEXT PRIMARY KEY, listing_id TEXT, user_id TEXT);
      CREATE TABLE listing_attachments (
        id TEXT PRIMARY KEY,
        listing_id TEXT NOT NULL,
        filename TEXT,
        mime_type TEXT,
        size INTEGER,
        content BLOB,
        created_at INTEGER
      );
      CREATE TABLE listing_travel_times (
        listing_id TEXT NOT NULL,
        label TEXT NOT NULL,
        transit_minutes INTEGER,
        car_minutes INTEGER,
        bike_minutes INTEGER,
        walk_minutes INTEGER,
        estimate_mode TEXT,
        is_estimate INTEGER NOT NULL DEFAULT 1,
        reference_time INTEGER,
        computed_at INTEGER,
        PRIMARY KEY (listing_id, label)
      );
    `);
    db.prepare(`INSERT INTO jobs (id, user_id, name, deal_type) VALUES ('job-1', ?, 'Taunus', 'buy')`).run(USER);
    db.prepare(`INSERT INTO jobs (id, user_id, name, deal_type) VALUES ('job-ch', ?, 'Zürich', 'buy')`).run(USER);

    const insert = db.prepare(
      `INSERT INTO listings (id, job_id, address, price, currency, size, rooms, price_per_sqm)
       VALUES (@id, @job, @address, @price, @currency, @size, @rooms, @sqm)`,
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
    insert.run(row('fischbach', 'Kelkheim (Taunus), Fischbach', 549000, 131.5, 5));
    insert.run(row('hornau', 'Kelkheim (Taunus), Hornau', 528000, 126, 4.5));
    insert.run(row('too-dear', 'Kelkheim (Taunus), Mitte', 790000, 160, 6));
    insert.run(row('too-small', 'Kelkheim (Taunus), Münster', 420000, 95, 3));
    insert.run(row('no-size', 'Kelkheim (Taunus), Eppenhain', 480000, null, null));
    insert.run(row('on-request', 'Kelkheim (Taunus), Ruppertshain', null, 140, 5));
    insert.run(row('hofheim', 'Hofheim am Taunus, Marxheim', 575000, 149, 6));
    insert.run(row('bilk', 'Fleher Straße 1, 40223 Düsseldorf, Bilk', 350000, 80, 3));
    insert.run(row('unterbilk', '40217 Düsseldorf, Unterbilk', 360000, 82, 3));
    insert.run(row('oelberg', 'Am Ölberg 3, 65779 Kelkheim', 610000, 150, 5));
    insert.run(row('no-address', null, 300000, 100, 4));
    insert.run(row('zurich', 'Seefeld, 8008 Zürich', 1200000, 120, 4.5, { job: 'job-ch', currency: 'CHF' }));

    vi.resetModules();
    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
    ({ MixedCurrencyError } = await import('../../lib/errors.js'));
  });

  afterEach(() => db.close());

  /**
   * @param {Object} params
   * @returns {string[]}
   */
  const idsFrom = (params) =>
    listingsStorage
      .queryListings({ userId: USER, pageSize: 100, ...params })
      .result.map((row) => row.id)
      .sort();

  describe('ranges', () => {
    it('keeps the houses under a price ceiling with at least the asked space and rooms', () => {
      expect(idsFrom({ jobIdFilter: 'job-1', maxPrice: 600000, minSize: 120, minRooms: 3 })).toEqual([
        'fischbach',
        'hofheim',
        'hornau',
      ]);
    });

    it('drops a listing that does not state the bounded figure', () => {
      const ids = idsFrom({ jobIdFilter: 'job-1', minSize: 1 });

      expect(ids).not.toContain('no-size');
      expect(ids).toContain('on-request');
    });

    it('keeps a listing without a price when only its size is bounded', () => {
      expect(idsFrom({ jobIdFilter: 'job-1', minSize: 135, maxSize: 145 })).toEqual(['on-request']);
    });

    it('takes half rooms as they are', () => {
      expect(idsFrom({ jobIdFilter: 'job-1', minRooms: 4.5, maxRooms: 4.5 })).toEqual(['hornau']);
    });

    it('bounds the price per square metre', () => {
      expect(idsFrom({ jobIdFilter: 'job-1', maxPricePerSqm: 4000 })).toEqual(['hofheim', 'no-address']);
    });

    it('matches nothing when the lower bound is above the upper one', () => {
      expect(idsFrom({ jobIdFilter: 'job-1', minPrice: 600000, maxPrice: 500000 })).toEqual([]);
    });
  });

  describe('places', () => {
    it('matches a place as a whole word of the address, so Bilk does not catch Unterbilk', () => {
      expect(idsFrom({ places: ['Bilk'] })).toEqual(['bilk']);
    });

    it('ignores case beyond ASCII', () => {
      expect(idsFrom({ places: ['ölberg'] })).toEqual(['oelberg']);
    });

    it('takes a listing in any of several places', () => {
      expect(idsFrom({ places: ['Hofheim', 'Unterbilk'] })).toEqual(['hofheim', 'unterbilk']);
    });

    it('drops a listing without an address', () => {
      expect(idsFrom({ jobIdFilter: 'job-1', places: ['Kelkheim'] })).not.toContain('no-address');
    });

    it('combines with the ranges', () => {
      expect(idsFrom({ places: ['Kelkheim'], maxPrice: 600000, minSize: 120 })).toEqual(['fischbach', 'hornau']);
    });
  });

  describe('currencies', () => {
    it('refuses a price per square metre bound across currencies, as it does a price bound', () => {
      expect(() => listingsStorage.queryListings({ userId: USER, maxPricePerSqm: 5000 })).toThrow(MixedCurrencyError);
      expect(() => listingsStorage.queryListings({ userId: USER, maxPrice: 600000 })).toThrow(MixedCurrencyError);
    });

    it('takes a money bound across currencies once a currency is picked', () => {
      expect(idsFrom({ maxPrice: 1500000, currencyFilter: 'CHF' })).toEqual(['zurich']);
    });

    it('does not ask for a currency for size or rooms', () => {
      expect(idsFrom({ minSize: 120, minRooms: 4.5, maxRooms: 4.5 })).toEqual(['hornau', 'zurich']);
    });

    it('lists the currencies of a selection, the most common first, whatever currency or price is asked', () => {
      expect(listingsStorage.getListingCurrencies({ userId: USER })).toEqual(['EUR', 'CHF']);
      expect(
        listingsStorage.getListingCurrencies({ userId: USER, currencyFilter: 'CHF', maxPrice: 100, maxPricePerSqm: 1 }),
      ).toEqual(['EUR', 'CHF']);
      expect(listingsStorage.getListingCurrencies({ userId: USER, jobIdFilter: 'job-ch' })).toEqual(['CHF']);
    });

    it('lists the currencies of what the other filters leave', () => {
      expect(listingsStorage.getListingCurrencies({ userId: USER, places: ['Zürich'] })).toEqual(['CHF']);
    });
  });

  describe('the bulk delete', () => {
    it('deletes exactly what the page shows for the same filter', () => {
      const filters = { userId: USER, places: ['Kelkheim'], maxPrice: 600000, minRooms: 4 };
      const shown = idsFrom(filters);

      const { changes } = listingsStorage.deleteListingsByFilter(filters);
      const deleted = db
        .prepare('SELECT id FROM listings WHERE manually_deleted = 1 ORDER BY id')
        .all()
        .map((row) => row.id);

      expect(shown).toEqual(['fischbach', 'hornau']);
      expect(deleted).toEqual(shown);
      expect(changes).toBe(shown.length);
    });
  });
});
