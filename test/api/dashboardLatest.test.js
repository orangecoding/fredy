/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { facadeModuleFor, facadeOver } from '../helpers/testDb.js';

/**
 * The two reads behind the dashboard's "what came in" panels. Both interpolate their own LIMIT and
 * both cut day buckets in local time, so they run against a real in-memory database here: the
 * clamping and the date arithmetic are the parts that break silently.
 */

let db;

vi.mock('../../lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));

/** Midday, so shifting by whole days never crosses a boundary by accident. */
const NOW = new Date('2026-07-25T12:00:00').getTime();

/** Epoch ms for `offset` days before NOW, at midday. */
const daysAgo = (offset) => {
  const date = new Date(NOW);
  date.setDate(date.getDate() - offset);
  return date.getTime();
};

describe('the dashboard listing reads', () => {
  let listingsStorage;
  let addListing;

  beforeEach(async () => {
    db = new Database(':memory:');
    await facadeOver(db);
    db.exec(`
      CREATE TABLE listings (
        id TEXT PRIMARY KEY,
        job_id TEXT,
        title TEXT,
        address TEXT,
        price REAL,
        currency TEXT NOT NULL DEFAULT 'EUR',
        size REAL,
        rooms REAL,
        price_per_sqm REAL,
        image_url TEXT,
        provider TEXT,
        market_median_sqm REAL,
        market_sample_size INTEGER,
        market_radius_km REAL,
        rent_median_sqm REAL,
        rent_sample_size INTEGER,
        rent_radius_km REAL,
        created_at INTEGER,
        manually_deleted INTEGER DEFAULT 0,
        is_active INTEGER DEFAULT 1
      );
    `);
    const insert = db.prepare(
      `INSERT INTO listings (id, job_id, title, address, price, size, rooms, price_per_sqm, image_url,
                             provider, market_median_sqm, market_sample_size, market_radius_km,
                             created_at, manually_deleted, is_active)
       VALUES (@id, @jobId, @title, @address, @price, @size, @rooms, @pricePerSqm, @imageUrl,
               @provider, @marketMedianSqm, @marketSampleSize, @marketRadiusKm,
               @createdAt, @manuallyDeleted, @isActive)`,
    );
    let seq = 0;
    addListing = ({ jobId = 'job-1', createdAt = NOW, manuallyDeleted = 0, isActive = 1, title = null } = {}) => {
      const id = `l${seq++}`;
      insert.run({
        id,
        jobId,
        title: title ?? id,
        address: 'Somewhere 1',
        price: 900,
        size: 60,
        rooms: 2,
        pricePerSqm: 15,
        imageUrl: null,
        provider: 'immoscout',
        marketMedianSqm: 17.5,
        marketSampleSize: 24,
        marketRadiusKm: 1.5,
        createdAt,
        manuallyDeleted,
        isActive,
      });
      return id;
    };

    vi.resetModules();
    vi.doMock(
      '../../lib/services/storage/db.js',
      facadeModuleFor(() => db),
    );
    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  afterEach(() => db.close());

  describe('getLatestListingsForJobIds', () => {
    const latest = async (jobIds, limit) => await listingsStorage.getLatestListingsForJobIds(jobIds, limit);

    it('returns the newest first, because the panel answers "what came in"', async () => {
      const oldest = addListing({ createdAt: daysAgo(5) });
      const middle = addListing({ createdAt: daysAgo(2) });
      const newest = addListing({ createdAt: daysAgo(0) });

      expect((await latest(['job-1'])).map((row) => row.id)).toEqual([newest, middle, oldest]);
    });

    it('leaves out an inactive listing, which is already gone', async () => {
      const active = addListing({ createdAt: daysAgo(3) });
      addListing({ createdAt: daysAgo(1), isActive: 0 });

      expect((await latest(['job-1'])).map((row) => row.id)).toEqual([active]);
    });

    it('leaves out a soft-deleted listing, which the user no longer sees', async () => {
      const kept = addListing({ createdAt: daysAgo(3) });
      addListing({ createdAt: daysAgo(1), manuallyDeleted: 1 });

      expect((await latest(['job-1'])).map((row) => row.id)).toEqual([kept]);
    });

    it('reads only the jobs it was given', async () => {
      const mine = addListing({ jobId: 'job-1' });
      addListing({ jobId: 'other' });

      expect((await latest(['job-1'])).map((row) => row.id)).toEqual([mine]);
    });

    it('returns nothing without querying when there is no job to read', async () => {
      addListing({});
      expect(await latest([])).toEqual([]);
      expect(await latest(null)).toEqual([]);
    });

    it('honours a limit inside the allowed range', async () => {
      for (let i = 0; i < 5; i++) {
        addListing({ createdAt: daysAgo(i) });
      }
      expect(await latest(['job-1'], 3)).toHaveLength(3);
    });

    it('falls back to four, one row of photo cards, for a limit that is not a whole number in range', async () => {
      for (let i = 0; i < 12; i++) {
        addListing({ createdAt: daysAgo(i) });
      }
      for (const limit of [0, -1, 999, '8', 8.5, null, undefined, NaN]) {
        expect(await latest(['job-1'], limit), `limit ${String(limit)}`).toHaveLength(4);
      }
    });

    it('carries the columns the panel renders', async () => {
      addListing({ title: 'Altbau mit Balkon' });
      const [row] = await latest(['job-1']);

      expect(Object.keys(row).sort()).toEqual(
        [
          'address',
          'created_at',
          'currency',
          'id',
          'image_url',
          'job_id',
          'market_median_sqm',
          'market_radius_km',
          'market_sample_size',
          'price',
          'price_per_sqm',
          'provider',
          'rent_median_sqm',
          'rent_radius_km',
          'rent_sample_size',
          'rooms',
          'size',
          'title',
        ].sort(),
      );
      expect(row.title).toBe('Altbau mit Balkon');
      // The portal and the market comparison, which the photo cards print under the price.
      expect(row.provider).toBe('immoscout');
      expect(row.market_median_sqm).toBe(17.5);
    });
  });

  describe('getListingActivityPerJob', () => {
    const activity = async (jobIds, days) => await listingsStorage.getListingActivityPerJob(jobIds, days, NOW);

    it('gives a job that found nothing a full series of zeroes rather than no row at all', async () => {
      const result = await activity(['quiet-job']);

      expect(result['quiet-job']).toEqual({ perDay: [0, 0, 0, 0, 0, 0, 0], total: 0 });
    });

    it('reports exactly seven days, the last of them today', async () => {
      addListing({ createdAt: daysAgo(0) });
      addListing({ createdAt: daysAgo(6) });
      addListing({ createdAt: daysAgo(7) });

      const { perDay, total } = (await activity(['job-1']))['job-1'];

      expect(perDay).toHaveLength(7);
      expect(perDay.at(-1)).toBe(1);
      expect(perDay[0]).toBe(1);
      expect(total).toBe(2);
    });

    it('counts each job on its own', async () => {
      addListing({ jobId: 'job-1', createdAt: daysAgo(0) });
      addListing({ jobId: 'job-1', createdAt: daysAgo(0) });
      addListing({ jobId: 'job-2', createdAt: daysAgo(1) });
      addListing({ jobId: 'not-asked-for', createdAt: daysAgo(1) });

      const result = await activity(['job-1', 'job-2']);

      expect(Object.keys(result).sort()).toEqual(['job-1', 'job-2']);
      expect(result['job-1'].perDay.at(-1)).toBe(2);
      expect(result['job-2'].perDay.at(-2)).toBe(1);
      expect(result['job-1'].total).toBe(2);
    });

    it('ignores soft-deleted listings', async () => {
      addListing({ createdAt: daysAgo(1) });
      addListing({ createdAt: daysAgo(1), manuallyDeleted: 1 });

      expect((await activity(['job-1']))['job-1'].total).toBe(1);
    });

    it('returns nothing without querying when there is no job to read', async () => {
      addListing({});
      expect(await activity([])).toEqual({});
      expect(await activity(null)).toEqual({});
    });

    it('honours a different span and falls back to seven for a nonsensical one', async () => {
      expect((await activity(['job-1'], 14))['job-1'].perDay).toHaveLength(14);
      expect((await activity(['job-1'], 0))['job-1'].perDay).toHaveLength(7);
      expect((await activity(['job-1'], -3))['job-1'].perDay).toHaveLength(7);
    });
  });
});
