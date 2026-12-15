/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

import { scamVerdict } from '../../../lib/services/listings/scamSignals.js';

/**
 * The two columns against a real table.
 *
 * What only the storage layer can get wrong is the separation between them: the detector rewrites
 * `scam_signals` every time it looks at a listing, and it must never touch `scam_override`, because
 * that column holds a decision a person made and a job run is not entitled to withdraw it.
 */
describe('scam signals and overrides in the listings table', () => {
  let db;
  let listingsStorage;

  beforeEach(async () => {
    vi.resetModules();
    const { addUsers, createTestDb } = await import('../../helpers/testDb.js');
    db = await createTestDb();
    await addUsers('job-owner');
    await db.execute(`INSERT INTO jobs (user_id, id, deal_type) VALUES ('job-owner', 'job-1', 'rent')`);

    vi.doMock('../../../lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));
    listingsStorage = await import('../../../lib/services/storage/listingsStorage.js');
  });

  const addListing = async (id, { title = 'Wohnung', description = null, override = null } = {}) =>
    await db.execute(
      `INSERT INTO listings (id, job_id, title, description, scam_override) VALUES (?, 'job-1', ?, ?, ?)`,
      [id, title, description, override],
    );

  const rowOf = async (id) => await db.get(`SELECT * FROM listings WHERE id = ?`, [id]);

  it('stores what it found as JSON', async () => {
    await addListing('a', { description: 'Zahlung per Western Union bitte.' });

    await listingsStorage.applyScamSignals([
      { id: 'a', title: 'Wohnung', description: 'Zahlung per Western Union bitte.' },
    ]);

    expect(JSON.parse((await rowOf('a')).scam_signals)).toEqual(['moneyTransferService']);
  });

  it('leaves the column empty when nothing fired, rather than storing an empty array', async () => {
    await addListing('a', { description: 'Helle Wohnung mit Balkon.' });

    await listingsStorage.applyScamSignals([{ id: 'a', title: 'Wohnung', description: 'Helle Wohnung mit Balkon.' }]);

    expect((await rowOf('a')).scam_signals).toBeNull();
  });

  it('never touches what the user decided', async () => {
    await addListing('a', { description: 'Zahlung per Western Union bitte.', override: 'safe' });

    await listingsStorage.applyScamSignals([
      { id: 'a', title: 'Wohnung', description: 'Zahlung per Western Union bitte.' },
    ]);

    expect((await rowOf('a')).scam_override).toBe('safe');
    expect(JSON.parse((await rowOf('a')).scam_signals)).toEqual(['moneyTransferService']);
  });

  it('stores and clears an override', async () => {
    await addListing('a');

    expect(await listingsStorage.setListingScamOverride('a', 'scam')).toBe(1);
    expect((await rowOf('a')).scam_override).toBe('scam');

    expect(await listingsStorage.setListingScamOverride('a', 'safe')).toBe(1);
    expect((await rowOf('a')).scam_override).toBe('safe');

    // Null is a third answer: it hands the listing back to the detector.
    expect(await listingsStorage.setListingScamOverride('a', null)).toBe(1);
    expect((await rowOf('a')).scam_override).toBeNull();
  });

  it('refuses an override it does not know', async () => {
    await addListing('a');
    await expect(listingsStorage.setListingScamOverride('a', 'probably')).rejects.toThrow(/Invalid scam override/);
    expect((await rowOf('a')).scam_override).toBeNull();
  });

  it('reports nothing changed for a listing that does not exist', async () => {
    expect(await listingsStorage.setListingScamOverride('nope', 'scam')).toBe(0);
    expect(await listingsStorage.setListingScamOverride('', 'scam')).toBe(0);
  });

  it('sees the price signal on a listing that came through the pipeline, not just through a backfill', async () => {
    // The whole chain, because the bug this guards against lived in the seam between its steps and
    // was invisible to every test that built the listing object by hand: `storeListings` wrote
    // `price_per_sqm` into the table but not back onto the object, `applyMarketBenchmark` attached
    // the median to the object, and the detector compared the one against the other and found an
    // undefined. The signal fired for everything the migration backfilled and for nothing found
    // afterwards, which is the shape of failure no unit test notices.
    for (let i = 0; i < 12; i++) {
      await db.execute(
        `INSERT INTO listings (id, hash, job_id, price, size, latitude, longitude, is_active, price_per_sqm, manually_deleted)
         VALUES (?, ?, 'job-1', 2000, 100, ?, ?, 1, 20, 0)`,
        [`neighbour-${i}`, `hash-${i}`, 52.5 + i * 0.0005, 13.4 + i * 0.0005],
      );
    }

    // A quarter of what the neighbours cost, and nothing in the text to go with it.
    const fresh = [
      {
        id: 'portal-hash',
        price: 500,
        currency: 'EUR',
        size: 100,
        rooms: 3,
        title: 'Wohnung',
        description: 'Helle Wohnung mit Balkon.',
        latitude: 52.5,
        longitude: 13.4,
        link: 'https://example.com/1',
        address: 'Musterstr. 1',
      },
    ];

    await listingsStorage.storeListings('job-1', 'provider-1', fresh);
    await listingsStorage.applyMarketBenchmark('job-1', fresh);
    await listingsStorage.applyScamSignals(fresh);

    expect(JSON.parse((await rowOf(fresh[0].id)).scam_signals)).toEqual(['priceFarBelowMarket']);
    // Weight two, so being cheap is noted and never enough to warn on its own. Finding cheap flats
    // is the point of the tool.
    expect(scamVerdict(['priceFarBelowMarket']).suspicious).toBe(false);
  });

  it('withdraws a warning when a re-run finds nothing, having found something before', async () => {
    // The description is the half most likely to change: a provider whose detail fetch failed the
    // first time round stores a truncated snippet, and the full text arrives later. A signal read
    // off the old text has to go when the new text no longer carries it.
    await addListing('a', { description: 'Zahlung per Western Union bitte.' });
    await listingsStorage.applyScamSignals([{ id: 'a', description: 'Zahlung per Western Union bitte.' }]);
    expect((await rowOf('a')).scam_signals).not.toBeNull();

    await listingsStorage.applyScamSignals([{ id: 'a', description: 'Helle Wohnung mit Balkon.' }]);
    expect((await rowOf('a')).scam_signals).toBeNull();
  });
});
