/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import db from '../../../lib/services/storage/db.js';
import { createTestDb } from '../../helpers/testDb.js';
import {
  runMigrations,
  MIGRATIONS_DIR,
  LAST_SQLITE_ONLY_MIGRATION,
} from '../../../lib/services/storage/migrations/migrate.js';

let dir;

// Migrations up to 63 only ever run on SQLite: a PostgreSQL database starts from the baseline schema
// and records them as applied.
const onPostgres = Boolean(process.env.TEST_PG_URL);

/** Write a migration file into the test's own migrations folder. */
const write = (name, source) => fs.writeFileSync(path.join(dir, name), source);

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fredy-migrations-'));
  fs.copyFileSync(path.join(MIGRATIONS_DIR, '0.init.js'), path.join(dir, '0.init.js'));
  await createTestDb({ migrate: false });
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('runMigrations', () => {
  it('treats migrations up to 63 as SQLite-only', () => {
    expect(LAST_SQLITE_ONLY_MIGRATION).toBe(63);
  });

  it('returns without touching the database when the folder holds no migration', async () => {
    fs.rmSync(path.join(dir, '0.init.js'));
    await runMigrations({ dir });
    expect(await db.listTables()).toEqual([]);
  });

  it.skipIf(!onPostgres)('records SQLite-only migrations on PostgreSQL without running them', async () => {
    write('1.a.js', "export function up(db) { db.exec('CREATE TABLE a (v INTEGER)'); }");
    await runMigrations({ dir });
    expect(await db.tableExists('a')).toBe(false);
    expect(await db.tableExists('listings')).toBe(true);
    const names = (await db.query('SELECT name FROM schema_migrations ORDER BY id')).map((r) => r.name);
    expect(names).toEqual(['0.init.js', '1.a.js']);
  });

  it.skipIf(onPostgres)('applies SQLite-only migrations and records each', async () => {
    write('1.a.js', "export function up(db) { db.exec('CREATE TABLE a (v INTEGER); INSERT INTO a VALUES (1)'); }");
    await runMigrations({ dir });
    expect(await db.query('SELECT v FROM a')).toEqual([{ v: 1 }]);
    const names = (await db.query('SELECT name FROM schema_migrations ORDER BY id')).map((r) => r.name);
    expect(names).toEqual(['0.init.js', '1.a.js']);
  });

  it.skipIf(onPostgres)('skips a migration it already applied', async () => {
    write(
      '1.a.js',
      "export function up(db) { db.exec('CREATE TABLE IF NOT EXISTS a (v INTEGER); INSERT INTO a VALUES (1)'); }",
    );
    await runMigrations({ dir });
    await runMigrations({ dir });
    expect(await db.query('SELECT v FROM a')).toEqual([{ v: 1 }]);
  });

  it.skipIf(onPostgres)(
    'repairs the checksum of an applied migration whose file changed, without running it again',
    async () => {
      write('1.a.js', "export function up(db) { db.exec('CREATE TABLE a (v INTEGER); INSERT INTO a VALUES (1)'); }");
      await runMigrations({ dir });
      const before = (await db.get("SELECT checksum FROM schema_migrations WHERE name = '1.a.js'")).checksum;
      fs.appendFileSync(path.join(dir, '1.a.js'), '\n// reworded\n');
      await runMigrations({ dir });
      const after = (await db.get("SELECT checksum FROM schema_migrations WHERE name = '1.a.js'")).checksum;
      expect(after).not.toBe(before);
      expect(await db.query('SELECT v FROM a')).toEqual([{ v: 1 }]);
    },
  );

  it.skipIf(onPostgres)('rolls back a failing SQLite-only migration and names it', async () => {
    write('1.bad.js', "export function up(db) { db.exec('CREATE TABLE b (v INTEGER)'); throw new Error('nope'); }");
    await expect(runMigrations({ dir })).rejects.toThrow('Migration failed and was rolled back: 1.bad.js');
    expect(await db.tableExists('b')).toBe(false);
    expect(await db.get("SELECT 1 AS found FROM schema_migrations WHERE name = '1.bad.js'")).toBeUndefined();
  });

  it('runs a migration above 63 with the facade transaction', async () => {
    write(
      '64.test.js',
      "export async function up(tx) { await tx.execute('CREATE TABLE z (id INTEGER)'); await tx.execute('INSERT INTO z VALUES (1)'); }",
    );
    await runMigrations({ dir });
    expect(await db.query('SELECT id FROM z')).toEqual([{ id: 1 }]);
    const row = await db.get("SELECT applied_at FROM schema_migrations WHERE name = '64.test.js'");
    expect(row.applied_at).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  });

  it('rolls back a failing async migration and names it', async () => {
    write(
      '64.bad.js',
      "export async function up(tx) { await tx.execute('CREATE TABLE y (id INTEGER)'); throw new Error('nope'); }",
    );
    await expect(runMigrations({ dir })).rejects.toThrow('Migration failed and was rolled back: 64.bad.js');
    expect(await db.tableExists('y')).toBe(false);
    expect(await db.get("SELECT 1 AS found FROM schema_migrations WHERE name = '64.bad.js'")).toBeUndefined();
  });

  it('applies every shipped migration on a fresh database', async () => {
    await runMigrations();
    expect(await db.tableExists('listings')).toBe(true);
  });
});
