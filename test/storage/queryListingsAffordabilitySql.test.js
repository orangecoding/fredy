/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';
import { affordabilityBandFor } from '../../lib/services/finance/listingFilter.js';
import { rentThresholds, statedChargesOnTop, verdictForRent } from '../../lib/services/finance/affordability.js';

/**
 * The sibling suite (queryListingsAffordability.test.js) asserts which SQL text and parameters
 * the affordability band produces, against a mocked connection. That proves the intent but not
 * that the statement actually runs: the band builds its parameter names by interpolation
 * (`@affMin_buy`, `@affMinEx_rent`, ...), and a name better-sqlite3 rejects, or a bound value it
 * refuses, would sail straight past a mock.
 *
 * So this suite runs the very same queryListings against a real in-memory SQLite database with a
 * minimal schema, and asserts on the rows that come back. If the binding is wrong, better-sqlite3
 * throws here rather than in production.
 */

let db;

// The connection singleton is replaced by a thin adapter over a real database handle.
vi.mock('../../lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));

const USER = 'user-1';

/** Prices chosen to sit on and around the band edges, including inside the fractional gap. */
const BUY_LISTINGS = [
  { id: 'buy-cheap', price: 120000 },
  { id: 'buy-at-ceiling', price: 263511.69669265934 },
  { id: 'buy-in-gap', price: 263511.8 },
  { id: 'buy-stretch', price: 290000 },
  { id: 'buy-far', price: 900000 },
  { id: 'buy-rental-priced', price: 900 },
  { id: 'buy-no-price', price: null },
];

const RENT_LISTINGS = [
  { id: 'rent-cheap', price: 700 },
  { id: 'rent-at-ceiling', price: 1120 },
  { id: 'rent-in-gap', price: 1120.5 },
  { id: 'rent-stretch', price: 1250 },
  { id: 'rent-far', price: 3000 },
];

describe('queryListings affordability band against a real database', () => {
  let listingsStorage;

  beforeEach(async () => {
    vi.resetModules();
    const { addUsers, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addUsers(USER);

    const insertJob = (...values) =>
      db.execute(`INSERT INTO jobs (id, user_id, name, shared_with_user, deal_type) VALUES (?, ?, ?, '[]', ?)`, values);
    await insertJob('job-buy', USER, 'Buying job', 'buy');
    await insertJob('job-rent', USER, 'Renting job', 'rent');

    const insertListing = (...values) =>
      db.execute(`INSERT INTO listings (id, job_id, price, title) VALUES (?, ?, ?, ?)`, values);
    for (const row of BUY_LISTINGS) {
      await insertListing(row.id, 'job-buy', row.price, row.id);
    }
    for (const row of RENT_LISTINGS) {
      await insertListing(row.id, 'job-rent', row.price, row.id);
    }

    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  /** @returns {string[]} The ids the query returned, sorted for a stable comparison. */
  const idsFor = async (affordabilityBand) =>
    (await listingsStorage.queryListings({ userId: USER, pageSize: 100, affordabilityBand })).result
      .map((row) => row.id)
      .sort();

  it('binds the interpolated parameter names without throwing', async () => {
    // The regression this whole file exists for: a name the database rejects would raise here.
    await expect(
      idsFor({
        buy: { min: 30000, minExclusive: 263511.69669265934, max: 290000 },
        rent: { minExclusive: 0, max: 1120 },
      }),
    ).resolves.toBeInstanceOf(Array);
  });

  it('applies each window only to listings of its own deal type', async () => {
    const ids = await idsFor({ buy: { min: 30000, max: 263511.69669265934 }, rent: { minExclusive: 0, max: 1120 } });

    // Buy rows judged by the buy window, rent rows by the rent window, and neither leaks into
    // the other despite sharing the one price column.
    expect(ids).toEqual(['buy-at-ceiling', 'buy-cheap', 'rent-at-ceiling', 'rent-cheap']);
  });

  it('drops listings of a deal type whose profile half is missing', async () => {
    expect(await idsFor({ buy: { min: 30000, max: 263511.69669265934 }, rent: null })).toEqual([
      'buy-at-ceiling',
      'buy-cheap',
    ]);
    expect(await idsFor({ buy: null, rent: { minExclusive: 0, max: 1120 } })).toEqual([
      'rent-at-ceiling',
      'rent-cheap',
    ]);
  });

  it('keeps a price in the fractional gap findable, matching the verdict chip', async () => {
    // A price above the affordable ceiling but below ceiling+1 gets a "stretch" chip, so the
    // stretch filter has to return it. The old inclusive `ceiling + 1` bound lost exactly this.
    const ids = await idsFor({
      buy: { min: 30000, minExclusive: 263511.69669265934, max: 290000 },
      rent: { minExclusive: 1120, max: 1250 },
    });
    expect(ids).toContain('buy-in-gap');
    expect(ids).toContain('rent-in-gap');
    // And the exclusive bound really is exclusive.
    expect(ids).not.toContain('buy-at-ceiling');
    expect(ids).not.toContain('rent-at-ceiling');
  });

  it('honours an open-ended upper bound instead of matching nothing', async () => {
    const ids = await idsFor({ buy: { min: 30000, minExclusive: 290000, max: null }, rent: null });
    expect(ids).toEqual(['buy-far']);
  });

  it('excludes rows without a price, which can never carry a verdict', async () => {
    const ids = await idsFor({ buy: { min: 0, max: 1000000 }, rent: null });
    expect(ids).not.toContain('buy-no-price');
  });

  it('keeps the purchase floor, so a rental-priced row in a buy job is not judged', async () => {
    const ids = await idsFor({ buy: { min: 30000, max: 1000000 }, rent: null });
    expect(ids).not.toContain('buy-rental-priced');
  });

  it('composes with an explicit price range rather than overwriting it', async () => {
    const result = await listingsStorage.queryListings({
      userId: USER,
      pageSize: 100,
      minPrice: 200000,
      affordabilityBand: { buy: { min: 30000, max: 263511.69669265934 }, rent: null },
    });
    // The band alone would also allow buy-cheap at 120.000; minPrice narrows it further.
    expect(result.result.map((row) => row.id)).toEqual(['buy-at-ceiling']);
  });

  describe('with listings in another currency', () => {
    beforeEach(async () => {
      await db.execute(`INSERT INTO listings (id, job_id, price, currency, title) VALUES (?, ?, ?, ?, ?)`, [
        'buy-francs',
        'job-buy',
        120000,
        'CHF',
        'buy-francs',
      ]);
    });

    const query = async (filters) => await listingsStorage.queryListings({ userId: USER, pageSize: 100, ...filters });
    const ids = async (filters) => (await query(filters)).result.map((row) => row.id).sort();

    it('carries the currency on every row', async () => {
      const byId = Object.fromEntries((await query({})).result.map((row) => [row.id, row.currency]));
      expect(byId['buy-francs']).toBe('CHF');
      expect(byId['buy-cheap']).toBe('EUR');
    });

    it('never counts francs as affordable in euros', async () => {
      expect(await idsFor({ buy: { min: 30000, max: 130000 }, rent: null })).toEqual(['buy-cheap']);
    });

    it('takes a price range only once the selection is down to one currency', async () => {
      await expect(query({ minPrice: 100000 })).rejects.toThrow('Select one currency before filtering by price.');
      expect(await ids({ minPrice: 100000, currencyFilter: 'CHF' })).toEqual(['buy-francs']);
      expect(await ids({ minPrice: 100000, maxPrice: 130000, currencyFilter: 'EUR' })).toEqual(['buy-cheap']);
    });

    it('needs no currency of its own when the band has already narrowed to euros', async () => {
      const band = { buy: { min: 30000, max: 130000 }, rent: null };
      expect(await ids({ minPrice: 100000, affordabilityBand: band })).toEqual(['buy-cheap']);
    });
  });

  it('reports a total that matches the filtered rows, so pagination stays honest', async () => {
    const band = { buy: { min: 30000, max: 263511.69669265934 }, rent: { minExclusive: 0, max: 1120 } };
    const result = await listingsStorage.queryListings({ userId: USER, pageSize: 100, affordabilityBand: band });
    expect(result.totalNumber).toBe(result.result.length);
    expect(result.totalNumber).toBe(4);
  });

  it('exposes the job deal type on each row for the verdict chips', async () => {
    const result = await listingsStorage.queryListings({ userId: USER, pageSize: 100 });
    const byId = Object.fromEntries(result.result.map((row) => [row.id, row.dealType]));
    expect(byId['buy-cheap']).toBe('buy');
    expect(byId['rent-cheap']).toBe('rent');
  });

  it('lets a shared user open a listing but rejects a foreign listing', async () => {
    await db.execute(
      `INSERT INTO users (id, username, password) VALUES ('owner-2', 'owner-2', 'x'), ('owner-3', 'owner-3', 'x')`,
    );
    await db.execute(`INSERT INTO jobs (id, user_id, name, shared_with_user, deal_type) VALUES (?, ?, ?, ?, 'rent')`, [
      'job-shared',
      'owner-2',
      'Shared job',
      JSON.stringify([USER]),
    ]);
    await db.execute(
      `INSERT INTO jobs (id, user_id, name, shared_with_user, deal_type) VALUES (?, ?, ?, '[]', 'rent')`,
      ['job-foreign', 'owner-3', 'Foreign job'],
    );
    await db.execute(`INSERT INTO listings (id, job_id, price, title) VALUES (?, ?, 900, ?)`, [
      'shared-listing',
      'job-shared',
      'Shared listing',
    ]);
    await db.execute(`INSERT INTO listings (id, job_id, price, title) VALUES (?, ?, 900, ?)`, [
      'foreign-listing',
      'job-foreign',
      'Foreign listing',
    ]);

    expect((await listingsStorage.getListingById('shared-listing', USER))?.id).toBe('shared-listing');
    expect(await listingsStorage.getListingById('foreign-listing', USER)).toBeNull();
  });

  /*
   * A rent quoted with the running charges in it is already warm, so it is held against the warm
   * ceilings - 1400 affordable, 1600 stretch, for the household the cold windows above (1120, 1280)
   * were taken from. Every other rent stays on the cold ones, including the rows whose portal never
   * said, which is every row stored before the column existed.
   */
  describe('a rent quoted with the charges', () => {
    const CHARGES_LISTINGS = [
      { id: 'cc-cheap', price: 1300, chargesIncluded: 1 },
      { id: 'cc-at-ceiling', price: 1400, chargesIncluded: 1 },
      { id: 'cc-in-gap', price: 1400.5, chargesIncluded: 1 },
      { id: 'cc-far', price: 1700, chargesIncluded: 1 },
      { id: 'hc-1300', price: 1300, chargesIncluded: 0 },
    ];

    /** The household behind the literal windows, for the tests that derive the band themselves. */
    const HOUSEHOLD = {
      personA: { label: 'A', enabled: true, age: 34, primaryIncome: 4000, secondaryIncome: 0 },
      livingCosts: 1400,
      renting: { nebenkostenPct: 25 },
    };

    const split = (cold, withCharges) => ({ buy: null, rent: { ...cold, chargesIncluded: withCharges } });

    beforeEach(async () => {
      const insert = (...values) =>
        db.execute(
          `INSERT INTO listings (id, job_id, price, charges_included, title) VALUES (?, 'job-rent', ?, ?, ?)`,
          values,
        );
      for (const row of CHARGES_LISTINGS) {
        await insert(row.id, row.price, row.chargesIncluded, row.id);
      }
    });

    it('holds it against the warm window, and every other rent against the cold one', async () => {
      expect(await idsFor(split({ minExclusive: 0, max: 1120 }, { minExclusive: 0, max: 1400 }))).toEqual([
        'cc-at-ceiling',
        'cc-cheap',
        'rent-at-ceiling',
        'rent-cheap',
      ]);
    });

    it('finds the stretch band on either basis, with the fractional gap on both', async () => {
      expect(await idsFor(split({ minExclusive: 1120, max: 1280 }, { minExclusive: 1400, max: 1600 }))).toEqual([
        'cc-in-gap',
        'rent-in-gap',
        'rent-stretch',
      ]);
    });

    it('finds the open-ended top band on either basis', async () => {
      expect(await idsFor(split({ minExclusive: 1280, max: null }, { minExclusive: 1600, max: null }))).toEqual([
        'cc-far',
        'hc-1300',
        'rent-far',
      ]);
    });

    it('still judges every row of the deal type by a window that carries no split', async () => {
      expect(await idsFor({ buy: null, rent: { minExclusive: 0, max: 1400 } })).toEqual([
        'cc-at-ceiling',
        'cc-cheap',
        'hc-1300',
        'rent-at-ceiling',
        'rent-cheap',
        'rent-in-gap',
        'rent-stretch',
      ]);
    });

    it('reports a total that matches the split rows, so pagination stays honest', async () => {
      const result = await listingsStorage.queryListings({
        userId: USER,
        pageSize: 100,
        affordabilityBand: split({ minExclusive: 0, max: 1120 }, { minExclusive: 0, max: 1400 }),
      });
      expect(result.totalNumber).toBe(4);
    });

    // The whole point of the split: a listing's chip and the filter that found it read the same
    // yardstick. Derived here from a real profile rather than from literal windows, so a band and a
    // verdict that drift apart fail no matter which of the two moved.
    it('agrees with the verdict chip for every rent, band by band', async () => {
      const thresholds = rentThresholds(HOUSEHOLD);
      const rents = await db.query(`SELECT id, price, charges_included FROM listings WHERE job_id = 'job-rent'`);

      for (const band of ['affordable', 'stretch', 'unaffordable']) {
        const expected = rents
          .filter(
            (row) => verdictForRent(row.price, thresholds, { chargesIncluded: row.charges_included === 1 }) === band,
          )
          .map((row) => row.id)
          .sort();
        expect(await idsFor(affordabilityBandFor(band, HOUSEHOLD)), band).toEqual(expected);
      }
    });

    it('hands the rent basis to the UI with every row', async () => {
      const row = (await listingsStorage.queryListings({ userId: USER, pageSize: 100 })).result.find(
        (r) => r.id === 'cc-cheap',
      );
      expect(row).toMatchObject({ charges_included: 1, charges: null });
      expect(await listingsStorage.getListingById('cc-cheap', USER)).toMatchObject({ charges_included: 1 });
    });
  });
  /*
   * A rent quoted cold whose advert states the charges beside it (issue #563) is warm once they are
   * added, so it is held against the warm window with them added, exactly as `verdictForRent` holds it.
   * A stated 0, or charges that swallow the rent, count as nothing stated, and those rows stay cold.
   */
  describe('a rent quoted cold with the charges stated', () => {
    const STATED_LISTINGS = [
      { id: 'st-in', price: 1150, chargesIncluded: 0, charges: 120 },
      { id: 'st-at-ceiling', price: 1200, chargesIncluded: 0, charges: 200 },
      { id: 'st-in-gap', price: 1200, chargesIncluded: 0, charges: 200.5 },
      { id: 'st-far', price: 1400, chargesIncluded: 0, charges: 300 },
      { id: 'st-unsaid', price: 1000, chargesIncluded: null, charges: 100 },
      { id: 'st-zero', price: 1000, chargesIncluded: 0, charges: 0 },
      { id: 'st-swallowing', price: 900, chargesIncluded: 0, charges: 900 },
      { id: 'st-included', price: 1300, chargesIncluded: 1, charges: 200 },
    ];

    const HOUSEHOLD = {
      personA: { label: 'A', enabled: true, age: 34, primaryIncome: 4000, secondaryIncome: 0 },
      livingCosts: 1400,
      renting: { nebenkostenPct: 25 },
    };

    beforeEach(async () => {
      for (const row of STATED_LISTINGS) {
        await db.execute(
          `INSERT INTO listings (id, job_id, price, charges_included, charges, title) VALUES (?, 'job-rent', ?, ?, ?, ?)`,
          [row.id, row.price, row.chargesIncluded, row.charges, row.id],
        );
      }
    });

    it('holds the rent plus the stated charges against the warm window', async () => {
      const band = { buy: null, rent: { minExclusive: 0, max: 1120, chargesIncluded: { minExclusive: 0, max: 1400 } } };
      expect(await idsFor(band)).toEqual([
        'rent-at-ceiling',
        'rent-cheap',
        'st-at-ceiling',
        'st-in',
        'st-included',
        'st-swallowing',
        'st-unsaid',
        'st-zero',
      ]);
    });

    it('finds the fractional gap of the warm window with the charges added', async () => {
      const band = {
        buy: null,
        rent: { minExclusive: 1120, max: 1280, chargesIncluded: { minExclusive: 1400, max: 1600 } },
      };
      expect(await idsFor(band)).toEqual(['rent-in-gap', 'rent-stretch', 'st-in-gap']);
    });

    it('agrees with the verdict chip for every rent, band by band', async () => {
      const thresholds = rentThresholds(HOUSEHOLD);
      const rents = await db.query(
        `SELECT id, price, charges_included, charges FROM listings WHERE job_id = 'job-rent'`,
      );

      for (const band of ['affordable', 'stretch', 'unaffordable']) {
        const expected = rents
          .filter(
            (row) =>
              verdictForRent(row.price, thresholds, {
                chargesIncluded: row.charges_included === 1,
                chargesOnTop: statedChargesOnTop(row),
              }) === band,
          )
          .map((row) => row.id)
          .sort();
        expect(await idsFor(affordabilityBandFor(band, HOUSEHOLD)), band).toEqual(expected);
      }
    });
  });
});
