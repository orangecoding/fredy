/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';

import { TOUR_LISTINGS, TOUR_PROVIDER_LINKS } from '../../../lib/services/tour/tourData.js';

/*
 * A real SQLite database built by running every migration, rather than a recording double. What is
 * under test is that the example data really disappears - through the job's cascade into listings,
 * price history and travel times - and a mock would only prove that a DELETE was sent.
 */

const root = path.resolve('.');

/** @type {import('better-sqlite3').Database} */
let db;
/** @type {{demoMode: boolean}} */
let globalSettings;
/** @type {typeof import('../../../lib/services/tour/tourService.js')} */
let tour;

/** Providers the way `getProviders()` hands them over. */
const PROVIDERS = [
  { metaInformation: { id: 'immoscout', name: 'ImmoScout24' } },
  { metaInformation: { id: 'immowelt', name: 'Immowelt' } },
  { metaInformation: { id: 'kleinanzeigen', name: 'Kleinanzeigen' } },
  { metaInformation: { id: 'wgGesucht', name: 'WG-Gesucht' } },
];

const addUser = async (id, isAdmin = false) =>
  await db.execute(`INSERT INTO users (id, username, password, last_login, is_admin) VALUES (?, ?, 'x', 0, ?)`, [
    id,
    id,
    isAdmin ? 1 : 0,
  ]);

const listingCount = async (jobId) => (await db.get(`SELECT COUNT(1) AS n FROM listings WHERE job_id = ?`, [jobId])).n;
const jobRow = async (jobId) => await db.get(`SELECT * FROM jobs WHERE id = ?`, [jobId]);
const storedTourSetting = async (userId) => {
  const row = await db.get(`SELECT value FROM settings WHERE name = 'onboarding_tour' AND user_id = ?`, [userId]);
  return row == null ? null : JSON.parse(row.value);
};

