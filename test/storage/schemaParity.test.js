/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import crypto from 'crypto';
import fs from 'fs';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createFacade } from '../../lib/services/storage/db.js';
import { createSqliteDriver } from '../../lib/services/storage/drivers/sqliteDriver.js';
import { listMigrationFiles, runMigrations } from '../../lib/services/storage/migrations/migrate.js';
import { fromJson } from '../../lib/utils.js';
import { createTestDb } from '../helpers/testDb.js';

/**
 * A PostgreSQL database starts from a hand-written baseline instead of migrations 0 to 63. It has
 * to end up where those migrations leave a SQLite database: the same tables, columns, indexes and
 * starting settings, or code that works on one breaks on the other.
 */
describe.skipIf(!process.env.TEST_PG_URL)('PostgreSQL schema against SQLite', () => {
  let sqlite;
  let pg;

  beforeAll(async () => {
    sqlite = createFacade();
    await sqlite.useDriver(createSqliteDriver({ file: ':memory:' }));
    await runMigrations({ facade: sqlite });
    pg = await createTestDb({ dialect: 'postgres' });
  });

  afterAll(async () => {
    await sqlite.close();
  });

  const sqliteColumns = async (table) =>
    sqlite.query(`SELECT name, "notnull" AS not_null, pk FROM pragma_table_info(?)`, [table]);

  const pgColumns = async (table) =>
    pg.query(
      `SELECT c.column_name AS name,
              CASE WHEN c.is_nullable = 'NO' THEN 1 ELSE 0 END AS not_null,
              CASE WHEN EXISTS (
                SELECT 1 FROM information_schema.table_constraints tc
                  JOIN information_schema.key_column_usage k
                    ON k.constraint_name = tc.constraint_name AND k.table_name = tc.table_name
                 WHERE tc.table_name = c.table_name AND tc.constraint_type = 'PRIMARY KEY'
                   AND k.column_name = c.column_name) THEN 1 ELSE 0 END AS pk
         FROM information_schema.columns c
        WHERE c.table_schema = current_schema() AND c.table_name = ?`,
      [table],
    );

  it('has the same tables', async () => {
    expect(await pg.listTables()).toEqual(await sqlite.listTables());
  });

  it('has the same columns, and the same ones may not be empty', async () => {
    for (const table of await sqlite.listTables()) {
      const shape = (columns) =>
        columns
          // SQLite lets a TEXT primary key be NULL, PostgreSQL never does.
          .map((c) => `${c.name}${c.pk > 0 ? ' pk' : c.not_null ? ' not null' : ''}`)
          .sort();
      expect(shape(await pgColumns(table)), table).toEqual(shape(await sqliteColumns(table)));
    }
  });

  it('has the same indexes', async () => {
    const sqliteIndexes = await sqlite.query(
      `SELECT name, tbl_name AS "table" FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name`,
    );
    const pgIndexes = await pg.query(
      `SELECT indexname AS name, tablename AS "table" FROM pg_indexes
        WHERE schemaname = current_schema() AND indexname NOT IN (SELECT conname FROM pg_constraint)
        ORDER BY indexname`,
    );
    expect(pgIndexes).toEqual(sqliteIndexes);
  });

  it('starts with the same settings', async () => {
    const settings = async (facade) =>
      Object.fromEntries(
        (await facade.query('SELECT name, value FROM settings WHERE user_id IS NULL')).map((r) => [
          r.name,
          fromJson(r.value, null),
        ]),
      );
    expect(await settings(pg)).toEqual(await settings(sqlite));
  });

  it('records every migration with the checksum of its file', async () => {
    const recorded = await pg.query('SELECT name, checksum FROM schema_migrations ORDER BY id');
    const files = listMigrationFiles().map((m) => ({
      name: m.name,
      checksum: crypto.createHash('sha256').update(fs.readFileSync(m.path)).digest('hex'),
    }));
    expect(recorded).toEqual(files);
  });

  it('does nothing on a second run', async () => {
    await runMigrations({ facade: pg });
    expect((await pg.get('SELECT count(*) AS c FROM schema_migrations')).c).toBe(listMigrationFiles().length);
  });
});
