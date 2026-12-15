/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

/**
 * The dashboard KPI query used to pull every listing row of every accessible job into JS and sort
 * them there to produce two numbers, on the app's landing route. It is SQL now. These tests pin the
 * results against the definition the JS version used, including the even/odd median split.
 */
describe('getListingsKpisForJobIds', () => {
  let db;
  let listingsStorage;

  beforeEach(async () => {
    vi.resetModules();
    const { addUsers, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addUsers('job-owner');
    // The median per square metre is taken per deal type, so it joins the jobs table. These rows
    // exist for that join; the prices below never state a size, so the figure stays null and the
    // assertions here stay about the median price alone.
    await db.execute(`INSERT INTO jobs (user_id, id, deal_type) VALUES ('job-owner', 'job-1', 'rent')`);
    await db.execute(`INSERT INTO jobs (user_id, id, deal_type) VALUES ('job-owner', 'job-2', 'rent')`);

    vi.doMock('../../lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));
    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  let seq = 0;
  const add = async (price, { jobId = 'job-1', isActive = 1, deleted = 0, currency = 'EUR' } = {}) =>
    await db.execute(
      'INSERT INTO listings (id, job_id, price, currency, is_active, manually_deleted) VALUES (?,?,?,?,?,?)',
      [`l-${seq++}`, jobId, price, currency, isActive, deleted],
    );

  const kpis = async (jobIds = ['job-1']) => await listingsStorage.getListingsKpisForJobIds(jobIds);

  /**
   * The previous in-JS implementation, kept here as the oracle the SQL version must match.
   * @param {number[]} prices
   * @returns {number}
   */
  function referenceMedian(prices) {
    const sorted = [...prices].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  it('returns zeros without job ids', async () => {
    const empty = {
      numberOfListings: 0,
      numberOfActiveListings: 0,
      medianPriceOfListings: 0,
      currency: 'EUR',
      medianPriceSampleSize: 0,
      medianPricePerSqm: null,
    };
    expect(await kpis([])).toEqual(empty);
    expect(await listingsStorage.getListingsKpisForJobIds()).toEqual(empty);
  });

  it('rejects a numeric price range spanning currencies before it filters either amount', async () => {
    await add(1000);
    await add(1000000, { currency: 'PLN' });
    const message = 'Select one currency before filtering by price.';
    await expect(listingsStorage.queryListings({ minPrice: 500000, isAdmin: true })).rejects.toThrow(message);
    await expect(listingsStorage.deleteListingsByFilter({ minPrice: 500000, isAdmin: true })).rejects.toThrow(message);
    expect((await db.get('SELECT COUNT(1) AS cnt FROM listings WHERE manually_deleted = 0')).cnt).toBe(2);
  });

  it('does not count a listing without a price against a price range', async () => {
    await add(1000);
    await add(null, { currency: 'CHF' });
    expect((await listingsStorage.deleteListingsByFilter({ minPrice: 500, isAdmin: true })).changes).toBe(1);
  });

  it('leaves both medians out of a selection spanning currencies, and says so', async () => {
    await add(1000);
    await add(1000000, { currency: 'PLN' });
    expect(await kpis()).toMatchObject({
      numberOfListings: 2,
      medianPriceOfListings: null,
      currency: null,
      medianPriceSampleSize: 0,
      medianPricePerSqm: null,
    });
  });

  it('names the one currency a selection is priced in', async () => {
    await add(1400, { currency: 'CHF' });
    expect(await kpis()).toMatchObject({ medianPriceOfListings: 1400, currency: 'CHF' });
  });

  it('is not put off a median by a listing that has no price to compare', async () => {
    await add(1000);
    await add(null, { currency: 'CHF' });
    expect(await kpis()).toMatchObject({ medianPriceOfListings: 1000, currency: 'EUR' });
  });

  it('counts only active listings', async () => {
    await add(1000);
    await add(1100);
    await add(1200, { isActive: 0 });
    await add(1300, { isActive: null });
    expect((await kpis()).numberOfActiveListings).toBe(2);
  });

  it('counts every listing ever found, inactive ones included, but not deleted ones', async () => {
    // The dashboard prints this as "of N ever found" next to the active count.
    await add(1000);
    await add(1100, { isActive: 0 });
    await add(1200, { deleted: 1 });
    expect((await kpis()).numberOfListings).toBe(2);
  });

  it('reports how many priced listings the median price is taken over', async () => {
    await add(1000);
    await add(null);
    await add(1200, { isActive: 0 });
    expect((await kpis()).medianPriceSampleSize).toBe(2);
  });

  it('takes the middle value for an odd number of prices', async () => {
    const prices = [900, 1500, 1100];
    for (const p of prices) await add(p);
    expect((await kpis()).medianPriceOfListings).toBe(referenceMedian(prices));
    expect((await kpis()).medianPriceOfListings).toBe(1100);
  });

  it('averages the two middle values for an even number of prices', async () => {
    const prices = [900, 1000, 1200, 1500];
    for (const p of prices) await add(p);
    expect((await kpis()).medianPriceOfListings).toBe(referenceMedian(prices));
    expect((await kpis()).medianPriceOfListings).toBe(1100);
  });

  it('ignores listings without a price', async () => {
    const prices = [1000, 2000, 3000];
    for (const p of prices) await add(p);
    await add(null);
    await add(null);
    expect((await kpis()).medianPriceOfListings).toBe(referenceMedian(prices));
  });

  it('includes inactive listings in the median, matching the previous behaviour', async () => {
    const prices = [1000, 2000, 3000];
    await add(prices[0]);
    await add(prices[1], { isActive: 0 });
    await add(prices[2]);
    expect((await kpis()).medianPriceOfListings).toBe(referenceMedian(prices));
  });

  it('excludes hidden listings from both numbers', async () => {
    await add(1000);
    await add(50_000, { deleted: 1 });
    expect(await kpis()).toEqual({
      currency: 'EUR',
      numberOfListings: 1,
      numberOfActiveListings: 1,
      medianPriceOfListings: 1000,
      medianPriceSampleSize: 1,
      medianPricePerSqm: null,
    });
  });

  it('spans several jobs', async () => {
    const prices = [1000, 1200, 1400, 1600, 1800];
    await add(prices[0]);
    await add(prices[1]);
    await add(prices[2], { jobId: 'job-2' });
    await add(prices[3], { jobId: 'job-2' });
    await add(prices[4], { jobId: 'job-2' });
    expect(await kpis(['job-1', 'job-2'])).toEqual({
      currency: 'EUR',
      numberOfListings: 5,
      numberOfActiveListings: 5,
      medianPriceOfListings: referenceMedian(prices),
      medianPriceSampleSize: 5,
      medianPricePerSqm: null,
    });
  });

  it('reports a zero median when no listing has a price', async () => {
    await add(null);
    expect(await kpis()).toEqual({
      currency: 'EUR',
      numberOfListings: 1,
      numberOfActiveListings: 1,
      medianPriceOfListings: 0,
      medianPriceSampleSize: 0,
      medianPricePerSqm: null,
    });
  });

  it('agrees with the reference implementation over a larger random set', async () => {
    const prices = Array.from({ length: 201 }, () => Math.round(Math.random() * 5000) + 100);
    for (const p of prices) await add(p);
    expect((await kpis()).medianPriceOfListings).toBe(referenceMedian(prices));
  });
});
