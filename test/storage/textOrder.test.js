/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { addJobs, addUsers, createTestDb, JOB_OWNER } from '../helpers/testDb.js';
import * as userStorage from '../../lib/services/storage/userStorage.js';
import * as jobStorage from '../../lib/services/storage/jobStorage.js';
import * as listingsStorage from '../../lib/services/storage/listingsStorage.js';
import { getAllChannels } from '../../lib/services/storage/configuredAdapterStorage.js';

/**
 * Names sorted the way SQLite always sorted them, byte by byte: capitals first, umlauts last. A
 * PostgreSQL in a German or English locale sorts them by language instead, which turned every list
 * around after a move.
 */
const NAMES = ['oben', 'Ökohaus', 'Zimmer', 'altbau', 'Bilk'];
const SORTED = ['Bilk', 'Zimmer', 'altbau', 'oben', 'Ökohaus'];

describe('text sorts the same on both databases', () => {
  let db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it('users by name', async () => {
    await addUsers(...NAMES);
    expect((await userStorage.getUsers()).map((user) => user.username)).toEqual(SORTED);
  });

  it('jobs by name', async () => {
    await addJobs(...NAMES);
    for (const name of NAMES) await db.execute('UPDATE jobs SET name = ? WHERE id = ?', [name, name]);
    expect((await jobStorage.getJobs({ includeDisabled: true })).map((job) => job.name)).toEqual(SORTED);
    const page = await jobStorage.queryJobs({ isAdmin: true, userId: JOB_OWNER, pageSize: 10 });
    expect(page.result.map((job) => job.name)).toEqual(SORTED);
  });

  it('channels by name', async () => {
    await addUsers('u1');
    for (const name of NAMES) {
      await db.execute(
        `INSERT INTO configured_adapter (id, user_id, adapter_id, name, fields, visibility, created_at, updated_at)
           VALUES (?, 'u1', 'rss', ?, '{}', 'private', 0, 0)`,
        [name, name],
      );
    }
    expect((await getAllChannels()).map((channel) => channel.name)).toEqual(SORTED);
  });

  it('listings by title', async () => {
    await addJobs('j1');
    for (const [i, title] of NAMES.entries()) {
      await db.execute(
        `INSERT INTO listings (id, job_id, hash, provider, title, created_at) VALUES (?, 'j1', ?, 'immowelt', ?, 0)`,
        [`l${i}`, `h${i}`, title],
      );
    }
    const page = await listingsStorage.queryListings({ isAdmin: true, sortField: 'title', pageSize: 10 });
    expect(page.result.map((listing) => listing.title)).toEqual(SORTED);
  });
});