beforeEach(async () => {
  globalSettings = { demoMode: false };

  vi.resetModules();
  vi.doMock(root + '/lib/services/storage/settingsStorage.js', async (importOriginal) => ({
    ...(await importOriginal()),
    getSettings: async () => globalSettings,
  }));
  vi.doMock(root + '/lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));

  db = await (await import(root + '/test/helpers/testDb.js')).createTestDb();
  tour = await import(root + '/lib/services/tour/tourService.js');
});

afterEach(async () => {
  vi.doUnmock(root + '/lib/services/storage/db.js');
  vi.doUnmock(root + '/lib/services/storage/settingsStorage.js');
  vi.doUnmock(root + '/lib/services/similarity-check/similarityCache.js');
});

describe('tour offer', () => {
  it('is offered to an account that has never been asked', async () => {
    await addUser('u1');
    expect(await tour.getTourState('u1')).toEqual({ status: null, offer: true, jobId: null, listingId: null });
  });

  it('is not offered again once it was answered, whatever the answer', async () => {
    await addUser('u1');
    await addUser('u2');
    await tour.declineTour('u1');
    await tour.startTour('u2', PROVIDERS);
    await tour.finishTour('u2', 'completed');

    expect(await tour.getTourState('u1')).toMatchObject({ status: 'declined', offer: false });
    expect(await tour.getTourState('u2')).toMatchObject({ status: 'completed', offer: false });
  });

  it('is never offered on a demo instance', async () => {
    await addUser('u1');
    globalSettings.demoMode = true;
    expect((await tour.getTourState('u1')).offer).toBe(false);
  });
});

describe('starting the tour', () => {
  it('lends the account a disabled example job with every example listing', async () => {
    await addUser('u1');
    const { jobId, listingId } = await tour.startTour('u1', PROVIDERS, 1_000_000);

    expect(jobId).toBe(tour.tourJobId('u1'));
    const job = await jobRow(jobId);
    expect(job.user_id).toBe('u1');
    // Disabled keeps it away from the scheduler, the tracker and the price observations.
    expect(job.enabled).toBe(0);
    expect(await listingCount(jobId)).toBe(TOUR_LISTINGS.length);

    const providers = JSON.parse(job.provider).map((provider) => provider.id);
    expect(providers.sort()).toEqual(Object.keys(TOUR_PROVIDER_LINKS).sort());

    expect(await tour.getTourState('u1')).toEqual({ status: 'running', offer: false, jobId, listingId });
    expect(await storedTourSetting('u1')).toMatchObject({ status: 'running', startedAt: 1_000_000, listingId });
  });

  it('spreads the listings over two weeks, so the dashboard trend has a shape and a previous week', async () => {
    await addUser('u1');
    const now = Date.UTC(2026, 8, 28, 12);
    const { jobId } = await tour.startTour('u1', PROVIDERS, now);
    const ages = (await db.query(`SELECT created_at FROM listings WHERE job_id = ?`, [jobId])).map(
      (row) => (now - row.created_at) / (24 * 60 * 60 * 1000),
    );
    expect(ages.every((age) => age >= 0 && age < 14)).toBe(true);
    expect(ages.filter((age) => age < 7).length).toBeGreaterThan(ages.filter((age) => age >= 7).length);
    expect(ages.some((age) => age >= 7)).toBe(true);
    expect((await jobRow(jobId)).last_run_at).toBeLessThan(now);
    expect((await jobRow(jobId)).last_run_at).toBeGreaterThan(now - 60 * 60 * 1000);
  });

  it('keeps the listing the detail step opens the newest of all', async () => {
    const [featured, ...others] = TOUR_LISTINGS;
    expect(others.every((listing) => listing.publishedHoursAgo > featured.publishedHoursAgo)).toBe(true);
  });

  it('fills in internet and mobile coverage, stamped fresh so the sweeper leaves it alone', async () => {
    await addUser('u1');
    const { jobId } = await tour.startTour('u1', PROVIDERS, 1_000_000);
    const rows = await db.query(
      `SELECT connectivity, connectivity_max_down, connectivity_fiber, connectivity_mobile, connectivity_at FROM listings WHERE job_id = ?`,
      [jobId],
    );
    expect(rows.every((row) => row.connectivity_at === 1_000_000 && row.connectivity_max_down > 0)).toBe(true);
    expect(rows.some((row) => row.connectivity_fiber === 1)).toBe(true);
    expect(rows.some((row) => row.connectivity_fiber === 0)).toBe(true);
    const first = JSON.parse(rows[0].connectivity);
    expect(first).toMatchObject({ source: 'de-bba', mobile: { bestTech: expect.any(String) } });
    expect(rows.every((row) => row.connectivity_mobile > 0)).toBe(true);
  });

  it('opens the detail step on the first example listing, by its row id', async () => {
    await addUser('u1');
    const { listingId } = await tour.startTour('u1', PROVIDERS);
    const row = await db.get(`SELECT hash, title FROM listings WHERE id = ?`, [listingId]);
    expect(row).toEqual({ hash: TOUR_LISTINGS[0].id, title: TOUR_LISTINGS[0].title });
  });

  it('stamps the listings as checked, so no probe visits the portal front pages they link to', async () => {
    await addUser('u1');
    const { jobId } = await tour.startTour('u1', PROVIDERS, 1_000_000);
    const rows = await db.query(`SELECT last_checked_at, last_price_check_at FROM listings WHERE job_id = ?`, [jobId]);
    expect(rows.every((row) => row.last_checked_at === 1_000_000 && row.last_price_check_at === 1_000_000)).toBe(true);
  });

  it('starts over rather than doubling the data when started twice', async () => {
    await addUser('u1');
    await tour.startTour('u1', PROVIDERS);
    const { jobId } = await tour.startTour('u1', PROVIDERS);
    expect(await listingCount(jobId)).toBe(TOUR_LISTINGS.length);
    expect((await db.get(`SELECT COUNT(1) AS n FROM jobs`)).n).toBe(1);
  });
});

describe('ending the tour', () => {
  it.each(['completed', 'cancelled'])('removes the job and every listing when %s', async (outcome) => {
    await addUser('u1');
    const { jobId } = await tour.startTour('u1', PROVIDERS);
    // Rows hanging off the listings must go with them, not only the listings themselves.
    const listingId = (await db.get(`SELECT id FROM listings WHERE job_id = ?`, [jobId])).id;
    await db.execute(
      `INSERT INTO listing_price_history (id, listing_id, price, observed_at) VALUES ('ph-1', ?, 900, 1)`,
      [listingId],
    );

    expect(await tour.finishTour('u1', outcome)).toEqual({ wasRunning: true, removed: true });

    expect(await jobRow(jobId)).toBeUndefined();
    expect(await listingCount(jobId)).toBe(0);
    expect((await db.get(`SELECT COUNT(1) AS n FROM listing_price_history`)).n).toBe(0);
    expect(await storedTourSetting('u1')).toMatchObject({ status: outcome });
  });

  it('does not turn a completed tour into a cancelled one when a late beacon arrives', async () => {
    await addUser('u1');
    await tour.startTour('u1', PROVIDERS);
    await tour.finishTour('u1', 'completed');
    expect(await tour.finishTour('u1', 'cancelled')).toEqual({ wasRunning: false, removed: false });
    expect((await storedTourSetting('u1')).status).toBe('completed');
  });

  it('refuses an outcome it does not know', async () => {
    await addUser('u1');
    await expect(tour.finishTour('u1', 'exploded')).rejects.toThrow(TypeError);
  });

  it('leaves the account real jobs alone', async () => {
    await addUser('u1');
    await db.execute(`INSERT INTO jobs (id, user_id, name, enabled) VALUES ('real', 'u1', 'Mine', 1)`);
    await tour.startTour('u1', PROVIDERS);
    await tour.finishTour('u1', 'cancelled');
    expect(await jobRow('real')).toBeDefined();
  });

  it('cancels a running tour when its session logs out, and does nothing for anybody else', async () => {
    await addUser('u1');
    await addUser('u2');
    await tour.startTour('u1', PROVIDERS);
    await tour.declineTour('u2');

    await tour.cancelTourOnLogout('u1');
    await tour.cancelTourOnLogout('u2');
    await tour.cancelTourOnLogout(null);

    expect(await jobRow(tour.tourJobId('u1'))).toBeUndefined();
    expect((await storedTourSetting('u1')).status).toBe('cancelled');
    expect((await storedTourSetting('u2')).status).toBe('declined');
  });
});

describe('resetting the tour', () => {
  it('removes a running tour and makes the account new again', async () => {
    await addUser('u1');
    await tour.startTour('u1', PROVIDERS);
    await tour.resetTour('u1');
    expect(await jobRow(tour.tourJobId('u1'))).toBeUndefined();
    expect(await storedTourSetting('u1')).toBeNull();
    expect((await tour.getTourState('u1')).offer).toBe(true);
  });
});

describe('cleaning up abandoned tours', () => {
  it('removes a tour that outlived its time and keeps one still in progress', async () => {
    await addUser('old');
    await addUser('fresh');
    const now = 10 * tour.TOUR_TTL_MS;
    await tour.startTour('old', PROVIDERS, now - tour.TOUR_TTL_MS - 1);
    await tour.startTour('fresh', PROVIDERS, now - 1000);

    expect(await tour.cleanupAbandonedTours({ now })).toBe(1);

    expect(await jobRow(tour.tourJobId('old'))).toBeUndefined();
    expect((await storedTourSetting('old')).status).toBe('cancelled');
    expect(await listingCount(tour.tourJobId('fresh'))).toBe(TOUR_LISTINGS.length);
    expect((await storedTourSetting('fresh')).status).toBe('running');
  });

  it('removes an example job whose tour is no longer running', async () => {
    await addUser('u1');
    await tour.startTour('u1', PROVIDERS);
    // What a process dying between the two writes of finishTour would leave behind.
    await db.execute(`UPDATE settings SET value = ? WHERE name = 'onboarding_tour' AND user_id = 'u1'`, [
      JSON.stringify({ status: 'completed' }),
    ]);

    expect(await tour.cleanupAbandonedTours()).toBe(1);
    expect(await jobRow(tour.tourJobId('u1'))).toBeUndefined();
  });

  it('never touches a job that merely shares the prefix but belongs to somebody else', async () => {
    await addUser('u1');
    await addUser('u2');
    await db.execute(`INSERT INTO jobs (id, user_id, name, enabled) VALUES ('tour-u1', 'u2', 'Not a tour', 1)`);

    expect(await tour.cleanupAbandonedTours()).toBe(0);
    expect(await tour.removeTourData('u1')).toBe(false);
    expect(await jobRow('tour-u1')).toBeDefined();
  });
});

describe('tour job ids', () => {
  it('recognises tour jobs by their prefix only', async () => {
    expect(tour.isTourJob(tour.tourJobId('abc'))).toBe(true);
    expect(tour.isTourJob('demo-job')).toBe(false);
    expect(tour.isTourJob(null)).toBe(false);
    expect(tour.isTourJob(undefined)).toBe(false);
  });

  it('builds the provider list only from providers the tour has listings for', async () => {
    expect(tour.buildTourProviderList(PROVIDERS).map((provider) => provider.id)).toEqual([
      'immoscout',
      'immowelt',
      'kleinanzeigen',
    ]);
    expect(tour.buildTourProviderList(undefined)).toEqual([]);
  });
});

describe('example data', () => {
  it('only uses providers it knows a link for, and hashes that are unique', async () => {
    for (const listing of TOUR_LISTINGS) {
      expect(TOUR_PROVIDER_LINKS).toHaveProperty(listing.provider);
    }
    expect(new Set(TOUR_LISTINGS.map((listing) => listing.id)).size).toBe(TOUR_LISTINGS.length);
  });

  it('gives every listing a picture the app ships itself', async () => {
    const publicDir = path.join(root, 'public');
    for (const listing of TOUR_LISTINGS) {
      expect(listing.image, listing.id).toMatch(/^\/tour\/[a-z0-9-]+\.svg$/);
      expect(fs.existsSync(path.join(publicDir, listing.image)), listing.image).toBe(true);
    }
  });

  it('places every listing on the map', async () => {
    for (const listing of TOUR_LISTINGS) {
      expect(Number.isFinite(listing.latitude) && Number.isFinite(listing.longitude)).toBe(true);
    }
  });
});
