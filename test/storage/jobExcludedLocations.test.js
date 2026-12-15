/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { beforeEach, describe, expect, it } from 'vitest';

let db;

const storage = await import('../../lib/services/storage/jobStorage.js');

describe('job location exclusion persistence', () => {
  beforeEach(async () => {
    const { addUsers, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addUsers('u1');
  });

  const save = async (jobId, extra = {}) =>
    await storage.upsertJob({ jobId, userId: 'u1', name: jobId, provider: [], notificationAdapter: [], ...extra });

  it('defaults new jobs and pre-existing jobs without exclusions to an empty list on every read path', async () => {
    await db.execute(`INSERT INTO jobs (id, user_id, name) VALUES ('old', 'u1', 'Old job')`);
    await save('new');

    expect((await storage.getJob('old')).excludedLocations).toEqual([]);
    expect((await storage.getJob('new')).excludedLocations).toEqual([]);
    expect((await storage.getJobs()).map((job) => job.excludedLocations)).toEqual([[], []]);
    expect((await storage.queryJobs({ userId: 'u1' })).result.map((job) => job.excludedLocations)).toEqual([[], []]);
  });

  it('round-trips trimmed case-insensitively deduplicated locations on every read path', async () => {
    await save('j1', { excludedLocations: [' Neukölln ', '', '  ', 'NEUKÖLLN', 'Spandau'] });

    expect(
      JSON.parse((await db.get(`SELECT excluded_locations FROM jobs WHERE id = 'j1'`)).excluded_locations),
    ).toEqual(['Neukölln', 'Spandau']);
    expect((await storage.getJob('j1')).excludedLocations).toEqual(['Neukölln', 'Spandau']);
    expect((await storage.getJobs())[0].excludedLocations).toEqual(['Neukölln', 'Spandau']);
    expect((await storage.queryJobs({ userId: 'u1' })).result[0].excludedLocations).toEqual(['Neukölln', 'Spandau']);
  });

  it('keeps exclusions independent between jobs when a job is edited or cloned', async () => {
    await save('a', { excludedLocations: ['Neukölln', 'Spandau'] });
    await save('b', { excludedLocations: ['Marzahn'] });
    const original = await storage.getJob('a');
    await storage.upsertJob({ ...original, jobId: 'clone' });
    await save('clone', { excludedLocations: ['Mitte'] });

    expect((await storage.getJob('a')).excludedLocations).toEqual(['Neukölln', 'Spandau']);
    expect((await storage.getJob('b')).excludedLocations).toEqual(['Marzahn']);
    expect((await storage.getJob('clone')).excludedLocations).toEqual(['Mitte']);
  });

  it('preserves exclusions for an older client update that omits the field, and lets an explicit empty list clear it', async () => {
    await save('a', { excludedLocations: ['Neukölln'] });
    await save('a', { name: 'Renamed' });
    expect((await storage.getJob('a')).excludedLocations).toEqual(['Neukölln']);

    await save('a', { excludedLocations: [] });
    expect((await storage.getJob('a')).excludedLocations).toEqual([]);
  });

  it.each(['not JSON', 'null', '{}'])('tolerates a malformed stored exclusion list (%s)', async (raw) => {
    await save('a');
    await db.execute(`UPDATE jobs SET excluded_locations = ? WHERE id = 'a'`, [raw]);
    expect((await storage.getJob('a')).excludedLocations).toEqual([]);
    expect((await storage.getJobs())[0].excludedLocations).toEqual([]);
    expect((await storage.queryJobs({ userId: 'u1' })).result[0].excludedLocations).toEqual([]);
  });

  // The migration runs on SQLite only: PostgreSQL starts from the baseline schema.
  it.skipIf(process.env.TEST_PG_URL)(
    'migrates existing jobs without changing saved criteria and can be rerun safely',
    async () => {
      await db.execute(`ALTER TABLE jobs DROP COLUMN excluded_locations`);
      await db.execute(`INSERT INTO jobs (id, user_id, name, blacklist, provider, spatial_filter)
      VALUES ('old', 'u1', 'My search', '["ground floor"]', '[{"id":"immoscout"}]', '{"type":"FeatureCollection","features":[]}')`);
      const before = await db.get(`SELECT * FROM jobs WHERE id = 'old'`);
      const { up } = await import('../../lib/services/storage/migrations/sql/54.job-excluded-locations.js');

      up(db.raw());
      up(db.raw());

      expect(await db.get(`SELECT * FROM jobs WHERE id = 'old'`)).toEqual({ ...before, excluded_locations: '[]' });
      expect((await storage.getJob('old')).excludedLocations).toEqual([]);
    },
  );
});
