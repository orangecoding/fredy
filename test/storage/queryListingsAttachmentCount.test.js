/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

/**
 * The card shows "3 attached documents" from a count the page query works out per row.
 *
 * It is a scalar subquery rather than another LEFT JOIN, and that is the whole reason this runs
 * against a real database: a join would return one row per document, so a listing with three of
 * them would appear three times and the page total would disagree with the page. Against a mocked
 * connection both shapes look identical.
 */

let db;

vi.mock('../../lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));

const USER = 'user-1';

describe('queryListings attachment count against a real database', () => {
  let listingsStorage;

  beforeEach(async () => {
    vi.resetModules();
    const { addUsers, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addUsers(USER);

    await db.execute(`INSERT INTO jobs (id, user_id, name, deal_type) VALUES ('job-1', ?, 'A job', 'rent')`, [USER]);

    const insertListing = (...values) =>
      db.execute(`INSERT INTO listings (id, job_id, price, title) VALUES (?, 'job-1', 900, ?)`, values);
    for (const id of ['three-docs', 'one-doc', 'no-docs']) {
      await insertListing(id, id);
    }

    const insertAttachment = (...values) =>
      db.execute(
        `INSERT INTO listing_attachments (id, listing_id, filename, mime_type, size, content, created_at)
       VALUES (?, ?, 'expose.pdf', 'application/pdf', 8, ?, 0)`,
        values,
      );
    const pdf = Buffer.from('%PDF-1.7');
    await insertAttachment('a1', 'three-docs', pdf);
    await insertAttachment('a2', 'three-docs', pdf);
    await insertAttachment('a3', 'three-docs', pdf);
    await insertAttachment('a4', 'one-doc', pdf);

    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  const page = async () => await listingsStorage.queryListings({ userId: USER, pageSize: 100 });

  it('counts the documents on each listing', async () => {
    const counts = Object.fromEntries((await page()).result.map((row) => [row.id, row.attachmentCount]));
    expect(counts).toEqual({ 'three-docs': 3, 'one-doc': 1, 'no-docs': 0 });
  });

  it('reports zero rather than null for a listing with none, so the card can compare it', async () => {
    const row = (await page()).result.find((entry) => entry.id === 'no-docs');
    expect(row.attachmentCount).toBe(0);
  });

  it('does not multiply the page, which a join would', async () => {
    const result = await page();
    expect(result.result.map((row) => row.id).sort()).toEqual(['no-docs', 'one-doc', 'three-docs']);
    // The count query has no knowledge of attachments at all, so a duplicated page would also make
    // the total disagree with what is on it.
    expect(result.totalNumber).toBe(3);
  });
});
