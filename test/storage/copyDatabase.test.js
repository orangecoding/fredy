/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect } from 'vitest';
import { createFacade } from '../../lib/services/storage/db.js';
import { createSqliteDriver } from '../../lib/services/storage/drivers/sqliteDriver.js';
import { runMigrations } from '../../lib/services/storage/migrations/migrate.js';
import { postgresColumnTypes } from '../../lib/services/storage/migrations/pg/baseline.js';
import {
  BATCH_SIZE,
  copyDatabase,
  countRows,
  findMisfits,
  leftBehind,
  tableOrder,
} from '../../lib/services/storage/migration/copyDatabase.js';
import { createTestDb, forEachDialect } from '../helpers/testDb.js';

const onPostgres = Boolean(process.env.TEST_PG_URL);

/** A migrated SQLite database of its own, next to the shared facade createTestDb points. */
async function sqliteFacade() {
  const facade = createFacade();
  await facade.useDriver(createSqliteDriver({ file: ':memory:' }));
  await runMigrations({ facade });
  return facade;
}

const CREATED_AT = 1797357587000;
const TITLE = 'Schöne Wohnung, Größe 65,5 m² – Straße am Fluß';

/** A SQLite database holding a bit of everything a copy has to carry over unchanged. */
async function seededSource() {
  const source = await sqliteFacade();
  await source.execute(`INSERT INTO users (id, username, password, is_admin) VALUES ('u1', 'jörg', 'x', 1)`);
  await source.execute(`INSERT INTO jobs (id, user_id, name) VALUES ('j1', 'u1', 'Wohnung in Köln')`);
  await source.execute(
    `INSERT INTO listings (id, job_id, hash, provider, title, price, size, rooms, created_at, description, latitude, longitude)
     VALUES ('l1', 'j1', 'h1', 'kleinanzeigen', ?, 1250, 65.5, 2.5, ?, NULL, 50.9375, 6.9603)`,
    [TITLE, CREATED_AT],
  );
  await source.execute(`INSERT INTO listing_media (listing_id, gallery, created_at) VALUES ('l1', ?, ?)`, [
    Buffer.from([0, 1, 2, 254, 255]),
    CREATED_AT,
  ]);
  for (const id of [1, 2, 3]) {
    await source.execute(`INSERT INTO debug_logs (id, ts, level, message, byte_size) VALUES (?, ?, 'info', 'ä', 2)`, [
      id,
      CREATED_AT,
    ]);
  }
  return source;
}

/**
 * What Fredy's own history left in older databases: a column migration 8 meant to drop and never
 * did, and a table of migration 32, which migration 36 replaced under another name.
 */
async function withLeftovers(source) {
  await source.execute(`ALTER TABLE listings ADD COLUMN city TEXT`);
  await source.execute(`UPDATE listings SET city = 'Köln'`);
  await source.execute(`CREATE TABLE oauth_clients (id TEXT PRIMARY KEY, name TEXT)`);
  await source.execute(`INSERT INTO oauth_clients (id, name) VALUES ('c1', 'old client')`);
  return source;
}

/**
 * Every row of a table, keys sorted and rows sorted, so two databases compare however each orders
 * its columns and rows. `textTypes` names the table's PostgreSQL TEXT columns, whose numbers are
 * compared as text: SQLite turns the text '9998' into a number in a column declared JSON, and
 * PostgreSQL hands the same value back as the text it is.
 */
