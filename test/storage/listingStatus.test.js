/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

// We mock db.js so we can assert which SQL the storage layer
// runs and with which params, without spinning up a real SQLite DB.

const calls = {
  execute: [],
  query: [],
};

const sqliteMock = {
  get: async (sql, params) => (await sqliteMock.query(sql, params))?.[0],
  execute: (sql, params) => {
    calls.execute.push({ sql, params });
    // Default: pretend 1 row was affected (so setListingStatus reports success).
    return { changes: 1 };
  },
  query: (sql, params) => {
    calls.query.push({ sql, params });
    // Return shape varies by test - overridden via queryHandler when needed.
    if (sqliteMock.__queryHandler) return sqliteMock.__queryHandler(sql, params);
    return [];
  },
  // Batch updates are chunked inside a transaction (see forEachIdChunk); statements prepared on
  // the transaction's db handle land in the same `calls.execute` log as direct executes.
  withTransaction: (callback) => callback(sqliteMock),
  __queryHandler: null,
};

vi.mock('../../lib/services/storage/db.js', () => ({
  default: sqliteMock,
}));

describe('listingsStorage.setListingStatus', () => {
  let listingsStorage;

  beforeEach(async () => {
    calls.execute.length = 0;
    calls.query.length = 0;
    sqliteMock.__queryHandler = null;
    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  it('runs an UPDATE storing a JSON payload with status and setAt', async () => {
    const before = Date.now();
    const changes = await listingsStorage.setListingStatus('listing-1', 'Applied');
    const after = Date.now();
    expect(changes).toBe(1);
    expect(calls.execute).toHaveLength(1);
    expect(calls.execute[0].sql).toMatch(/UPDATE listings SET status = @status WHERE id = @id/);
    expect(calls.execute[0].params.id).toBe('listing-1');
    const parsed = JSON.parse(calls.execute[0].params.status);
    expect(parsed.status).toBe('applied');
    expect(parsed.setAt).toBeGreaterThanOrEqual(before);
    expect(parsed.setAt).toBeLessThanOrEqual(after);
  });

  it('accepts null to clear the status (no JSON wrapping)', async () => {
    await listingsStorage.setListingStatus('listing-2', null);
    expect(calls.execute[0].params).toEqual({ id: 'listing-2', status: null });
  });

  it('rejects invalid statuses', async () => {
    await expect(listingsStorage.setListingStatus('listing-3', 'maybe')).rejects.toThrow(/Invalid listing status/);
    expect(calls.execute).toHaveLength(0);
  });

  it('returns 0 when no id is supplied (no SQL is run)', async () => {
    const result = await listingsStorage.setListingStatus(null, 'applied');
    expect(result).toBe(0);
    expect(calls.execute).toHaveLength(0);
  });
});

describe('listingsStorage.queryListings statusFilter', () => {
  let listingsStorage;

  beforeEach(async () => {
    calls.execute.length = 0;
    calls.query.length = 0;
    // Return empty rows for both the count and the page-fetch queries.
    sqliteMock.__queryHandler = (sql) => {
      if (/COUNT\(1\)/.test(sql)) return [{ cnt: 0 }];
      return [];
    };
    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  it("adds 'l.status IS NULL' to WHERE when statusFilter is 'none'", async () => {
    await listingsStorage.queryListings({ statusFilter: 'none', userId: 'u1', isAdmin: true });
    const pageQuery = calls.query.find((c) => !/COUNT\(1\)/.test(c.sql));
    expect(pageQuery.sql).toMatch(/\(l\.status IS NULL\)/);
  });

  it('extracts the inner status field via json_extract for a concrete status', async () => {
    await listingsStorage.queryListings({ statusFilter: 'applied', userId: 'u1', isAdmin: true });
    const pageQuery = calls.query.find((c) => !/COUNT\(1\)/.test(c.sql));
    expect(pageQuery.sql).toMatch(/json_extract\(l\.status, '\$\.status'\) = @statusValue/);
    expect(pageQuery.params.statusValue).toBe('applied');
  });

  it('ignores unknown statusFilter values silently', async () => {
    await listingsStorage.queryListings({ statusFilter: 'bogus', userId: 'u1', isAdmin: true });
    const pageQuery = calls.query.find((c) => !/COUNT\(1\)/.test(c.sql));
    expect(pageQuery.sql).not.toMatch(/status/i);
  });

  it('parses the JSON status payload of returned rows into an object', async () => {
    sqliteMock.__queryHandler = (sql) => {
      if (/COUNT\(1\)/.test(sql)) return [{ cnt: 2 }];
      return [
        { id: 'a', status: JSON.stringify({ status: 'applied', setAt: 1700000000000 }) },
        { id: 'b', status: null },
      ];
    };
    const result = await listingsStorage.queryListings({ userId: 'u1', isAdmin: true });
    expect(result.result[0].status).toEqual({ status: 'applied', setAt: 1700000000000 });
    expect(result.result[1].status).toBeNull();
  });
});

describe('listingsStorage.queryListings hiddenOnly', () => {
  let listingsStorage;

  beforeEach(async () => {
    calls.execute.length = 0;
    calls.query.length = 0;
    sqliteMock.__queryHandler = (sql) => {
      if (/COUNT\(1\)/.test(sql)) return [{ cnt: 0 }];
      return [];
    };
    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  it('filters by manually_deleted = 0 by default', async () => {
    await listingsStorage.queryListings({ userId: 'u1', isAdmin: true });
    const pageQuery = calls.query.find((c) => !/COUNT\(1\)/.test(c.sql));
    expect(pageQuery.sql).toMatch(/\(l\.manually_deleted = 0\)/);
  });

  it('filters by manually_deleted = 1 when hiddenOnly is true', async () => {
    await listingsStorage.queryListings({ userId: 'u1', isAdmin: true, hiddenOnly: true });
    const pageQuery = calls.query.find((c) => !/COUNT\(1\)/.test(c.sql));
    expect(pageQuery.sql).toMatch(/\(l\.manually_deleted = 1\)/);
    expect(pageQuery.sql).not.toMatch(/\(l\.manually_deleted = 0\)/);
  });
});

describe('listingsStorage.getAvailableProviders', () => {
  let listingsStorage;

  beforeEach(async () => {
    calls.execute.length = 0;
    calls.query.length = 0;
    sqliteMock.__queryHandler = null;
    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  it('queries distinct providers excluding manually deleted by default', async () => {
    sqliteMock.__queryHandler = () => [{ provider: 'immoscout' }, { provider: 'immowelt' }];
    const result = await listingsStorage.getAvailableProviders({ userId: 'u1', isAdmin: true });
    expect(result).toEqual(['immoscout', 'immowelt']);
    expect(calls.query[0].sql).toMatch(/SELECT DISTINCT l\.provider/);
    expect(calls.query[0].sql).toMatch(/\(l\.manually_deleted = 0\)/);
  });

  it('filters by jobId when jobId is provided', async () => {
    sqliteMock.__queryHandler = () => [{ provider: 'immoscout' }];
    const result = await listingsStorage.getAvailableProviders({ jobId: 'job-1', userId: 'u1', isAdmin: true });
    expect(result).toEqual(['immoscout']);
    expect(calls.query[0].sql).toMatch(/\(l\.job_id = @jobId\)/);
    expect(calls.query[0].params.jobId).toBe('job-1');
  });
});

describe('listingsStorage.restoreListingsById', () => {
  let listingsStorage;

  beforeEach(async () => {
    calls.execute.length = 0;
    calls.query.length = 0;
    sqliteMock.__queryHandler = null;
    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  it('clears the manually_deleted flag and the duplicate mark for the given ids', async () => {
    await listingsStorage.restoreListingsById(['a', 'b']);
    expect(calls.execute).toHaveLength(1);
    expect(calls.execute[0].sql).toMatch(
      /UPDATE listings\s+SET manually_deleted = 0,\s+hidden_as_duplicate = 0\s+WHERE id IN \(\?,\?\)/,
    );
    expect(calls.execute[0].params).toEqual(['a', 'b']);
  });

  it('is a no-op when ids are missing or empty', async () => {
    await listingsStorage.restoreListingsById([]);
    await listingsStorage.restoreListingsById(undefined);
    expect(calls.execute).toHaveLength(0);
  });
});

describe('listingsStorage.getListingById', () => {
  let listingsStorage;

  beforeEach(async () => {
    calls.execute.length = 0;
    calls.query.length = 0;
    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  it('parses the JSON status payload of the returned row', async () => {
    sqliteMock.__queryHandler = () => [
      { id: 'a', status: JSON.stringify({ status: 'rejected', setAt: 1700000000001 }) },
    ];
    const row = await listingsStorage.getListingById('a', 'u1', true);
    expect(row.status).toEqual({ status: 'rejected', setAt: 1700000000001 });
  });

  it('returns null status untouched', async () => {
    sqliteMock.__queryHandler = () => [{ id: 'a', status: null }];
    const row = await listingsStorage.getListingById('a', 'u1', true);
    expect(row.status).toBeNull();
  });

  it('returns null when no row is found', async () => {
    sqliteMock.__queryHandler = () => [];
    const row = await listingsStorage.getListingById('missing', 'u1', true);
    expect(row).toBeNull();
  });

  it('checks only the selected listing job for a non-admin user', async () => {
    sqliteMock.__queryHandler = () => [];

    await listingsStorage.getListingById('a', 'u1', false);

    const { sql, params } = calls.query[0];
    expect(sql).toContain('EXISTS');
    expect(sql).toContain('scoped_job.id = l.job_id');
    expect(sql).toContain('scoped_job.user_id = @userId');
    expect(sql).toContain('json_each(scoped_job.shared_with_user)');
    expect(sql).not.toContain('l.job_id IN');
    expect(params).toMatchObject({ id: 'a', userId: 'u1' });
  });
});

describe('watchListStorage.ensureWatch', () => {
  let watchListStorage;

  beforeEach(async () => {
    calls.execute.length = 0;
    calls.query.length = 0;
    sqliteMock.__queryHandler = null;
    watchListStorage = await import('../../lib/services/storage/watchListStorage.js');
  });

  it('inserts and reports watched=true on first call', async () => {
    // After INSERT, createWatch queries for existence and gets a row back.
    sqliteMock.__queryHandler = () => [{ ok: 1 }];
    const result = await watchListStorage.ensureWatch('listing-1', 'user-1');
    expect(result).toEqual({ watched: true });
    // INSERT should have been issued.
    expect(calls.execute.some((c) => /INSERT INTO watch_list/.test(c.sql))).toBe(true);
  });

  it('returns watched=true when an entry already exists', async () => {
    // Simulate ON CONFLICT being a no-op: execute reports no changes, then SELECT confirms row exists.
    sqliteMock.execute = (sql, params) => {
      calls.execute.push({ sql, params });
      return { changes: 0 };
    };
    sqliteMock.__queryHandler = () => [{ ok: 1 }];
    const result = await watchListStorage.ensureWatch('listing-2', 'user-2');
    expect(result).toEqual({ watched: true });
    // Restore execute to default for subsequent tests.
    sqliteMock.execute = (sql, params) => {
      calls.execute.push({ sql, params });
      return { changes: 1 };
    };
  });

  it('returns watched=false when listingId or userId is missing', async () => {
    expect(await watchListStorage.ensureWatch(null, 'u')).toEqual({ watched: false });
    expect(await watchListStorage.ensureWatch('l', null)).toEqual({ watched: false });
    expect(calls.execute).toHaveLength(0);
  });
});
