/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

/**
 * Sorting the listings page by price per square metre, and where the listings without one end up.
 *
 * Against a real database because the part worth testing is the database's own ordering: SQLite
 * puts NULL first when ascending (PostgreSQL first when descending), so the cheapest-first view
 * used to open with every "price on request" listing. A mocked connection would only ever see the
 * statement string.
 */

let db;

vi.mock('../../lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));

const USER = 'user-1';

describe('queryListings sort order against a real database', () => {
  let listingsStorage;

  beforeEach(async () => {
    vi.resetModules();
    const { addUsers, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addUsers(USER);
    await db.execute(`INSERT INTO jobs (id, user_id, name, deal_type) VALUES ('job-1', ?, 'A job', 'buy')`, [USER]);

    const insert = (...values) =>
      db.execute(
        `INSERT INTO listings (id, job_id, price, size, price_per_sqm, title) VALUES (?, 'job-1', ?, ?, ?, ?)`,
        values,
      );
    // A big cheap house is the cheapest per square metre and still not the cheapest in total.
    await insert('big-house', 360000, 180, 2000, 'big-house');
    await insert('small-flat', 180000, 45, 4000, 'small-flat');
    await insert('middle', 240000, 80, 3000, 'middle');
    await insert('on-request', null, 70, null, 'on-request');
    await insert('no-size', 200000, null, null, 'no-size');

    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  /**
   * @param {Object} params
   * @returns {string[]}
   */
  const idsFrom = async (params) =>
    (await listingsStorage.queryListings({ userId: USER, pageSize: 100, ...params })).result.map((row) => row.id);

  it('orders by price per square metre, cheapest first, and puts the listings without one last', async () => {
    const ids = await idsFrom({ sortField: 'price_per_sqm', sortDir: 'asc' });

    expect(ids.slice(0, 3)).toEqual(['big-house', 'middle', 'small-flat']);
    expect(ids.slice(3).sort()).toEqual(['no-size', 'on-request']);
  });

  it('keeps the listings without a price per square metre last when descending', async () => {
    const ids = await idsFrom({ sortField: 'price_per_sqm', sortDir: 'desc' });

    expect(ids.slice(0, 3)).toEqual(['small-flat', 'middle', 'big-house']);
    expect(ids.slice(3).sort()).toEqual(['no-size', 'on-request']);
  });

  it('puts a listing without a price after the priced ones when sorting by price ascending', async () => {
    const ids = await idsFrom({ sortField: 'price', sortDir: 'asc' });

    expect(ids).toEqual(['small-flat', 'no-size', 'middle', 'big-house', 'on-request']);
  });
});