async function rowsOf(facade, table, textTypes = null) {
  const rows = await facade.query(`SELECT * FROM "${table}"`);
  const sorted = rows.map((row) =>
    Object.fromEntries(
      Object.keys(row)
        .sort()
        .map((key) => {
          const value = row[key];
          return [key, textTypes?.[key] === 'TEXT' && typeof value === 'number' ? String(value) : value];
        }),
    ),
  );
  return sorted.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

/** Whether `b` holds what `a` holds, table by table. */
async function expectSameRows(a, b) {
  const types = a.dialect !== b.dialect ? postgresColumnTypes() : {};
  for (const table of await tableOrder(a)) {
    expect({ table, rows: await rowsOf(b, table, types[table]) }).toEqual({
      table,
      rows: await rowsOf(a, table, types[table]),
    });
  }
}

forEachDialect((dialect) => {
  describe(`copying on ${dialect}`, () => {
    it('orders tables parents first and leaves schema_migrations out', async () => {
      const facade = await createTestDb({ dialect });

      const order = await tableOrder(facade);

      expect(order).not.toContain('schema_migrations');
      expect(order.indexOf('users')).toBeLessThan(order.indexOf('jobs'));
      expect(order.indexOf('jobs')).toBeLessThan(order.indexOf('listings'));
      expect(order.indexOf('listings')).toBeLessThan(order.indexOf('listing_media'));
      expect(order.indexOf('configured_adapter')).toBeLessThan(order.indexOf('notification_feed_item'));
    });

    it(`copies every row of a SQLite database into ${dialect} as it is, ids included`, async () => {
      const source = await seededSource();
      const target = await createTestDb({ dialect });

      const result = await copyDatabase(source, target);

      await expectSameRows(source, target);
      const tables = await tableOrder(source);
      expect(result.tables).toEqual(await countRows(source, tables));
      expect(result.tables).toMatchObject({ users: 1, jobs: 1, listings: 1, listing_media: 1, debug_logs: 3 });
      const listing = await target.get(`SELECT title, rooms, created_at, description FROM listings WHERE id = 'l1'`);
      expect(listing).toEqual({ title: TITLE, rooms: 2.5, created_at: CREATED_AT, description: null });
    });

    it('leaves behind what older versions of Fredy left in the database, and copies the rest', async () => {
      const source = await withLeftovers(await seededSource());
      const target = await createTestDb({ dialect });

      const result = await copyDatabase(source, target);

      expect(result.tables).not.toHaveProperty('oauth_clients');
      expect(result.tables).toMatchObject({ users: 1, jobs: 1, listings: 1, listing_media: 1, debug_logs: 3 });
      expect(await target.tableExists('oauth_clients')).toBe(false);
      expect(await target.get(`SELECT * FROM listings WHERE id = 'l1'`)).not.toHaveProperty('city');
      expect(await target.get(`SELECT title FROM listings WHERE id = 'l1'`)).toEqual({ title: TITLE });
    });

    it('hands out the next id after the copied ones', async () => {
      const source = await seededSource();
      const target = await createTestDb({ dialect });
      await copyDatabase(source, target);

      await target.execute(`INSERT INTO debug_logs (ts, level, message, byte_size) VALUES (1, 'info', 'next', 4)`);

      expect(await target.get(`SELECT id FROM debug_logs WHERE message = 'next'`)).toEqual({ id: 4 });
    });

    it('stops after the batch it is on when the signal aborts', async () => {
      const source = await sqliteFacade();
      await source.withTransaction(async (tx) => {
        for (let i = 0; i < BATCH_SIZE * 2 + 10; i++) {
          await tx.execute(`INSERT INTO users (id, username, password, is_admin) VALUES (?, ?, 'x', 0)`, [
            `u${i}`,
            `user${i}`,
          ]);
        }
      });
      await source.execute(`INSERT INTO jobs (id, user_id) VALUES ('j1', 'u1')`);
      const target = await createTestDb({ dialect });
      const controller = new AbortController();
      const progress = [];

      const copying = copyDatabase(source, target, {
        signal: controller.signal,
        onProgress: (p) => {
          progress.push(p);
          if (p.table === 'users') controller.abort();
        },
      });

      await expect(copying).rejects.toThrow(/abort/i);
      expect(progress.at(-1)).toEqual({ table: 'users', copied: BATCH_SIZE, total: BATCH_SIZE * 2 + 10 });
      expect(await countRows(target, ['users', 'jobs'])).toEqual({ users: BATCH_SIZE, jobs: 0 });
    });
  });
});

describe('what older versions of Fredy left behind', () => {
  it('names the tables and columns a SQLite database holds that Fredy no longer has', async () => {
    expect(await leftBehind(await seededSource())).toEqual([]);
    expect(await leftBehind(await withLeftovers(await seededSource()))).toEqual(['listings.city', 'oauth_clients']);
  });

  // So a column one of the two lacks is never taken for a leftover and left behind.
  it('knows every table and column of a migrated SQLite database the way PostgreSQL has them', async () => {
    const sqlite = await sqliteFacade();
    const actual = {};
    for (const table of await tableOrder(sqlite)) {
      const columns = await sqlite.query('SELECT name FROM pragma_table_info(?)', [table]);
      actual[table] = columns.map(({ name }) => name).sort();
    }

    const expected = {};
    for (const [table, columns] of Object.entries(postgresColumnTypes())) {
      if (table !== 'schema_migrations') expected[table] = Object.keys(columns).sort();
    }
    expect(actual).toEqual(expected);
  });
});

describe('values PostgreSQL does not take', () => {
  /** A source whose listing holds text in a numeric column and a fraction in an integer one. */
  async function sourceWithMisfits() {
    const source = await seededSource();
    await source.execute(
      `INSERT INTO listings (id, job_id, hash, provider, price, last_checked_at) VALUES ('l-bad', 'j1', 'h2', 'immowelt', 'n/a', 12.5)`,
    );
    return source;
  }

  it('lists them when the copy goes to PostgreSQL', async () => {
    const source = await sourceWithMisfits();

    const misfits = await findMisfits(source, 'postgres');

    expect(misfits).toEqual([
      { table: 'listings', column: 'last_checked_at', rowId: 'l-bad', value: '12.5' },
      { table: 'listings', column: 'price', rowId: 'l-bad', value: 'n/a' },
    ]);
  });

  it('lists none when the copy goes to SQLite, which keeps any value', async () => {
    expect(await findMisfits(await sourceWithMisfits(), 'sqlite')).toEqual([]);
  });

  it.skipIf(!onPostgres)('stores them as NULL when asked to', async () => {
    const source = await sourceWithMisfits();
    const target = await createTestDb({ dialect: 'postgres' });

    await copyDatabase(source, target, { emptyMisfits: true });

    expect(await target.get(`SELECT price, last_checked_at FROM listings WHERE id = 'l-bad'`)).toEqual({
      price: null,
      last_checked_at: null,
    });
    expect(await target.get(`SELECT price FROM listings WHERE id = 'l1'`)).toEqual({ price: 1250 });
  });

  it.skipIf(!onPostgres)('stops the copy at the first one, naming where it sits, when not asked to', async () => {
    const source = await sourceWithMisfits();
    const target = await createTestDb({ dialect: 'postgres' });

    await expect(copyDatabase(source, target)).rejects.toThrow(/listings\.(price|last_checked_at)/);
  });
});

describe.skipIf(!onPostgres)('PostgreSQL round trip', () => {
  it('copies SQLite to PostgreSQL and back without changing a row', async () => {
    const source = await seededSource();
    const postgres = await createTestDb({ dialect: 'postgres' });
    await copyDatabase(source, postgres);
    const back = await sqliteFacade();

    await copyDatabase(postgres, back);

    await expectSameRows(source, back);
    expect(await back.get(`SELECT gallery FROM listing_media WHERE listing_id = 'l1'`)).toEqual({
      gallery: Buffer.from([0, 1, 2, 254, 255]),
    });
  });

  it('knows the type of every column of a migrated PostgreSQL database', async () => {
    const facade = await createTestDb({ dialect: 'postgres' });
    const rows = await facade.query(
      `SELECT table_name AS "table", column_name AS "column", upper(data_type) AS "type"
         FROM information_schema.columns WHERE table_schema = current_schema()`,
    );
    const actual = {};
    for (const { table, column, type } of rows) (actual[table] ??= {})[column] = type;

    // A migration that adds or changes a PostgreSQL column lists it in ADDED_COLUMNS of
    // pg/baseline.js, or the Check stops telling which values PostgreSQL would refuse.
    expect(postgresColumnTypes()).toEqual(actual);
  });
});
