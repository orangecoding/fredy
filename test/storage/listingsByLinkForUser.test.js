/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

/**
 * The duplicate check behind adding a listing by URL. "Already in Fredy" has to mean "already in
 * front of this user": an advert another user's job found is no reason to refuse it, and one in a
 * job shared with this user is.
 */
describe('getListingsByLinkForUser', () => {
  let db;
  let listingsStorage;

  const LINK = 'https://www.immobilienscout24.de/expose/1';

  beforeEach(async () => {
    vi.resetModules();
    const { addUsers, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addUsers('user-1', 'user-2', 'user-3');
    await db.execute(`INSERT INTO jobs (id, user_id, name, shared_with_user) VALUES ('own', 'user-1', 'Berlin', '[]')`);
    await db.execute(
      `INSERT INTO jobs (id, user_id, name, shared_with_user) VALUES ('shared', 'user-2', 'Shared', '["user-1"]')`,
    );
    await db.execute(
      `INSERT INTO jobs (id, user_id, name, shared_with_user) VALUES ('foreign', 'user-3', 'Foreign', '[]')`,
    );
    await db.execute(
      `INSERT INTO jobs (id, user_id, name, shared_with_user) VALUES ('target', 'user-3', 'Target', '[]')`,
    );

    vi.doMock('../../lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));
    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  const insert = async (id, jobId, { provider = 'immoscout', link = LINK, deleted = 0, createdAt = 1 } = {}) =>
    await db.execute(
      `INSERT INTO listings (id, job_id, provider, link, manually_deleted, created_at) VALUES (?,?,?,?,?,?)`,
      [id, jobId, provider, link, deleted, createdAt],
    );

  const ids = async (jobId = 'own') =>
    (await listingsStorage.getListingsByLinkForUser('immoscout', LINK, 'user-1', jobId)).map((r) => r.id);

  it('finds the advert in an own job and in one shared with the user, with the job name', async () => {
    await insert('a', 'own');
    await insert('b', 'shared');
    const rows = await listingsStorage.getListingsByLinkForUser('immoscout', LINK, 'user-1', 'own');

    expect(rows.map((row) => [row.id, row.job_name])).toEqual([
      ['a', 'Berlin'],
      ['b', 'Shared'],
    ]);
  });

  it("ignores another user's job unless it is the one being added to", async () => {
    await insert('c', 'foreign');
    await insert('d', 'target');

    expect(await ids('own')).toEqual([]);
    expect(await ids('target')).toEqual(['d']);
  });

  it('puts the target job first, deleted rows included', async () => {
    await insert('elsewhere', 'shared', { createdAt: 5 });
    await insert('here', 'own', { deleted: 1, createdAt: 1 });

    expect(await ids('own')).toEqual(['here', 'elsewhere']);
  });

  it('matches provider and link exactly', async () => {
    await insert('other-provider', 'own', { provider: 'immowelt' });
    await insert('other-link', 'own', { link: `${LINK}?ref=share` });

    expect(await ids()).toEqual([]);
  });
});
