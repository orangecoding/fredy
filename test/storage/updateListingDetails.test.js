/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../../lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));

/**
 * What a manual detail fetch may write onto a stored listing. Run against a real database, because
 * the point is which columns the UPDATE touches and which it leaves alone.
 */
describe('updateListingDetails', () => {
  let db;
  let listingsStorage;

  beforeEach(async () => {
    vi.resetModules();
    const { addUsers, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addUsers('user-1');
    await db.execute(`INSERT INTO jobs (id, user_id, name, shared_with_user, deal_type) VALUES (?, ?, ?, '[]', ?)`, [
      'job-rent',
      'user-1',
      'Renting job',
      'rent',
    ]);
    await db.execute(
      `INSERT INTO listings (id, job_id, price, charges_included, charges, description, title)
       VALUES ('l1', 'job-rent', 1000, 0, 160, 'Kurzer Text', 'Altbau')`,
    );
    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  const stored = () => db.get(`SELECT charges_included, charges, description, price FROM listings WHERE id = 'l1'`);

  it('writes the basis of a rent as a pair, clearing the charges where the rent includes them', async () => {
    expect(await listingsStorage.updateListingDetails('l1', { charges_included: 1, charges: null })).toBe(1);
    expect(await stored()).toMatchObject({ charges_included: 1, charges: null, description: 'Kurzer Text' });
  });

  it('never empties a column other than the charges', async () => {
    await listingsStorage.updateListingDetails('l1', { description: null, charges_included: 0, charges: 120 });
    expect(await stored()).toMatchObject({ charges_included: 0, charges: 120, description: 'Kurzer Text' });
  });

  it('ignores a column it does not allow, the price among them', async () => {
    expect(await listingsStorage.updateListingDetails('l1', { price: 1 })).toBe(0);
    expect((await stored()).price).toBe(1000);
  });
});
