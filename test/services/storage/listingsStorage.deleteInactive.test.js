/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

/**
 * The delete runs plain SQL, so the test backs the mocked SqliteConnection with a real
 * in-memory database instead of asserting on statement strings.
 */
let db;

vi.mock('../../../lib/services/similarity-check/similarityCache.js', () => ({
  removeEntry: () => {},
  isListingKnownAndAddIfNot: () => false,
  initSimilarityCache: () => {},
  startSimilarityCacheReloader: () => {},
  checkAndAddEntry: () => false,
}));

const addListing = async (id, jobId, isActive) =>
  await db.execute(`INSERT INTO listings (id, job_id, is_active, manually_deleted) VALUES (?, ?, ?, 0)`, [
    id,
    jobId,
    isActive,
  ]);

const remainingIds = async () => (await db.query(`SELECT id FROM listings ORDER BY id`)).map((row) => row.id);

describe('listingsStorage.deleteInactiveListingsByJobId', () => {
  let deleteInactiveListingsByJobId;

  beforeEach(async () => {
    vi.resetModules();
    const { addJobs, createTestDb } = await import('../../helpers/testDb.js');
    db = await createTestDb();
    await addJobs('demo-job', 'other-job');
    ({ deleteInactiveListingsByJobId } = await import('../../../lib/services/storage/listingsStorage.js'));
  });

  it('hard deletes only the inactive listings of the given job', async () => {
    await addListing('a', 'demo-job', 0);
    await addListing('b', 'demo-job', 1);
    await addListing('c', 'demo-job', null);
    await addListing('d', 'other-job', 0);

    await deleteInactiveListingsByJobId('demo-job');

    expect(await remainingIds()).toEqual(['b', 'c', 'd']);
  });

  it('is a no-op without a job id', async () => {
    await addListing('a', 'demo-job', 0);

    await deleteInactiveListingsByJobId(null);

    expect(await remainingIds()).toEqual(['a']);
  });
});
