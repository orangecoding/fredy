/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import db, { createFacade } from '../../lib/services/storage/db.js';
import { createSqliteDriver } from '../../lib/services/storage/drivers/sqliteDriver.js';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(async () => {
  await db.useDriver(createSqliteDriver({ file: ':memory:' }));
  await db.execute('CREATE TABLE t (id INTEGER PRIMARY KEY, x INTEGER)');
});

afterEach(async () => {
  await db.close();
});

describe('db facade on SQLite', () => {
  it('query returns rows for named and positional params', async () => {
    expect(await db.query('SELECT @a AS x', { a: 1 })).toEqual([{ x: 1 }]);
    expect(await db.query('SELECT ? AS x', [1])).toEqual([{ x: 1 }]);
  });

  it('get returns the first row or undefined', async () => {
    await db.execute('INSERT INTO t (x) VALUES (7)');
    expect(await db.get('SELECT x FROM t')).toEqual({ x: 7 });
    expect(await db.get('SELECT x FROM t WHERE x = 8')).toBeUndefined();
  });

  it('execute reports changes', async () => {
    await db.execute('INSERT INTO t (x) VALUES (1), (2)');
    const r = await db.execute('UPDATE t SET x = x + 1');
    expect(r.changes).toBe(2);
    expect(r.rows).toEqual([]);
  });

  it('execute returns rows of RETURNING', async () => {
    const r = await db.execute('INSERT INTO t (x) VALUES (5) RETURNING id, x');
    expect(r.changes).toBe(1);
    expect(r.rows).toEqual([{ id: 1, x: 5 }]);
  });

  it('withTransaction commits on return and rolls back on throw', async () => {
    const value = await db.withTransaction(async (tx) => {
      await tx.execute('INSERT INTO t (x) VALUES (1)');
      return 'done';
    });
    expect(value).toBe('done');
    await expect(
      db.withTransaction(async (tx) => {
        await tx.execute('INSERT INTO t (x) VALUES (2)');
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await db.query('SELECT x FROM t')).toEqual([{ x: 1 }]);
  });

  it('a call outside an open transaction waits for it', async () => {
    const tx = db.withTransaction(async (t) => {
      await t.execute('INSERT INTO t (x) VALUES (1)');
      await wait(20);
      await t.execute('INSERT INTO t (x) VALUES (2)');
    });
    const outside = db.get('SELECT count(*) AS c FROM t');
    await tx;
    expect((await outside).c).toBe(2);
  });

  it('transactions waiting for the same one run one after another', async () => {
    const first = db.withTransaction(async (tx) => {
      await tx.execute('INSERT INTO t (x) VALUES (1)');
      await wait(20);
    });
    const waiting = [2, 3, 4].map((x) =>
      db.withTransaction(async (tx) => {
        await tx.execute('INSERT INTO t (x) VALUES (?)', [x]);
        await wait(5);
      }),
    );
    await Promise.all([first, ...waiting]);
    expect((await db.query('SELECT x FROM t ORDER BY x')).map((r) => r.x)).toEqual([1, 2, 3, 4]);
  });

  it('a write waiting for a transaction never lands inside the next one', async () => {
    const first = db.withTransaction(async () => wait(20));
    const failing = db
      .withTransaction(async (tx) => {
        await wait(10);
        await tx.execute('INSERT INTO t (x) VALUES (2)');
        throw new Error('roll back');
      })
      .catch(() => {});
    const write = db.execute('INSERT INTO t (x) VALUES (1)');
    await Promise.all([first, write, failing]);
    expect((await db.query('SELECT x FROM t')).map((r) => r.x)).toEqual([1]);
  });

  it('a storage call made inside a transaction joins it instead of waiting for it', async () => {
    const count = await db.withTransaction(async (tx) => {
      await tx.execute('INSERT INTO t (x) VALUES (1)');
      return (await db.get('SELECT count(*) AS c FROM t')).c;
    });
    expect(count).toBe(1);
  });

  it('a nested withTransaction rolls back only its own part', async () => {
    await db.withTransaction(async (tx) => {
      await tx.execute('INSERT INTO t (x) VALUES (1)');
      await expect(
        db.withTransaction(async (inner) => {
          await inner.execute('INSERT INTO t (x) VALUES (2)');
          throw new Error('inner');
        }),
      ).rejects.toThrow('inner');
    });
    expect(await db.query('SELECT x FROM t')).toEqual([{ x: 1 }]);
  });

  it('iterate yields batches', async () => {
    await db.withTransaction(async (tx) => {
      for (let i = 0; i < 2500; i++) await tx.execute('INSERT INTO t (x) VALUES (?)', [i]);
    });
    const sizes = [];
    for await (const batch of db.iterate('SELECT x FROM t ORDER BY id', {}, 1000)) sizes.push(batch.length);
    expect(sizes).toEqual([1000, 1000, 500]);
  });

  it('tableExists and listTables see Fredy tables only', async () => {
    expect(await db.tableExists('t')).toBe(true);
    expect(await db.tableExists('nope')).toBe(false);
    await db.execute('CREATE TABLE u (id INTEGER PRIMARY KEY AUTOINCREMENT)');
    expect(await db.listTables()).toEqual(['t', 'u']);
  });

  it('raw() returns the better-sqlite3 handle on SQLite', () => {
    expect(db.raw()).toBeInstanceOf(Database);
    expect(db.dialect).toBe('sqlite');
  });

  it('wraps an existing handle', async () => {
    const handle = new Database(':memory:');
    handle.exec("CREATE TABLE w (v TEXT); INSERT INTO w VALUES ('a')");
    await db.useDriver(createSqliteDriver({ handle }));
    expect(await db.query('SELECT v FROM w')).toEqual([{ v: 'a' }]);
    expect(db.raw()).toBe(handle);
  });

  it('registers fredy_address_has_place', async () => {
    expect(await db.get("SELECT fredy_address_has_place('Unterbilk, Düsseldorf', 'Bilk') AS m")).toEqual({ m: 0 });
  });

  it('opens a file in WAL mode with foreign keys on', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fredy-db-'));
    try {
      await db.useDriver(createSqliteDriver({ file: path.join(dir, 'sub', 'listings.db') }));
      expect(db.raw().pragma('journal_mode', { simple: true })).toBe('wal');
      expect(db.raw().pragma('foreign_keys', { simple: true })).toBe(1);
      await db.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prepares a statement once and reuses it', async () => {
    const handle = new Database(':memory:');
    await db.useDriver(createSqliteDriver({ handle }));
    const prepare = vi.spyOn(handle, 'prepare');
    await db.query('SELECT 1 AS one');
    await db.query('SELECT 1 AS one');
    expect(prepare).toHaveBeenCalledTimes(1);
  });
});

describe('holding writes while the database is migrated', () => {
  const xs = async (on = db) => (await on.query('SELECT x FROM t ORDER BY x')).map((r) => r.x);

  it('a write waits for the release while reads go on', async () => {
    await db.execute('INSERT INTO t (x) VALUES (1)');
    await db.holdWrites();
    const landed = [];
    const writes = [
      db.execute('INSERT INTO t (x) VALUES (2)').then(() => landed.push(2)),
      db.query('INSERT INTO t (x) VALUES (3) RETURNING x').then(() => landed.push(3)),
    ];
    await wait(10);
    expect(landed).toEqual([]);
    expect(await xs()).toEqual([1]);
    db.releaseWrites();
    await Promise.all(writes);
    expect(await xs()).toEqual([1, 2, 3]);
  });

  it('waits for a transaction under way and holds one that has not begun', async () => {
    const open = db.withTransaction(async (tx) => {
      await tx.execute('INSERT INTO t (x) VALUES (1)');
      await wait(20);
    });
    await wait(1);
    await db.holdWrites();
    expect(await xs()).toEqual([1]);
    const later = db.withTransaction((tx) => tx.execute('INSERT INTO t (x) VALUES (2)'));
    await wait(10);
    expect(await xs()).toEqual([1]);
    db.releaseWrites();
    await Promise.all([open, later]);
    expect(await xs()).toEqual([1, 2]);
  });

  it('a held write lands on the database the facade runs on after the release', async () => {
    await db.holdWrites();
    const write = db.execute('INSERT INTO t (x) VALUES (1)');
    const old = db.driver;
    const next = createSqliteDriver({ file: ':memory:' });
    await next.execute('CREATE TABLE t (id INTEGER PRIMARY KEY, x INTEGER)');
    await db.useDriver(next);
    db.releaseWrites();
    await write;
    expect(await xs(next)).toEqual([1]);
    expect(await xs(old)).toEqual([]);
    await old.close();
  });
});

describe('db facade before init', () => {
  it('refuses to open a database instead of falling back to the default file', async () => {
    const fresh = createFacade();
    await expect(Promise.resolve().then(() => fresh.query('SELECT 1'))).rejects.toThrow(/db\.init\(\)/);
    expect(fresh.driver).toBeNull();
  });
});
