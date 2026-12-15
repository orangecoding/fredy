/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

/**
 * The retention purge is the only place in Fredy that deletes listings without a human asking for it,
 * and the delete is irreversible. These tests pin what it is allowed to touch: only listings the
 * alive-checker confirmed as gone, only after the grace period, and never one that somebody has
 * shown they care about - by watching it, or by attaching documents to it.
 */
describe('purgeExpiredInactiveListings', () => {
  let db;
  let listingsStorage;
  let removeEntry;

  const DAY = 24 * 60 * 60 * 1000;
  const NOW = 1_800_000_000_000;

  beforeEach(async () => {
    vi.resetModules();
    const { addJobs, addUsers, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addJobs('job-1');
    await addUsers('u1');

    removeEntry = vi.fn();
    vi.doMock('../../lib/services/similarity-check/similarityCache.js', () => ({ removeEntry }));
    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  const addListing = async (
    id,
    { isActive = 0, inactiveSince = NOW - 30 * DAY, deleted = 0, title = 'flat', address = 'street 1' } = {},
  ) =>
    await db.execute(
      `INSERT INTO listings (id, job_id, title, address, price, is_active, manually_deleted, inactive_since)
         VALUES (?,?,?,?,?,?,?,?)`,
      [id, 'job-1', title, address, 1000, isActive, deleted, inactiveSince],
    );

  const watch = async (listingId) =>
    await db.execute(`INSERT INTO watch_list (id, listing_id, user_id) VALUES (?,?,?)`, [
      `w-${listingId}`,
      listingId,
      'u1',
    ]);

  const attach = async (listingId) =>
    await db.execute(
      `INSERT INTO listing_attachments (id, listing_id, filename, mime_type, size, content, created_at)
         VALUES (?,?,?,?,?,?,?)`,
      [`a-${listingId}`, listingId, 'expose.pdf', 'application/pdf', 8, Buffer.from('%PDF-1.7'), NOW],
    );

  const purge = async (retentionDays = 14) =>
    await listingsStorage.purgeExpiredInactiveListings({ retentionDays, now: NOW });
  const remainingIds = async () => (await db.query(`SELECT id FROM listings ORDER BY id`)).map((row) => row.id);

  it('deletes a listing that has been offline longer than the retention period', async () => {
    await addListing('long-gone', { inactiveSince: NOW - 15 * DAY });
    expect((await purge(14)).changes).toBe(1);
    expect(await remainingIds()).toEqual([]);
  });

  it('keeps a listing that is still inside its grace period', async () => {
    await addListing('recently-gone', { inactiveSince: NOW - 13 * DAY });
    expect((await purge(14)).changes).toBe(0);
    expect(await remainingIds()).toEqual(['recently-gone']);
  });

  it('deletes exactly on the boundary and not a millisecond before', async () => {
    // 14 days configured: the listing survives day 14 and goes on day 15.
    await addListing('boundary', { inactiveSince: NOW - 14 * DAY });
    await addListing('one-ms-short', { inactiveSince: NOW - 14 * DAY + 1 });
    await purge(14);
    expect(await remainingIds()).toEqual(['one-ms-short']);
  });

  it('never touches an active listing', async () => {
    await addListing('alive', { isActive: 1, inactiveSince: null });
    // Defensive: a stale timestamp on an active row must not be enough to delete it.
    await addListing('alive-with-stamp', { isActive: 1, inactiveSince: NOW - 90 * DAY });
    await purge(14);
    expect(await remainingIds()).toEqual(['alive', 'alive-with-stamp']);
  });

  it('keeps listings whose availability was never determined', async () => {
    // is_active IS NULL means "unknown", which is not the same as gone.
    await addListing('unknown', { isActive: null, inactiveSince: null });
    await purge(14);
    expect(await remainingIds()).toEqual(['unknown']);
  });

  it('keeps an inactive listing that has no timestamp at all', async () => {
    await addListing('no-stamp', { inactiveSince: null });
    await purge(14);
    expect(await remainingIds()).toEqual(['no-stamp']);
  });

  it('never deletes a listing on somebody watch list', async () => {
    await addListing('favourite', { inactiveSince: NOW - 400 * DAY });
    await watch('favourite');
    expect((await purge(14)).changes).toBe(0);
    expect(await remainingIds()).toEqual(['favourite']);
  });

  it('never deletes a listing somebody attached documents to', async () => {
    // Uploading the exposé is the point of keeping a listing whose ad is gone. Deleting it on a
    // timer would delete exactly the records the upload feature exists to preserve.
    await addListing('documented', { inactiveSince: NOW - 400 * DAY });
    await attach('documented');
    expect((await purge(14)).changes).toBe(0);
    expect(await remainingIds()).toEqual(['documented']);
  });

  it('deletes an expired listing again once its last document is gone', async () => {
    await addListing('was-documented', { inactiveSince: NOW - 400 * DAY });
    await attach('was-documented');
    expect((await purge(14)).changes).toBe(0);

    await db.execute(`DELETE FROM listing_attachments WHERE listing_id = 'was-documented'`);
    expect((await purge(14)).changes).toBe(1);
    expect(await remainingIds()).toEqual([]);
  });

  it('deletes an expired listing the user had already hidden', async () => {
    await addListing('hidden', { deleted: 1, inactiveSince: NOW - 20 * DAY });
    await purge(14);
    expect(await remainingIds()).toEqual([]);
  });

  it('deletes nothing when retention is disabled', async () => {
    await addListing('gone', { inactiveSince: NOW - 400 * DAY });
    expect((await purge(0)).changes).toBe(0);
    expect((await listingsStorage.purgeExpiredInactiveListings({ retentionDays: undefined, now: NOW })).changes).toBe(
      0,
    );
    expect(await remainingIds()).toEqual(['gone']);
  });

  it('does not evict an inactive listing from the similarity cache', async () => {
    // Going inactive took it out of the cache already. Evicting it again would drop the count of
    // another listing sharing its content hash, and that one would be notified a second time.
    await addListing('gone', { title: 'Nice flat', address: 'Main street 3' });
    await purge(14);
    expect(await remainingIds()).toEqual([]);
    expect(removeEntry).not.toHaveBeenCalled();
  });

  it('does not evict a listing the user had hidden by hand', async () => {
    // A hidden listing was never in the cache, so evicting it would drop somebody else's entry.
    await addListing('hidden', { deleted: 1 });
    await purge(14);
    expect(removeEntry).not.toHaveBeenCalled();
  });
});
