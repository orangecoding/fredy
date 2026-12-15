/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { createPostgresDriver, sanitizePgError } from '../../lib/services/storage/drivers/postgresDriver.js';
import { createTestDb, testTarget } from '../helpers/testDb.js';

const PASSWORD = `pw@:/#%'" ä`;

describe('sanitizePgError', () => {
  const target = { password: PASSWORD };

  it('replaces the password and its URL form, and keeps the code', () => {
    const error = Object.assign(
      new Error(`connect failed for ${PASSWORD} (postgres://u:${encodeURIComponent(PASSWORD)}@h/db)`),
      { code: '28P01' },
    );

    const clean = sanitizePgError(error, target);

    expect(clean.message).toBe('connect failed for *** (postgres://u:***@h/db)');
    expect(clean.code).toBe('28P01');
    expect(clean).not.toHaveProperty('cause');
  });

  it('keeps what PostgreSQL says about the failed statement', () => {
    const error = Object.assign(new Error('duplicate key'), {
      code: '23505',
      detail: `Key (password)=(${PASSWORD}) already exists.`,
      constraint: 'users_pkey',
    });

    const clean = sanitizePgError(error, target);

    expect(clean).toMatchObject({
      code: '23505',
      constraint: 'users_pkey',
      detail: 'Key (password)=(***) already exists.',
    });
  });

  it('passes a message through when there is no password', () => {
    expect(sanitizePgError(new Error('boom'), { password: '' }).message).toBe('boom');
  });

  it('spells out a refused connection to a host with two addresses, which arrives without a message', () => {
    // What Node hands over for `localhost` when nothing listens: one error per address tried, in
    // an AggregateError whose own message is empty.
    const error = Object.assign(
      new AggregateError(
        [new Error('connect ECONNREFUSED ::1:5432'), new Error(`connect ECONNREFUSED 127.0.0.1:5432 ${PASSWORD}`)],
        '',
      ),
      { code: 'ECONNREFUSED' },
    );

    const clean = sanitizePgError(error, target);

    expect(clean.message).toBe('connect ECONNREFUSED ::1:5432; connect ECONNREFUSED 127.0.0.1:5432 ***');
    expect(clean.code).toBe('ECONNREFUSED');
  });
});

describe.skipIf(!process.env.TEST_PG_URL)('PostgreSQL driver', () => {
  let db;
  let driver;

  beforeEach(async () => {
    db = await createTestDb({ dialect: 'postgres', migrate: false });
    driver = db.driver;
    await db.execute('CREATE TABLE items (id BIGINT PRIMARY KEY, name TEXT, data BYTEA)');
  });

  it('says it is PostgreSQL', () => {
    expect(db.dialect).toBe('postgres');
  });

  it('hands back BIGINT and NUMERIC as numbers', async () => {
    const row = await db.get('SELECT 9007199254740991::bigint AS big, 1.5::numeric AS num, count(*) AS c FROM items');
    expect(row).toEqual({ big: 9007199254740991, num: 1.5, c: 0 });
  });

  it('round-trips bytes', async () => {
    const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    await db.execute('INSERT INTO items (id, data) VALUES (?, ?)', [1, bytes]);
    expect((await db.get('SELECT data FROM items WHERE id = @id', { id: 1 })).data.equals(bytes)).toBe(true);
  });

  it('reports changed rows and RETURNING rows', async () => {
    const inserted = await db.execute('INSERT INTO items (id, name) VALUES (1, @a), (2, @b) RETURNING id', {
      a: 'a',
      b: 'b',
    });
    expect(inserted).toEqual({ changes: 2, rows: [{ id: 1 }, { id: 2 }] });
    expect(await db.execute('DELETE FROM items WHERE id > 5')).toEqual({ changes: 0, rows: [] });
  });

  it('rolls a failed transaction back', async () => {
    await expect(
      db.withTransaction(async (tx) => {
        await tx.execute('INSERT INTO items (id) VALUES (1)');
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await db.query('SELECT id FROM items')).toEqual([]);
  });

  it('lets a storage call made inside a transaction see its writes', async () => {
    await db.withTransaction(async () => {
      await db.execute('INSERT INTO items (id) VALUES (1)');
      expect(await db.get('SELECT count(*) AS c FROM items')).toEqual({ c: 1 });
    });
  });

  it('rolls a nested transaction back on its own', async () => {
    await db.withTransaction(async () => {
      await db.execute('INSERT INTO items (id) VALUES (1)');
      await expect(
        db.withTransaction(async () => {
          await db.execute('INSERT INTO items (id) VALUES (2)');
          throw new Error('inner');
        }),
      ).rejects.toThrow('inner');
    });
    expect(await db.query('SELECT id FROM items ORDER BY id')).toEqual([{ id: 1 }]);
  });

  it('reads in batches, with parameters, in one stable pass', async () => {
    for (let id = 1; id <= 25; id++) await db.execute('INSERT INTO items (id, name) VALUES (?, ?)', [id, `n${id}`]);
    const batches = [];
    for await (const rows of db.iterate('SELECT id FROM items WHERE id > ? ORDER BY id', [5], 7)) {
      batches.push(rows.map((r) => r.id));
    }
    expect(batches.map((b) => b.length)).toEqual([7, 7, 6]);
    expect(batches.flat()).toEqual(Array.from({ length: 20 }, (_, i) => i + 6));
  });

  it('gives its connection back when a reader stops early', async () => {
    for (let id = 1; id <= 10; id++) await db.execute('INSERT INTO items (id) VALUES (?)', [id]);
    for await (const rows of db.iterate('SELECT id FROM items', [], 2)) {
      expect(rows).toHaveLength(2);
      break;
    }
    // The pool hands out the connection given back last. Were it still in the reader's read-only
    // transaction, this write would fail.
    await db.execute('INSERT INTO items (id) VALUES (100)');
    expect(await db.get('SELECT count(*) AS c FROM items')).toEqual({ c: 11 });
  });

  it('sees its own tables only', async () => {
    expect(await db.tableExists('items')).toBe(true);
    expect(await db.tableExists('pg_class')).toBe(false);
    expect(await db.listTables()).toEqual(['items']);
  });

  it('describes the server', async () => {
    const info = await driver.serverInfo();
    expect(info.version).toMatch(/^\d+/);
    expect(typeof info.superuser).toBe('boolean');
    expect(typeof info.canCreateDb).toBe('boolean');
    expect(info.sizeBytes).toBeGreaterThan(0);
  });

  it('never repeats the password of a refused login', async () => {
    const { name } = await db.get('SELECT current_database() AS name');
    const wrong = createPostgresDriver({ ...testTarget(), name, password: PASSWORD });
    try {
      const error = await wrong.query('SELECT 1').catch((e) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).not.toContain(PASSWORD);
      expect(error.message).not.toContain(encodeURIComponent(PASSWORD));
    } finally {
      await wrong.close();
    }
  });
});
