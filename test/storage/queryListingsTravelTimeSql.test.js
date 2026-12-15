/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

/**
 * The travel time filter turns a mode name from the request into a column name. A whitelist keeps
 * anything else out, but a whitelist that maps to a column SQLite does not have would still be a
 * broken query - and against a mocked connection it would look fine.
 *
 * So this runs the real `queryListings` against a real in-memory database, and asserts on the rows
 * that come back. The same goes for the hydration afterwards, which is a second statement whose
 * results have to land on the right listings.
 */

let db;

vi.mock('../../lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));

const USER = 'user-1';

describe('queryListings travel time filter against a real database', () => {
  let listingsStorage;

  beforeEach(async () => {
    vi.resetModules();
    const { addUsers, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addUsers(USER);

    await db.execute(`INSERT INTO jobs (id, user_id, name, deal_type) VALUES (?, ?, ?, 'rent')`, [
      'job-1',
      USER,
      'Renting job',
    ]);

    const insertListing = (...values) =>
      db.execute(`INSERT INTO listings (id, job_id, price, title) VALUES (?, 'job-1', 900, ?)`, values);
    for (const id of ['near', 'far', 'car-only', 'unrouted']) {
      await insertListing(id, id);
    }

    const insertTime = (...values) =>
      db.execute(
        `INSERT INTO listing_travel_times
        (listing_id, label, origin_lat, origin_lng, transit_minutes, transit_transfers, car_minutes, is_estimate,
         reference_time, computed_at)
       VALUES (?, ?, 0, 0, ?, ?, ?, ?, 0, 0)`,
        values,
      );
    await insertTime('near', 'Home', 20, 1, 12, 1);
    await insertTime('near', 'Work', 55, 2, 30, 1);
    await insertTime('far', 'Home', 70, 3, 40, 1);
    // Reachable by road but not by timetable: exactly the case a NULL must not be read as a zero.
    await insertTime('car-only', 'Home', null, null, 18, 0);
    // 'unrouted' deliberately gets no row at all.

    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  /** @returns {string[]} The ids the query returned, sorted for a stable comparison. */
  const idsFor = async (travelTimeFilter) =>
    (await listingsStorage.queryListings({ userId: USER, pageSize: 100, travelTimeFilter })).result
      .map((row) => row.id)
      .sort();

  it('binds the whitelisted column without throwing', async () => {
    await expect(idsFor({ mode: 'transit', maxMinutes: 30 })).resolves.toBeInstanceOf(Array);
  });

  it('keeps only listings under the ceiling', async () => {
    expect(await idsFor({ mode: 'transit', maxMinutes: 30 })).toEqual(['near']);
    expect(await idsFor({ mode: 'transit', maxMinutes: 60 })).toEqual(['near']);
    expect(await idsFor({ mode: 'transit', maxMinutes: 90 })).toEqual(['far', 'near']);
  });

  it('matches any address when no label is given', async () => {
    // 'near' qualifies through Home at 20 minutes even though Work is 55.
    expect(await idsFor({ mode: 'transit', maxMinutes: 25 })).toEqual(['near']);
  });

  it('measures against one address when a label is given', async () => {
    expect(await idsFor({ mode: 'transit', maxMinutes: 25, label: 'Work' })).toEqual([]);
    expect(await idsFor({ mode: 'transit', maxMinutes: 60, label: 'Work' })).toEqual(['near']);
  });

  it('switches column with the mode', async () => {
    expect(await idsFor({ mode: 'car', maxMinutes: 20 })).toEqual(['car-only', 'near']);
  });

  it('never reads a missing time as a zero', async () => {
    // 'car-only' has no transit time at all, so no transit ceiling may ever match it.
    expect(await idsFor({ mode: 'transit', maxMinutes: 999 })).not.toContain('car-only');
  });

  it('ignores an unusable filter rather than emptying the page', async () => {
    // A mode outside the whitelist must not reach the SQL, and must not silently exclude everything.
    expect(await idsFor({ mode: 'teleport', maxMinutes: 5 })).toHaveLength(4);
    expect(await idsFor({ mode: 'transit', maxMinutes: 0 })).toHaveLength(4);
    expect(await idsFor(null)).toHaveLength(4);
  });

  it('hydrates each row with its own travel times, one entry per address', async () => {
    const rows = (await listingsStorage.queryListings({ userId: USER, pageSize: 100 })).result;
    const byId = new Map(rows.map((row) => [row.id, row]));

    // Two addresses must not turn one listing into two rows.
    expect(rows).toHaveLength(4);
    expect(byId.get('near').travelTimes).toHaveLength(2);
    expect(byId.get('near').travelTimes.find((entry) => entry.label === 'Home')).toMatchObject({
      transit: { minutes: 20, transfers: 1 },
      car: { minutes: 12, distanceMeters: null },
      estimate: true,
    });
    expect(byId.get('car-only').travelTimes[0].transit).toBeUndefined();
    expect(byId.get('car-only').travelTimes[0].estimate).toBe(false);
    expect(byId.get('unrouted').travelTimes).toBeUndefined();
  });

  it('carries the mode each address is measured in, so a card can lead with it', async () => {
    await db.execute(`UPDATE listing_travel_times SET estimate_mode = 'car' WHERE listing_id = 'car-only'`);

    const rows = (await listingsStorage.queryListings({ userId: USER, pageSize: 100 })).result;
    const byId = new Map(rows.map((row) => [row.id, row]));

    expect(byId.get('car-only').travelTimes[0].mode).toBe('car');
    // Written before the mode was recorded. Null rather than a guess: the UI falls back on its own.
    expect(byId.get('near').travelTimes[0].mode).toBeNull();
  });

  it('keeps the encoded driving route off list pages and puts it on the single listing', async () => {
    await db.execute(`UPDATE listing_travel_times SET car_geometry = 'abc' WHERE listing_id = 'near'`);

    const listed = (await listingsStorage.queryListings({ userId: USER, pageSize: 100 })).result.find(
      (r) => r.id === 'near',
    );
    expect(listed.travelTimes.every((entry) => entry.car?.geometry === undefined)).toBe(true);

    const single = await listingsStorage.getListingById('near', USER);
    expect(single.travelTimes.some((entry) => entry.car?.geometry === 'abc')).toBe(true);
  });
});

describe('the place a place type resolved to', () => {
  let listingsStorage;

  beforeEach(async () => {
    vi.resetModules();
    const { addUsers, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addUsers(USER);
    await db.execute(`INSERT INTO jobs (id, user_id) VALUES ('j1', ?)`, [USER]);
    await db.execute(`INSERT INTO listings (id, job_id) VALUES ('l1', 'j1')`);
    const insert = (...values) =>
      db.execute(
        `INSERT INTO listing_travel_times
        (listing_id, label, origin_lat, origin_lng, walk_minutes, origin_name, origin_ref, estimate_mode,
         is_estimate, reference_time, computed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)`,
        values,
      );
    await insert('l1', 'Groceries', 52.51, 13.4, 6, 'REWE', 'supermarket', 'walk', 0);
    await insert('l1', 'Work', 52.52, 13.41, 25, null, null, 'walk', 0);
    // Looked, and there is nothing of that kind for miles. -1 is this codebase's marker for that.
    await insert('l1', 'Pharmacy', -1, -1, null, null, 'pharmacy', 'walk', 0);

    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  it('reports which place was measured, so the page can show its working', async () => {
    const [row] = await listingsStorage.attachTravelTimes([{ id: 'l1' }]);
    const entry = row.travelTimes.find((candidate) => candidate.label === 'Groceries');

    expect(entry.place).toEqual({ name: 'REWE', lat: 52.51, lng: 13.4, category: 'supermarket' });
  });

  it('says nothing about a place for a named address, which is its own answer', async () => {
    const [row] = await listingsStorage.attachTravelTimes([{ id: 'l1' }]);
    const entry = row.travelTimes.find((candidate) => candidate.label === 'Work');

    expect(entry.place).toBeUndefined();
  });

  it('reports no place when the search found none', async () => {
    const [row] = await listingsStorage.attachTravelTimes([{ id: 'l1' }]);
    const entry = row.travelTimes.find((candidate) => candidate.label === 'Pharmacy');

    // A row exists so the listing stops being re-asked, but there is no supermarket in the Atlantic
    // to draw a pin on.
    expect(entry.place).toBeUndefined();
    expect(entry.walk).toBeUndefined();
  });
});

describe('how far through the travel-time backlog a user is', () => {
  let listingsStorage;

  beforeEach(async () => {
    vi.resetModules();
    const { addUsers, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addUsers(USER, 'someone-else');
    await db.execute('INSERT INTO jobs (id, user_id) VALUES (?, ?)', ['j1', USER]);
    await db.execute('INSERT INTO jobs (id, user_id) VALUES (?, ?)', ['j2', 'someone-else']);
    const add = (...values) =>
      db.execute(
        `INSERT INTO listings (id, job_id, is_active, manually_deleted, latitude, longitude, travel_times_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        values,
      );
    await add('done', 'j1', 1, 0, 52.5, 13.4, 1700000000);
    await add('waiting', 'j1', 1, 0, 52.5, 13.4, null);
    await add('also-waiting', 'j1', 1, 0, 52.5, 13.4, null);
    // None of these are listings the sweeper will ever visit, so none belong in the denominator.
    await add('inactive', 'j1', 0, 0, 52.5, 13.4, null);
    await add('deleted', 'j1', 1, 1, 52.5, 13.4, null);
    await add('ungeocoded', 'j1', 1, 0, null, null, null);
    await add('other-user', 'j2', 1, 0, 52.5, 13.4, null);

    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  it('counts only the listings the sweeper will actually reach', async () => {
    // A denominator that includes listings nothing will ever measure is a progress bar that never
    // finishes, which is worse than showing none at all.
    expect(await listingsStorage.getTravelTimeProgress(USER)).toEqual({ measured: 1, total: 3 });
  });

  it('answers zero rather than null for a user with nothing to measure', async () => {
    expect(await listingsStorage.getTravelTimeProgress('nobody')).toEqual({ measured: 0, total: 0 });
  });
});
