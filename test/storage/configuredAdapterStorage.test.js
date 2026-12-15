/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { addUsers, createTestDb } from '../helpers/testDb.js';

let db;

describe('configuredAdapterStorage', () => {
  let storage;

  beforeEach(async () => {
    db = await createTestDb();
    await addUsers('u1');
    storage = await import('../../lib/services/storage/configuredAdapterStorage.js');
  });

  afterEach(() => db.close());

  const addJob = async (id, refs) =>
    await db.execute(`INSERT INTO jobs (id, user_id, name, notification_adapter) VALUES (?, 'u1', ?, ?)`, [
      id,
      `job ${id}`,
      JSON.stringify(refs),
    ]);

  it('round-trips a channel', async () => {
    const id = await storage.upsertChannel({
      userId: 'u1',
      adapterId: 'telegram',
      name: 'Family',
      fields: { token: 'tok' },
      visibility: storage.VISIBILITY.EVERYONE,
    });

    expect(await storage.getChannel(id)).toMatchObject({
      id,
      userId: 'u1',
      adapterId: 'telegram',
      name: 'Family',
      fields: { token: 'tok' },
      visibility: 'everyone',
    });
  });

  it('updates in place without changing the owner or the id', async () => {
    const id = await storage.upsertChannel({ userId: 'u1', adapterId: 'telegram', name: 'Family', fields: {} });
    const same = await storage.upsertChannel({
      id,
      userId: 'someone-else',
      adapterId: 'slack',
      name: 'Renamed',
      fields: { token: 'x' },
    });

    expect(same).toBe(id);
    const channel = await storage.getChannel(id);
    expect(channel.userId).toBe('u1');
    // The adapter type is fixed at creation - changing it would orphan the stored fields.
    expect(channel.adapterId).toBe('telegram');
    expect(channel.name).toBe('Renamed');
  });

  it('returns null for a channel that does not exist', async () => {
    expect(await storage.getChannel('nope')).toBeNull();
  });

  it('finds the jobs referencing a channel', async () => {
    const id = await storage.upsertChannel({ userId: 'u1', adapterId: 'telegram', name: 'Family', fields: {} });
    await addJob('j1', [{ configuredAdapterId: id }]);
    await addJob('j2', [{ configuredAdapterId: id }]);
    await addJob('j3', [{ configuredAdapterId: 'other' }]);

    expect((await storage.getJobsUsingChannel(id)).map((j) => j.id).sort()).toEqual(['j1', 'j2']);
  });

  it('counts usage for every channel in one pass', async () => {
    const a = await storage.upsertChannel({ userId: 'u1', adapterId: 'telegram', name: 'A', fields: {} });
    const b = await storage.upsertChannel({ userId: 'u1', adapterId: 'slack', name: 'B', fields: {} });
    await addJob('j1', [{ configuredAdapterId: a }, { configuredAdapterId: b }]);
    await addJob('j2', [{ configuredAdapterId: a }]);

    const counts = await storage.getUsageCounts();
    expect(counts.get(a)).toBe(2);
    expect(counts.get(b)).toBe(1);
    expect(counts.get('unused')).toBeUndefined();
  });

  it('handles malformed JSON and non-object array elements gracefully', async () => {
    const a = await storage.upsertChannel({ userId: 'u1', adapterId: 'telegram', name: 'A', fields: {} });
    const realId = await storage.upsertChannel({ userId: 'u1', adapterId: 'slack', name: 'B', fields: {} });

    // Insert jobs with various problematic notification_adapter values
    // Malformed column values
    await db.execute(
      `INSERT INTO jobs (id, user_id, name, notification_adapter) VALUES ('j_empty_arr', 'u1', 'empty array', '[]')`,
    );
    await db.execute(
      `INSERT INTO jobs (id, user_id, name, notification_adapter) VALUES ('j_obj_not_arr', 'u1', 'object not array', '{"configuredAdapterId":"a"}')`,
    );
    await db.execute(
      `INSERT INTO jobs (id, user_id, name, notification_adapter) VALUES ('j_invalid_json', 'u1', 'invalid json', 'not valid json')`,
    );

    // Arrays with non-object elements that must be skipped
    await db.execute(
      `INSERT INTO jobs (id, user_id, name, notification_adapter) VALUES ('j_arr_string', 'u1', 'array of string', '["bare string"]')`,
    );
    await db.execute(
      `INSERT INTO jobs (id, user_id, name, notification_adapter) VALUES ('j_arr_number', 'u1', 'array of number', '[123]')`,
    );
    await db.execute(
      `INSERT INTO jobs (id, user_id, name, notification_adapter) VALUES ('j_arr_null', 'u1', 'array of null', '[null]')`,
    );

    // Mixed arrays where only object elements should be extracted
    await db.execute(`INSERT INTO jobs (id, user_id, name, notification_adapter) VALUES (?, 'u1', ?, ?)`, [
      'j_mixed',
      'mixed array',
      JSON.stringify([{ configuredAdapterId: realId }, 'bare string']),
    ]);

    // Well-formed array with valid object
    await db.execute(`INSERT INTO jobs (id, user_id, name, notification_adapter) VALUES (?, 'u1', ?, ?)`, [
      'j_valid',
      'valid job',
      JSON.stringify([{ configuredAdapterId: realId }]),
    ]);

    // getUsageCounts must not throw and must count only valid objects
    const counts = await storage.getUsageCounts();
    expect(counts.get(realId)).toBe(2); // j_mixed and j_valid
    expect(counts.get(a)).toBeUndefined();

    // getJobsUsingChannel must not throw and must return both jobs with valid refs
    const jobsUsing = (await storage.getJobsUsingChannel(realId)).map((j) => j.id).sort();
    expect(jobsUsing).toEqual(['j_mixed', 'j_valid']);
  });

  it('removes a channel', async () => {
    const id = await storage.upsertChannel({ userId: 'u1', adapterId: 'telegram', name: 'A', fields: {} });
    await storage.removeChannel(id);
    expect(await storage.getChannel(id)).toBeNull();
  });

  it('defaults visibility to private', async () => {
    const id = await storage.upsertChannel({ userId: 'u1', adapterId: 'telegram', name: 'A', fields: {} });
    expect((await storage.getChannel(id)).visibility).toBe('private');
  });

  it('rejects an unknown visibility rather than storing it', async () => {
    const id = await storage.upsertChannel({
      userId: 'u1',
      adapterId: 'telegram',
      name: 'A',
      fields: {},
      visibility: 'world',
    });
    expect((await storage.getChannel(id)).visibility).toBe('private');
  });

  it('normaliseVisibility coerces null to private', async () => {
    const id = await storage.upsertChannel({
      userId: 'u1',
      adapterId: 'telegram',
      name: 'A',
      fields: {},
      visibility: null,
    });
    expect((await storage.getChannel(id)).visibility).toBe('private');
  });

  it('normaliseVisibility coerces undefined to private', async () => {
    const id = await storage.upsertChannel({
      userId: 'u1',
      adapterId: 'telegram',
      name: 'A',
      fields: {},
      visibility: undefined,
    });
    expect((await storage.getChannel(id)).visibility).toBe('private');
  });

  it('normaliseVisibility coerces a number to private', async () => {
    const id = await storage.upsertChannel({
      userId: 'u1',
      adapterId: 'telegram',
      name: 'A',
      fields: {},
      visibility: 42,
    });
    expect((await storage.getChannel(id)).visibility).toBe('private');
  });

  it('normaliseVisibility rejects wrong-case visibility strings', async () => {
    const id = await storage.upsertChannel({
      userId: 'u1',
      adapterId: 'telegram',
      name: 'A',
      fields: {},
      visibility: 'PRIVATE',
    });
    expect((await storage.getChannel(id)).visibility).toBe('private');
  });
});
