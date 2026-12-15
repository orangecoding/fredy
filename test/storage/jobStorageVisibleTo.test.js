/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';
import path from 'path';

/*
 * The job list and the dashboard asked for every job of the instance and filtered in the route, so a
 * user with one job paid for counting the listings of all of them. Against the real schema, because
 * the point is what the database does: which rows come back, and whether the count reads the table
 * at all (SQLite's plan only).
 */

const root = path.resolve('.');

let db;
let jobStorage;

beforeEach(async () => {
  vi.resetModules();
  db = await (await import(root + '/test/helpers/testDb.js')).createTestDb();
  jobStorage = await import(root + '/lib/services/storage/jobStorage.js');

  await db.execute(
    `INSERT INTO users (id, username, password, is_admin) VALUES ('alice', 'alice', 'x', 0), ('bob', 'bob', 'x', 0)`,
  );
  await db.execute(`INSERT INTO jobs (id, user_id, name, enabled, shared_with_user)
      VALUES ('alice-job', 'alice', 'A', 1, '[]'),
             ('bob-job', 'bob', 'B', 0, '[]'),
             ('bob-shared', 'bob', 'C', 1, '["alice"]')`);
});

const ids = (jobs) => jobs.map((job) => job.id);

describe('getJobs visibleTo', () => {
  it('returns only what a user owns or was given', async () => {
    expect(ids(await jobStorage.getJobs({ includeDisabled: true, visibleTo: { id: 'alice' } }))).toEqual([
      'alice-job',
      'bob-shared',
    ]);
  });

  it('returns everything for an admin', async () => {
    expect(ids(await jobStorage.getJobs({ includeDisabled: true, visibleTo: { id: 'root', isAdmin: true } }))).toEqual([
      'alice-job',
      'bob-job',
      'bob-shared',
    ]);
  });

  it('still leaves out disabled jobs unless asked for them', async () => {
    expect(ids(await jobStorage.getJobs({ visibleTo: { id: 'bob' } }))).toEqual(['bob-shared']);
  });

  it('is unchanged without it, for the scheduler and the crons', async () => {
    expect(ids(await jobStorage.getJobs())).toEqual(['alice-job', 'bob-shared']);
  });
});

describe('the per-job listing count', () => {
  it.skipIf(process.env.TEST_PG_URL)('is answered from an index without reading the rows', async () => {
    const plan = (
      await db.query(
        `EXPLAIN QUERY PLAN
         SELECT COUNT(1) FROM listings l WHERE l.job_id = ? AND l.is_active = 1 AND l.manually_deleted = 0`,
        ['alice-job'],
      )
    )
      .map((row) => row.detail)
      .join('\n');
    expect(plan).toMatch(/COVERING INDEX idx_listings_job_visible/);
  });
});

describe('queryJobs sorting', () => {
  it('orders jobs by how many active listings they found, either way round', async () => {
    await db.execute(`INSERT INTO listings (id, job_id, is_active, manually_deleted)
        VALUES ('l1', 'bob-shared', 1, 0), ('l2', 'bob-shared', 1, 0), ('l3', 'bob-job', 1, 0)`);
    const order = async (sortDir) =>
      ids((await jobStorage.queryJobs({ sortField: 'numberOfFoundListings', sortDir, isAdmin: true })).result);

    expect(await order('desc')).toEqual(['bob-shared', 'bob-job', 'alice-job']);
    expect(await order('asc')).toEqual(['alice-job', 'bob-job', 'bob-shared']);
  });
});
