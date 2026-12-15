/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AdmZip from 'adm-zip';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import db, { createFacade } from '../../lib/services/storage/db.js';
import { createSqliteDriver } from '../../lib/services/storage/drivers/sqliteDriver.js';
import { listMigrationFiles, runMigrations } from '../../lib/services/storage/migrations/migrate.js';
import { createBackupZip, restoreFromZip } from '../../lib/services/storage/backupRestoreService.js';
import { createTestDb } from '../helpers/testDb.js';

const config = vi.hoisted(() => ({ current: null }));

vi.mock('../../lib/services/logger.js', () => ({
  default: { info() {}, warn() {}, error() {}, debug() {}, setDebugLogSink() {} },
}));
vi.mock('../../lib/services/similarity-check/similarityCache.js', () => ({ initSimilarityCache: async () => {} }));
// conf/config.json points at a temporary folder, so a restore on SQLite never touches Fredy's own file.
vi.mock('../../lib/utils.js', async (original) => ({
  ...(await original()),
  readConfigFromStorage: async () => config.current,
}));

const folders = [];
const newFolder = () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fredy-pg-backup-'));
  folders.push(folder);
  return folder;
};

// Never empty: without a sqlitepath the config means /db, Fredy's own database.
beforeEach(() => {
  config.current = { sqlitepath: path.relative(process.cwd(), newFolder()) };
});

afterEach(() => {
  for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true });
});

async function seed(facade, { price = 1250 } = {}) {
  await facade.execute(`INSERT INTO users (id, username, password, is_admin) VALUES ('admin1', 'admin', 'x', 1)`);
  await facade.execute(
    `INSERT INTO jobs (id, user_id, name) VALUES ('j1', 'admin1', 'Wohnung'), ('j2', 'admin1', 'Haus')`,
  );
  await facade.execute(
    `INSERT INTO listings (id, hash, job_id, provider, title, price, size, rooms, created_at)
     VALUES ('l1', 'h1', 'j1', 'immowelt', 'Altbau', ?, 65.5, 2.5, 1797357587000)`,
    [price],
  );
}

async function counts() {
  const result = {};
  for (const table of ['users', 'jobs', 'listings', 'settings']) {
    result[table] = Number((await db.get(`SELECT COUNT(*) AS n FROM ${table}`)).n);
  }
  return result;
}

/** A backup zip as Fredy writes one, around a SQLite file made with `migrations` and `fill`. */
async function backupOf({ upTo = Infinity, fill }) {
  const file = path.join(newFolder(), 'listings.db');
  const facade = createFacade();
  await facade.useDriver(createSqliteDriver({ file }));
  await runMigrations({ facade, files: listMigrationFiles().filter((m) => m.id <= upTo) });
  await fill(facade);
  await facade.close();
  const zip = new AdmZip();
  zip.addLocalFile(file, '', 'listings.db');
  const dbMigration = Math.max(
    ...listMigrationFiles()
      .filter((m) => m.id <= upTo)
      .map((m) => m.id),
  );
  zip.addFile('fredy-backup.json', Buffer.from(JSON.stringify({ formatVersion: 1, dbMigration })));
  return zip.toBuffer();
}

describe.skipIf(!process.env.TEST_PG_URL)('backup and restore on PostgreSQL', () => {
  it('restores a backup made on SQLite, row for row, and makes one that restores on SQLite', async () => {
    await db.close();
    await db.init(config.current);
    await runMigrations();
    await seed(db);
    const before = await counts();
    const fromSqlite = await createBackupZip();

    await createTestDb({ dialect: 'postgres' });
    await restoreFromZip(fromSqlite);

    expect(db.dialect).toBe('postgres');
    expect(await counts()).toEqual(before);
    expect(await db.get(`SELECT rooms, size, created_at FROM listings WHERE id = 'l1'`)).toEqual({
      rooms: 2.5,
      size: 65.5,
      created_at: 1797357587000,
    });

    const fromPostgres = await createBackupZip();
    // Back on the SQLite file of the start, with a row less than the backup holds.
    await db.close();
    await db.execute(`DELETE FROM jobs WHERE id = 'j2'`);
    await restoreFromZip(fromPostgres);

    expect(db.dialect).toBe('sqlite');
    expect(await counts()).toEqual(before);
  });

  it('restores a backup of an older Fredy, bringing it up to date first', async () => {
    const zip = await backupOf({ upTo: 60, fill: (facade) => seed(facade) });
    await createTestDb({ dialect: 'postgres' });

    const result = await restoreFromZip(zip);

    expect(db.dialect).toBe('postgres');
    expect(result.details.severity).toBe('warning');
    expect(await db.get(`SELECT name FROM jobs WHERE id = 'j2'`)).toEqual({ name: 'Haus' });
    expect(await db.get(`SELECT COUNT(*) AS n FROM settings WHERE id IS NULL`)).toEqual({ n: 0 });
  });

  it('leaves PostgreSQL as it was when the restore fails halfway', async () => {
    await createTestDb({ dialect: 'postgres' });
    await db.execute(`INSERT INTO users (id, username, password) VALUES ('before', 'before', 'x')`);
    const before = await counts();
    // Users and jobs go in first; the listing's price is not a number, which PostgreSQL refuses.
    const zip = await backupOf({ fill: (facade) => seed(facade, { price: 'on request' }) });

    await expect(restoreFromZip(zip)).rejects.toThrow(/listings\.price/);

    expect(await counts()).toEqual(before);
    expect(await db.query(`SELECT id FROM users`)).toEqual([{ id: 'before' }]);
  });
});
