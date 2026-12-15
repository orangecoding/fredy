/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

/**
 * Callers hand these functions unbounded id lists - the nightly alive-checker passes every listing
 * that went offline. A single `IN (?, ?, ...)` over that list exceeds SQLite's bound-parameter
 * limit and throws, losing the whole batch. These run against a real database so the limit is the
 * real one rather than a mock's opinion.
 */
describe('listing id batches larger than the SQLite parameter limit', () => {
  let db;
  let listingsStorage;

  /** Comfortably above SQLITE_MAX_VARIABLE_NUMBER in older builds (999) and a multiple of chunks. */
  const BATCH = 2500;

  beforeEach(async () => {
    vi.resetModules();
    const { addUsers, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addUsers('u1');
    await db.execute(`INSERT INTO jobs (id, user_id) VALUES ('job-1', 'u1')`);
    // Many rows per statement: one round trip per row would make every test wait on PostgreSQL.
    await db.withTransaction(async (tx) => {
      for (let start = 0; start < BATCH; start += 500) {
        const rows = Array.from({ length: Math.min(500, BATCH - start) }, (_, k) => start + k);
        await tx.execute(
          `INSERT INTO listings (id, hash, job_id, title, address, price) VALUES ${rows.map(() => '(?, ?, ?, ?, ?, ?)').join(', ')}`,
          rows.flatMap((i) => [`id-${i}`, `hash-${i}`, 'job-1', `Flat ${i}`, `Street ${i}`, 1000 + i]),
        );
      }
    });

    vi.doMock('../../lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));
    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  const allIds = () => Array.from({ length: BATCH }, (_, i) => `id-${i}`);
  const countWhere = async (clause) => (await db.get(`SELECT COUNT(*) AS c FROM listings WHERE ${clause}`)).c;

  it('deactivates every listing in one oversized batch', async () => {
    await listingsStorage.deactivateListings(allIds());
    expect(await countWhere('is_active = 0')).toBe(BATCH);
  });

  it('soft deletes every listing in one oversized batch', async () => {
    await listingsStorage.deleteListingsById(allIds());
    expect(await countWhere('manually_deleted = 1')).toBe(BATCH);
  });

  it('hard deletes every listing in one oversized batch', async () => {
    await listingsStorage.deleteListingsById(allIds(), true);
    expect(await countWhere('1 = 1')).toBe(0);
  });

  it('restores every listing in one oversized batch', async () => {
    await listingsStorage.deleteListingsById(allIds());
    await listingsStorage.restoreListingsById(allIds());
    expect(await countWhere('manually_deleted = 0')).toBe(BATCH);
  });

  it('is all-or-nothing: a failure inside the batch leaves nothing half-applied', async () => {
    const ids = allIds();
    // Force a failure partway through: the update of the second batch throws.
    const original = db.withTransaction;
    let runs = 0;
    db.withTransaction = (fn) =>
      original.call(db, (tx) =>
        fn({
          ...tx,
          query: tx.query,
          execute: async (sql, params) => {
            if (/SET is_active = 0/.test(sql) && ++runs > 1) throw new Error('boom');
            return await tx.execute(sql, params);
          },
        }),
      );
    try {
      await expect(listingsStorage.deactivateListings(ids)).rejects.toThrow(/boom/);
    } finally {
      db.withTransaction = original;
    }
    expect(await countWhere('is_active = 0')).toBe(0);
  });

  it('still handles small batches and empty input', async () => {
    await listingsStorage.deactivateListings(['id-0', 'id-1']);
    expect(await countWhere('is_active = 0')).toBe(2);
    expect(await listingsStorage.deleteListingsById([])).toBeUndefined();
    expect(await listingsStorage.restoreListingsById([])).toBeUndefined();
  });
});
