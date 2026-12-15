/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

/**
 * Reactivation is the only path in Fredy that sets `is_active` back to 1, and it exists because the
 * alive-checker guesses wrong often enough to lose a curated listing. These tests pin the two halves
 * that make the correction stick: the write clears everything the deactivation left behind, and the
 * nightly checker never gets the row handed to it again.
 */
describe('reactivateListings', () => {
  let db;
  let listingsStorage;
  let addEntry;

  const DAY = 24 * 60 * 60 * 1000;
  const NOW = 1_800_000_000_000;

  beforeEach(async () => {
    vi.resetModules();
    const { addJobs, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addJobs('job-1');

    addEntry = vi.fn();
    vi.doMock('../../lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn(), addEntry }));
    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  const addListing = async (
    id,
    { isActive = 0, inactiveSince = NOW - 30 * DAY, deleted = 0, failures = 3, manual = 0, lastCheckedAt = null } = {},
  ) =>
    await db.execute(
      `INSERT INTO listings (id, job_id, provider, link, title, is_active, manually_deleted, inactive_since,
                               active_check_failures, activity_is_manual, last_checked_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id,
        'job-1',
        'immoscout',
        `https://example.com/${id}`,
        'flat',
        isActive,
        deleted,
        inactiveSince,
        failures,
        manual,
        lastCheckedAt,
      ],
    );

  const read = async (id) => await db.get(`SELECT * FROM listings WHERE id = ?`, [id]);

  it('puts the listing back and clears every trace of the deactivation', async () => {
    await addListing('gone');

    await listingsStorage.reactivateListings(['gone']);

    const row = await read('gone');
    expect(row.is_active).toBe(1);
    // Left set, the retention purge would hard delete the row days later without anyone asking.
    expect(row.inactive_since).toBeNull();
    expect(row.active_check_failures).toBe(0);
    expect(row.activity_is_manual).toBe(1);
  });

  it('leaves listings the user soft-deleted alone', async () => {
    await addListing('hidden', { deleted: 1 });

    await listingsStorage.reactivateListings(['hidden']);

    // Undeleting is what /restore is for. Reactivating must not drag a row out of the hidden view.
    expect((await read('hidden')).is_active).toBe(0);
    expect((await read('hidden')).manually_deleted).toBe(1);
  });

  it('touches only the ids it was given', async () => {
    await addListing('gone');
    await addListing('other');

    await listingsStorage.reactivateListings(['gone']);

    expect((await read('other')).is_active).toBe(0);
    expect((await read('other')).activity_is_manual).toBe(0);
  });

  it('hands the listings that come back to the similarity cache', async () => {
    await addListing('gone');
    await addListing('hidden', { deleted: 1 });
    await addListing('online', { isActive: 1, inactiveSince: null });

    await listingsStorage.reactivateListings(['gone', 'hidden', 'online']);

    // Only the one that was gone: a hidden row stays hidden, and an active one is in the cache already.
    expect(addEntry).toHaveBeenCalledTimes(1);
    expect(addEntry).toHaveBeenCalledWith(
      expect.objectContaining({ job_id: 'job-1', provider: 'immoscout', title: 'flat' }),
    );
  });

  it('does nothing on an empty id list', async () => {
    await addListing('gone');

    await listingsStorage.reactivateListings([]);

    expect((await read('gone')).is_active).toBe(0);
  });
});
