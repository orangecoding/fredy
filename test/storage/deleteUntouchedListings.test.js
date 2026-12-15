/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

/**
 * The commute re-check removes listings long after they were found, without anybody asking at that
 * moment. These tests pin the one promise that makes that acceptable: a listing somebody already did
 * something with is never the one that goes.
 */
describe('deleteUntouchedListingsById', () => {
  let db;
  let listingsStorage;

  beforeEach(async () => {
    vi.resetModules();
    const { addJobs, addUsers, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addJobs('job-1');
    await addUsers('u1');

    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  const addListing = async (id, columns = {}) => {
    const row = { id, job_id: 'job-1', ...columns };
    const names = Object.keys(row);
    await db.execute(
      `INSERT INTO listings (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`,
      Object.values(row),
    );
  };

  const deletedIds = async () =>
    (await db.query(`SELECT id FROM listings WHERE manually_deleted = 1 ORDER BY id`)).map((row) => row.id);

  it('soft deletes a listing nobody has done anything with', async () => {
    await addListing('untouched');

    const result = await listingsStorage.deleteUntouchedListingsById(['untouched']);

    expect(result.changes).toBe(1);
    expect(await deletedIds()).toEqual(['untouched']);
    // A tombstone, not a removal: the row is what stops the next run finding the listing again.
    expect((await db.get(`SELECT COUNT(*) AS n FROM listings`)).n).toBe(1);
  });

  it.each([
    ['added by hand', { added_manually: 1 }],
    ['given a status', { status: JSON.stringify({ status: 'applied', setAt: 1 }) }],
    ['given notes', { notes: 'call the landlord' }],
    ['marked online or offline by hand', { activity_is_manual: 1 }],
    ['given a corrected address', { address_is_manual: 1 }],
    ['given a scam verdict', { scam_override: 'safe' }],
  ])('leaves a listing alone that was %s', async (_, columns) => {
    await addListing('touched', columns);

    expect((await listingsStorage.deleteUntouchedListingsById(['touched'])).changes).toBe(0);
    expect(await deletedIds()).toEqual([]);
  });

  it('leaves a watched listing alone', async () => {
    await addListing('watched');
    await db.execute(`INSERT INTO watch_list (id, listing_id, user_id) VALUES (?,?,?)`, ['w1', 'watched', 'u1']);

    expect((await listingsStorage.deleteUntouchedListingsById(['watched'])).changes).toBe(0);
  });

  it('leaves a listing with documents attached alone', async () => {
    await addListing('documented');
    await db.execute(
      `INSERT INTO listing_attachments (id, listing_id, filename, mime_type, size, content, created_at)
       VALUES (?, ?, 'expose.pdf', 'application/pdf', 8, ?, 0)`,
      ['a1', 'documented', Buffer.from('%PDF-1.7')],
    );

    expect((await listingsStorage.deleteUntouchedListingsById(['documented'])).changes).toBe(0);
  });

  it('does not count a listing that was already deleted', async () => {
    await addListing('gone', { manually_deleted: 1 });

    expect((await listingsStorage.deleteUntouchedListingsById(['gone'])).changes).toBe(0);
  });

  it('touches nothing outside the ids it was given', async () => {
    await addListing('asked');
    await addListing('bystander');

    await listingsStorage.deleteUntouchedListingsById(['asked']);

    expect(await deletedIds()).toEqual(['asked']);
  });

  it('does nothing for an empty list', async () => {
    expect(await listingsStorage.deleteUntouchedListingsById([])).toBeUndefined();
  });
});
