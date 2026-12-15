/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

/**
 * `storeListings` writes the DB primary key back onto each listing so the rest of the pipeline can
 * address the stored row - distance updates, and the spec/area/similarity filters, which delete by
 * id. The insert conflicts on `(job_id, hash)` whenever the job already holds the advert, so it
 * does not always write a fresh row; when it did not, the generated id used to be assigned anyway
 * and every later step silently addressed a row that does not exist.
 */
describe('storeListings id propagation', () => {
  let db;
  let listingsStorage;

  beforeEach(async () => {
    vi.resetModules();
    const { addJobs, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addJobs('job-1', 'job-2');

    vi.doMock('../../lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));
    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  const listing = (hash, overrides = {}) => ({
    id: hash,
    price: 1000,
    currency: 'EUR',
    size: 60,
    rooms: 2,
    title: `Flat ${hash}`,
    image: null,
    description: 'nice',
    address: 'Hauptstrasse 1 (Innenstadt)',
    link: `https://example.com/${hash}`,
    ...overrides,
  });

  const rowExists = async (id) => (await db.get('SELECT 1 FROM listings WHERE id = ?', [id])) != null;

  it('a manual run and a scheduled run storing the same listing store it once', async () => {
    const manual = [listing('same')];
    const scheduled = [listing('same')];
    await Promise.all([
      listingsStorage.storeListings('job-1', 'immowelt', manual),
      listingsStorage.storeListings('job-1', 'immowelt', scheduled),
    ]);

    expect((await db.get(`SELECT COUNT(*) AS c FROM listings WHERE hash = 'same'`)).c).toBe(1);
    expect(manual[0].id).toBe(scheduled[0].id);
    expect(await rowExists(manual[0].id)).toBe(true);
  });

  it('gives a freshly inserted listing the id of its row', async () => {
    const listings = [listing('hash-1')];
    await listingsStorage.storeListings('job-1', 'immowelt', listings);

    expect(await rowExists(listings[0].id)).toBe(true);
  });

  it('points a duplicate inside one batch at the row that was actually written', async () => {
    const listings = [listing('same-hash'), listing('same-hash')];
    await listingsStorage.storeListings('job-1', 'immowelt', listings);

    expect((await db.get('SELECT COUNT(*) AS c FROM listings')).c).toBe(1);
    // Both entries must address the one existing row, not a phantom id.
    expect(await rowExists(listings[0].id)).toBe(true);
    expect(await rowExists(listings[1].id)).toBe(true);
    expect(listings[0].id).toBe(listings[1].id);
  });

  it('points a listing already stored by another provider of the same job at the existing row', async () => {
    const first = [listing('shared-hash')];
    await listingsStorage.storeListings('job-1', 'immowelt', first);
    const storedId = first[0].id;

    const second = [listing('shared-hash')];
    await listingsStorage.storeListings('job-1', 'immoscout', second);

    expect((await db.get('SELECT COUNT(*) AS c FROM listings')).c).toBe(1);
    expect(second[0].id).toBe(storedId);
    expect(await rowExists(second[0].id)).toBe(true);
  });

  it('lets a downstream delete actually remove the row after a conflict', async () => {
    await listingsStorage.storeListings('job-1', 'immowelt', [listing('dup')]);
    const second = [listing('dup')];
    await listingsStorage.storeListings('job-1', 'immoscout', second);

    // This is what _filterBySpecs/_filterByArea do with the ids they were handed.
    await listingsStorage.deleteListingsById([second[0].id]);

    expect((await db.get('SELECT manually_deleted FROM listings')).manually_deleted).toBe(1);
  });

  it('keeps the same hash separate across different jobs', async () => {
    const forJobOne = [listing('hash-x')];
    const forJobTwo = [listing('hash-x')];
    await listingsStorage.storeListings('job-1', 'immowelt', forJobOne);
    await listingsStorage.storeListings('job-2', 'immowelt', forJobTwo);

    expect((await db.get('SELECT COUNT(*) AS c FROM listings')).c).toBe(2);
    expect(forJobOne[0].id).not.toBe(forJobTwo[0].id);
  });

  it('marks a listing added by hand, and a later job run finding the same advert keeps the mark', async () => {
    const added = [listing('by-hand', { addedManually: true })];
    await listingsStorage.storeListings('job-1', 'immoscout', added);
    await listingsStorage.storeListings('job-1', 'immoscout', [listing('by-hand')]);

    expect((await db.get('SELECT COUNT(*) AS c FROM listings')).c).toBe(1);
    expect((await db.get('SELECT added_manually FROM listings WHERE id = ?', [added[0].id])).added_manually).toBe(1);
  });

  it('does not mark what a job run found', async () => {
    const found = [listing('found')];
    await listingsStorage.storeListings('job-1', 'immoscout', found);

    expect((await db.get('SELECT added_manually FROM listings WHERE id = ?', [found[0].id])).added_manually).toBe(0);
  });

  it('stores the currency the listing carries', async () => {
    const listings = [listing('francs', { currency: 'CHF' })];
    await listingsStorage.storeListings('job-1', 'flatfox', listings);

    expect((await db.get('SELECT currency FROM listings WHERE id = ?', [listings[0].id])).currency).toBe('CHF');
  });

  // Defaulting here is how a franc price ends up stored as euros, with nothing to show for it.
  it('refuses a listing that does not say its currency', async () => {
    await expect(
      listingsStorage.storeListings('job-1', 'flatfox', [listing('x', { currency: undefined })]),
    ).rejects.toThrow(/not.null/i);
    expect((await db.get('SELECT COUNT(1) AS cnt FROM listings')).cnt).toBe(0);
  });

  it('strips parenthesised address suffixes', async () => {
    const listings = [listing('hash-addr')];
    await listingsStorage.storeListings('job-1', 'immowelt', listings);
    expect((await db.get('SELECT address FROM listings')).address).toBe('Hauptstrasse 1');
  });

  it('moves a listing to its current hash unless another listing of the job already holds it', async () => {
    await listingsStorage.storeListings('job-1', 'immowelt', [listing('hash-old'), listing('hash-taken')]);
    const idOf = async (hash) => (await db.get('SELECT id FROM listings WHERE hash = ?', [hash])).id;
    const old = await idOf('hash-old');

    expect((await listingsStorage.setListingHash(old, 'hash-taken')).changes).toBe(0);
    expect((await listingsStorage.setListingHash(old, 'hash-new')).changes).toBe(1);
    expect((await db.query('SELECT hash FROM listings ORDER BY hash')).map((row) => row.hash)).toEqual([
      'hash-new',
      'hash-taken',
    ]);
  });
});
