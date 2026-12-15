/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';
import path from 'path';

/*
 * The listing actions the listing routes and the MCP listing tools share, against the production
 * schema - in particular the access check every one of them runs before the storage helpers, which
 * address a listing by id alone, write anything.
 */

const root = path.resolve('.');
const ALICE = { id: 'alice', isAdmin: false };
const BOB = { id: 'bob', isAdmin: false };
const CAROL = { id: 'carol', isAdmin: false };
const ADMIN = { id: 'root', isAdmin: true };

let db;
let demoMode;
let service;

beforeEach(async () => {
  demoMode = false;
  vi.resetModules();
  vi.doMock(root + '/lib/services/storage/settingsStorage.js', async (importOriginal) => ({
    ...(await importOriginal()),
    getSettings: async () => ({ demoMode }),
  }));
  vi.doMock(root + '/lib/services/similarity-check/similarityCache.js', () => ({
    addEntry: vi.fn(),
    readmitDuplicates: vi.fn(),
    removeEntry: vi.fn(),
  }));
  db = await (await import(root + '/test/helpers/testDb.js')).createTestDb();
  service = await import(root + '/lib/services/listings/listingActionService.js');
  const jobStorage = await import(root + '/lib/services/storage/jobStorage.js');

  await db.execute(`INSERT INTO users (id, username, password, is_admin)
    VALUES ('alice', 'alice', 'x', 0), ('bob', 'bob', 'x', 0), ('carol', 'carol', 'x', 0), ('root', 'root', 'x', 1)`);
  // Alice's job, shared with Bob. Carol has nothing to do with it.
  await jobStorage.upsertJob({
    jobId: 'job-1',
    userId: 'alice',
    name: 'Köln',
    provider: [],
    notificationAdapter: [],
    shareWithUsers: ['bob'],
  });
  for (const id of ['l1', 'l2']) {
    await db.execute(
      `INSERT INTO listings (id, hash, job_id, provider, title, link, currency, is_active)
       VALUES (?, ?, 'job-1', 'immoscout', ?, ?, 'EUR', 1)`,
      [id, `hash-${id}`, `Flat ${id}`, `https://www.immobilienscout24.de/expose/${id}`],
    );
  }
});

/** @param {string} id */
const row = async (id) => await db.get(`SELECT status, notes, manually_deleted FROM listings WHERE id = ?`, [id]);
/** @param {string} id @param {string} userId */
const isWatched = async (id, userId) =>
  (await db.get(`SELECT 1 FROM watch_list WHERE listing_id = ? AND user_id = ?`, [id, userId])) != null;

describe('setListingStatusFor', () => {
  it('marks the listing, in any case, and puts it on the watchlist', async () => {
    expect(await service.setListingStatusFor(ALICE, 'l1', 'Applied')).toEqual({ ok: true, status: 'applied' });
    // Stored with the moment it was set, which the overview sorts by.
    expect(JSON.parse((await row('l1')).status)).toMatchObject({ status: 'applied' });
    expect(await isWatched('l1', 'alice')).toBe(true);
  });

  it('clears the status without unwatching the listing', async () => {
    await service.setListingStatusFor(ALICE, 'l1', 'applied');
    expect(await service.setListingStatusFor(ALICE, 'l1', null)).toEqual({ ok: true, status: null });
    expect((await row('l1')).status).toBeNull();
    expect(await isWatched('l1', 'alice')).toBe(true);
  });

  it('lets someone the job was shared with mark it, on their own watchlist', async () => {
    expect((await service.setListingStatusFor(BOB, 'l1', 'rejected')).ok).toBe(true);
    expect(await isWatched('l1', 'bob')).toBe(true);
    expect(await isWatched('l1', 'alice')).toBe(false);
  });

  it('refuses an unknown status and a listing of somebody else, and writes nothing', async () => {
    expect(await service.setListingStatusFor(ALICE, 'l1', 'maybe')).toMatchObject({ ok: false, reason: 'invalid' });
    expect(await service.setListingStatusFor(CAROL, 'l1', 'applied')).toMatchObject({ ok: false, reason: 'forbidden' });
    expect((await row('l1')).status).toBeNull();
    expect(await isWatched('l1', 'carol')).toBe(false);
  });
});

describe('setListingNotesFor', () => {
  it('stores notes up to the cap and refuses anything longer', async () => {
    const full = 'x'.repeat(service.MAX_LISTING_NOTES_LENGTH);
    expect((await service.setListingNotesFor(ALICE, 'l1', full)).ok).toBe(true);
    expect(await service.setListingNotesFor(ALICE, 'l1', `${full}x`)).toMatchObject({ ok: false, code: 'tooLong' });
    expect((await row('l1')).notes).toBe(full);
  });

  it("refuses to write somebody else's notes", async () => {
    expect(await service.setListingNotesFor(CAROL, 'l1', 'mine now')).toMatchObject({ ok: false, reason: 'forbidden' });
    expect((await row('l1')).notes).toBeNull();
  });
});

describe('watching', () => {
  it('watches, unwatches and toggles, each saying what it did', async () => {
    expect((await service.watchListingFor(ALICE, 'l1')).ok).toBe(true);
    expect(await service.unwatchListingFor(ALICE, 'l1')).toEqual({ ok: true, changed: true });
    expect(await service.unwatchListingFor(ALICE, 'l1')).toEqual({ ok: true, changed: false });
    expect(await service.toggleListingWatchFor(ALICE, 'l1')).toEqual({ ok: true, watched: true });
    expect(await isWatched('l1', 'alice')).toBe(true);
  });

  it("refuses somebody else's listing", async () => {
    expect(await service.watchListingFor(CAROL, 'l1')).toMatchObject({ ok: false, reason: 'forbidden' });
    expect(await service.toggleListingWatchFor(CAROL, 'l1')).toMatchObject({ ok: false, reason: 'forbidden' });
  });
});

describe('deleteListingsFor', () => {
  it('hides by default, and removes for good on a hard delete - a hidden listing included', async () => {
    expect(await service.deleteListingsFor(ALICE, ['l1'])).toEqual({ ok: true, deleted: 1 });
    expect((await row('l1')).manually_deleted).toBe(1);
    expect(await service.deleteListingsFor(ALICE, ['l1'], { hard: true })).toEqual({ ok: true, deleted: 1 });
    expect(await row('l1')).toBeUndefined();
  });

  it('refuses a batch with one listing the user may not touch, and deletes none of it', async () => {
    await db.execute(`INSERT INTO jobs (id, user_id, name, enabled) VALUES ('carols', 'carol', 'Carol', 1)`);
    await db.execute(`INSERT INTO listings (id, hash, job_id, provider, title, link, currency, is_active)
       VALUES ('c1', 'hash-c1', 'carols', 'immoscout', 'Carol flat', 'https://www.immobilienscout24.de/expose/c1', 'EUR', 1)`);
    expect(await service.deleteListingsFor(ALICE, ['l1', 'c1'], { hard: true })).toMatchObject({
      ok: false,
      reason: 'forbidden',
    });
    expect(await row('l1')).toBeDefined();
    expect(await row('c1')).toBeDefined();
  });

  it('refuses everyone but an admin in demo mode', async () => {
    demoMode = true;
    expect(await service.deleteListingsFor(ALICE, ['l1'])).toMatchObject({ ok: false, reason: 'forbidden' });
    expect((await service.deleteListingsFor(ADMIN, ['l1'])).ok).toBe(true);
  });
});
