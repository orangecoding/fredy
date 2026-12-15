/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

import { MIN_SAMPLE } from '../../../lib/services/listings/marketBenchmark.js';

/**
 * The benchmark against the real query rather than a stub of it.
 *
 * The module's own tests pin the arithmetic with a fake executor. What is left to prove is the half
 * that only SQL can get wrong: that the bounding box actually narrows to the neighbourhood, that a
 * purchase never lands in a rental's median, and that a soft-deleted duplicate does not get to vote
 * on what the area costs twice.
 */
describe('market benchmark against the listings table', () => {
  let db;
  let listingsStorage;

  /** Cologne cathedral. */
  const LAT = 50.9413;
  const LNG = 6.958;

  beforeEach(async () => {
    vi.resetModules();
    const { addUsers, createTestDb } = await import('../../helpers/testDb.js');
    db = await createTestDb();
    await addUsers('job-owner');
    await db.execute(`INSERT INTO jobs (user_id, id, deal_type) VALUES ('job-owner', 'rent-job', 'rent')`);
    await db.execute(`INSERT INTO jobs (user_id, id, deal_type) VALUES ('job-owner', 'buy-job', 'buy')`);

    vi.doMock('../../../lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));
    listingsStorage = await import('../../../lib/services/storage/listingsStorage.js');
  });

  /**
   * @param {string} id
   * @param {Object} options
   * @param {string} [options.jobId='rent-job']
   * @param {number} [options.price=500]
   * @param {number} [options.size=50]
   * @param {number} [options.km=1] Kilometres due north of the cathedral.
   * @param {number} [options.deleted=0]
   * @param {string} [options.currency='EUR']
   */
  const addListing = async (
    id,
    { jobId = 'rent-job', price = 500, size = 50, km = 1, deleted = 0, currency = 'EUR' } = {},
  ) =>
    await db.execute(
      `INSERT INTO listings (id, job_id, price, currency, size, latitude, longitude, manually_deleted, price_per_sqm)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      [id, jobId, price, currency, size, LAT + km / 111.32, LNG, deleted, price / size],
    );

  const rowOf = async (id) => await db.get(`SELECT * FROM listings WHERE id = ?`, [id]);

  /** The listing being measured, the way the pipeline hands it over. */
  const target = (overrides = {}) => ({ id: 'target', currency: 'EUR', latitude: LAT, longitude: LNG, ...overrides });

  it('writes the median, the sample size and the radius onto the listing', async () => {
    for (let index = 0; index < MIN_SAMPLE; index += 1) {
      await addListing(`neighbour-${index}`, { price: 500 });
    }
    await addListing('target', { price: 400 });

    await listingsStorage.applyMarketBenchmark('rent-job', [target()]);

    const row = await rowOf('target');
    expect(row.market_median_sqm).toBe(10);
    expect(row.market_sample_size).toBe(MIN_SAMPLE);
    expect(row.market_radius_km).toBe(5);
  });

  it('measures a purchase against the rents around it as well', async () => {
    for (let index = 0; index < MIN_SAMPLE; index += 1) {
      await addListing(`rental-${index}`, { price: 500 });
    }
    await addListing('target', { jobId: 'buy-job', price: 150000 });
    const measured = target();

    await listingsStorage.applyMarketBenchmark('buy-job', [measured]);

    const row = await rowOf('target');
    expect(row.rent_median_sqm).toBe(10);
    expect(row.rent_sample_size).toBe(MIN_SAMPLE);
    expect(row.rent_radius_km).toBe(5);
    // Rentals are plenty, purchases are not: the two halves are independent.
    expect(row.market_median_sqm).toBeNull();
    // The pipeline filters on the object it holds, so the figure has to be on it too.
    expect(measured.rent_median_sqm).toBe(10);
  });

  it('gives a rental no rent median of its own', async () => {
    for (let index = 0; index < MIN_SAMPLE; index += 1) {
      await addListing(`rental-${index}`, { price: 500 });
    }
    await addListing('target', { price: 400 });

    await listingsStorage.applyMarketBenchmark('rent-job', [target()]);

    expect((await rowOf('target')).rent_median_sqm).toBeNull();
  });

  it('leaves the columns empty when there is nothing worth comparing against', async () => {
    for (let index = 0; index < MIN_SAMPLE - 1; index += 1) {
      await addListing(`neighbour-${index}`);
    }
    await addListing('target');

    await listingsStorage.applyMarketBenchmark('rent-job', [target()]);

    const row = await rowOf('target');
    expect(row.market_median_sqm).toBeNull();
    expect(row.market_sample_size).toBeNull();
  });

  it('never measures a rental against purchase prices', async () => {
    // Enough purchases to satisfy the sample on their own, at three orders of magnitude more per
    // square metre. If the deal type were ignored the median would come out in the thousands.
    for (let index = 0; index < MIN_SAMPLE * 2; index += 1) {
      await addListing(`purchase-${index}`, { jobId: 'buy-job', price: 250000 });
    }
    for (let index = 0; index < MIN_SAMPLE; index += 1) {
      await addListing(`rental-${index}`, { price: 500 });
    }
    await addListing('target', { price: 480 });

    await listingsStorage.applyMarketBenchmark('rent-job', [target()]);

    expect((await rowOf('target')).market_median_sqm).toBe(10);
  });

  it('ignores soft-deleted rows, which are duplicates of listings already in the sample', async () => {
    for (let index = 0; index < MIN_SAMPLE; index += 1) {
      await addListing(`neighbour-${index}`, { price: 500 });
    }
    for (let index = 0; index < MIN_SAMPLE * 3; index += 1) {
      await addListing(`tombstone-${index}`, { price: 2000, deleted: 1 });
    }
    await addListing('target', { price: 500 });

    await listingsStorage.applyMarketBenchmark('rent-job', [target()]);

    expect((await rowOf('target')).market_median_sqm).toBe(10);
  });

  it('does not let a listing into the sample it is measured against', async () => {
    // Eight neighbours at 10 and the listing itself at 100. Counted, the median would move; the
    // outlier would partly hide itself.
    for (let index = 0; index < MIN_SAMPLE; index += 1) {
      await addListing(`neighbour-${index}`, { price: 500 });
    }
    await addListing('target', { price: 5000 });

    await listingsStorage.applyMarketBenchmark('rent-job', [target()]);

    expect((await rowOf('target')).market_median_sqm).toBe(10);
  });

  it('leaves a job with no deal type alone rather than guessing one', async () => {
    await db.execute(`INSERT INTO jobs (user_id, id, deal_type) VALUES ('job-owner', 'undecided', NULL)`);
    for (let index = 0; index < MIN_SAMPLE; index += 1) {
      await addListing(`neighbour-${index}`);
    }
    await addListing('target', { jobId: 'undecided' });

    await listingsStorage.applyMarketBenchmark('undecided', [target()]);

    expect((await rowOf('target')).market_median_sqm).toBeNull();
  });

  it('reports one median per square metre for the deal type with the most measured listings', async () => {
    for (let index = 0; index < 5; index += 1) {
      await addListing(`rental-${index}`, { price: 500 });
    }
    for (let index = 0; index < 3; index += 1) {
      await addListing(`purchase-${index}`, { jobId: 'buy-job', price: 250000 });
    }

    const kpis = await listingsStorage.getListingsKpisForJobIds(['rent-job', 'buy-job']);

    expect(kpis.medianPricePerSqm).toEqual({ dealType: 'rent', value: 10, sampleSize: 5 });
  });

  it('never benchmarks PLN against EUR listings in the same neighbourhood', async () => {
    for (let index = 0; index < MIN_SAMPLE; index++)
      await addListing(`eur-${index}`, { jobId: 'buy-job', price: 100000 });
    await addListing('pln-target', { jobId: 'buy-job', price: 1000000, currency: 'PLN' });
    const polish = () => target({ id: 'pln-target', currency: 'PLN' });
    await listingsStorage.applyMarketBenchmark('buy-job', [polish()]);
    expect((await rowOf('pln-target')).market_median_sqm).toBeNull();
    for (let index = 0; index < MIN_SAMPLE; index++) {
      await addListing(`pln-${index}`, { jobId: 'buy-job', price: 500000, currency: 'PLN' });
    }
    await listingsStorage.applyMarketBenchmark('buy-job', [polish()]);
    expect((await rowOf('pln-target')).market_median_sqm).toBe(10000);
    const kpis = await listingsStorage.getListingsKpisForJobIds(['buy-job']);
    expect(kpis.currency).toBeNull();
    expect(kpis.medianPriceOfListings).toBeNull();
    expect(kpis.medianPricePerSqm).toBeNull();
  });

  it('has no median per square metre before anything has a size', async () => {
    expect((await listingsStorage.getListingsKpisForJobIds(['rent-job'])).medianPricePerSqm).toBeNull();
    expect((await listingsStorage.getListingsKpisForJobIds([])).medianPricePerSqm).toBeNull();
  });
});
