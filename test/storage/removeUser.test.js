/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';
import { createTestDb } from '../helpers/testDb.js';

/*
 * A real database rather than a recording double, because what is under test is what the
 * statements do: whether the foreign keys cascade, and whether the JSON rebuild of
 * `shared_with_user` produces the list without the removed id. A mock would only prove the strings
 * were sent.
 */
let db;

vi.mock('../../lib/services/storage/settingsStorage.js', () => ({ getSettings: async () => ({ demoMode: false }) }));

const { removeUser } = await import('../../lib/services/storage/userStorage.js');

beforeEach(async () => {
  db = await createTestDb();
  await db.execute(`INSERT INTO users (id, username, password) VALUES ('alice', 'alice', 'x'), ('bob', 'bob', 'x')`);
  await db.execute(`INSERT INTO sessions (sid, data, expires_at, user_id)
      VALUES ('alice-laptop', '{}', 1, 'alice'), ('alice-phone', '{}', 1, 'alice'), ('bob-laptop', '{}', 1, 'bob')`);
  await db.execute(`INSERT INTO jobs (id, user_id, name, shared_with_user)
      VALUES ('job-alice', 'alice', 'Alice''s search', '["bob"]'),
             ('job-bob', 'bob', 'Bob''s search', '["alice","carol"]'),
             ('job-bob-2', 'bob', 'Bob''s other search', '[]')`);
  await db.execute(`INSERT INTO listings (id, job_id) VALUES ('l-1', 'job-alice'), ('l-2', 'job-bob')`);
  await db.execute(`INSERT INTO settings (id, create_date, user_id, name, value)
      VALUES ('s-1', 1, 'alice', 'finance_profile', '{}'),
             ('s-2', 1, 'alice', 'home_addresses', '[]'),
             ('s-3', 1, 'bob', 'theme', '"dark"')`);
});

/** @returns {Promise<string[]>} The ids in one job's share list. */
const sharesOf = async (jobId) =>
  JSON.parse((await db.get(`SELECT shared_with_user FROM jobs WHERE id = ?`, [jobId])).shared_with_user);

describe('removeUser', () => {
  it('removes the user', async () => {
    await removeUser('alice');
    expect(await db.query(`SELECT id FROM users`)).toEqual([{ id: 'bob' }]);
  });

  it('takes their jobs and the listings underneath with it', async () => {
    await removeUser('alice');
    expect(await db.query(`SELECT id FROM jobs ORDER BY id`)).toEqual([{ id: 'job-bob' }, { id: 'job-bob-2' }]);
    expect(await db.query(`SELECT id FROM listings`)).toEqual([{ id: 'l-2' }]);
  });

  it('takes their settings, which no foreign key covers', async () => {
    await removeUser('alice');
    expect(await db.query(`SELECT id FROM settings WHERE user_id IS NOT NULL ORDER BY id`)).toEqual([{ id: 's-3' }]);
  });

  it('leaves the settings of everybody else alone, the instance-wide ones included', async () => {
    const instanceWide = async () =>
      (await db.get(`SELECT COUNT(*) AS count FROM settings WHERE user_id IS NULL`)).count;
    const before = await instanceWide();
    await removeUser('alice');
    expect(await instanceWide()).toBe(before);
    expect((await db.get(`SELECT COUNT(*) AS count FROM settings WHERE user_id = 'bob'`)).count).toBe(1);
  });

  it('ends every session they are signed in with and no other', async () => {
    await removeUser('alice');
    expect(await db.query(`SELECT sid FROM sessions`)).toEqual([{ sid: 'bob-laptop' }]);
  });

  it('drops them from the share list of jobs they were given access to', async () => {
    await removeUser('alice');
    expect(await sharesOf('job-bob')).toEqual(['carol']);
  });

  it('leaves a share list holding nobody else as an empty list, not null', async () => {
    await removeUser('bob');
    // job-alice was shared with bob only; alice's own job must survive with an empty list.
    expect(await sharesOf('job-alice')).toEqual([]);
  });

  it('does not touch the share lists of jobs the user was never on', async () => {
    await removeUser('alice');
    expect(await sharesOf('job-bob-2')).toEqual([]);
  });

  it('is a no-op for an id nobody has', async () => {
    await removeUser('nobody');
    expect((await db.get(`SELECT COUNT(*) AS count FROM users`)).count).toBe(2);
    expect((await db.get(`SELECT COUNT(*) AS count FROM settings WHERE user_id IS NOT NULL`)).count).toBe(3);
    expect(await sharesOf('job-bob')).toEqual(['alice', 'carol']);
  });
});
