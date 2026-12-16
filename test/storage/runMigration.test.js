/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { asAdmin, testTarget } from '../helpers/testDb.js';

const ROOT = path.resolve('.');
const at = (file) => path.join(ROOT, file);

let state;

/**
 * Fredy on a SQLite file of its own in a temporary folder, with its own conf/config.json and marker
 * in another one, and a PostgreSQL database name nobody has created yet.
 */
async function startFredy({ copy, failSwitch = false } = {}) {
  vi.resetModules();
  vi.doMock(at('lib/services/logger.js'), () => ({
    default: { info() {}, warn() {}, error() {}, debug() {}, setDebugLogSink() {} },
  }));
  vi.doMock(at('lib/services/sse/sse-broker.js'), () => ({
    sendToUsers: (ids, event, data) => {
      state.events.push({ ids, event, data: structuredClone(data) });
      state.onEvent?.(data);
    },
  }));
  vi.doMock(at('lib/services/similarity-check/similarityCache.js'), () => ({ initSimilarityCache: async () => {} }));
  // A doMock outlives resetModules, so the copier is put back for every test that keeps it.
  if (copy) vi.doMock(at('lib/services/storage/migration/copyDatabase.js'), copy);
  else vi.doUnmock(at('lib/services/storage/migration/copyDatabase.js'));
  // The caches are refreshed right after the facade moved; failing there is a failure in step 8.
  vi.doMock(at('lib/services/storage/backupRestoreService.js'), async (original) => {
    const actual = await original();
    let calls = 0;
    return {
      ...actual,
      refreshCachesAfterRestore: async () => {
        calls += 1;
        if (failSwitch && calls === 1) throw new Error('settings cache unreadable');
        return actual.refreshCachesAfterRestore();
      },
    };
  });
  const db = (await import(at('lib/services/storage/db.js'))).default;
  const { runMigrations } = await import(at('lib/services/storage/migrations/migrate.js'));
  await db.init(state.config);
  await runMigrations();
  await db.execute(`INSERT INTO users (id, username, password, is_admin) VALUES ('admin1', 'admin', 'x', 1)`);
  await db.execute(
    `INSERT INTO jobs (id, user_id, name) VALUES ('j1', 'admin1', 'Wohnung in Köln'), ('j2', 'admin1', 'Haus')`,
  );
  await db.execute(
    `INSERT INTO listings (id, hash, job_id, provider, title, price, size, rooms, created_at)
     VALUES ('l1', 'h1', 'j1', 'immowelt', 'Altbau in Ehrenfeld', 1250, 65.5, 2.5, 1797357587000)`,
  );
  state.db = db;
  state.runner = await import(at('lib/services/storage/migration/runMigration.js'));
  state.runState = await import(at('lib/services/jobs/run-state.js'));
  return db;
}

const fileOf = (name) => path.join(state.dataFolder, name);
const readConfig = () => JSON.parse(fs.readFileSync(state.paths.config, 'utf8'));
const settled = () =>
  vi.waitFor(
    () => {
      const run = state.runner.currentMigration();
      if (!['done', 'failed', 'cancelled'].includes(run?.phase)) throw new Error(`still ${run?.phase}`);
      return run;
    },
    { timeout: 20_000, interval: 20 },
  );

const counts = async (db) => {
  const result = {};
  for (const table of ['users', 'jobs', 'listings', 'settings']) {
    result[table] = Number((await db.get(`SELECT COUNT(*) AS n FROM ${table}`)).n);
  }
  return result;
};

/** Every row a migration copies: all tables but schema_migrations. */
const allRows = async (db) => {
  let rows = 0;
  for (const table of await db.listTables()) {
    if (table !== 'schema_migrations') rows += Number((await db.get(`SELECT COUNT(*) AS n FROM "${table}"`)).n);
  }
  return rows;
};

const pgDatabaseExists = async (name) =>
  (await asAdmin(`SELECT 1 FROM pg_database WHERE datname = '${name}'`)).length > 0;

beforeEach(() => {
  const dataFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'fredy-run-data-'));
  const confFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'fredy-run-conf-'));
  // sqlitepath reads a leading slash as "inside Fredy's folder", so the temporary folder goes relative.
  const config = { sqlitepath: path.relative(process.cwd(), dataFolder) };
  const paths = { config: path.join(confFolder, 'config.json'), marker: path.join(confFolder, '.db-migration.json') };
  fs.writeFileSync(paths.config, JSON.stringify(config));
  state = {
    dataFolder,
    confFolder,
    config,
    paths,
    events: [],
    pgName: `fredy_test_run_${crypto.randomBytes(4).toString('hex')}`,
  };
});

afterEach(async () => {
  fs.chmodSync(state.dataFolder, 0o755);
  await state.db?.close();
  if (process.env.TEST_PG_URL) await asAdmin(`DROP DATABASE IF EXISTS "${state.pgName}" WITH (FORCE)`);
  fs.rmSync(state.dataFolder, { recursive: true, force: true });
  fs.rmSync(state.confFolder, { recursive: true, force: true });
});

const toPostgres = () => ({ ...testTarget(), name: state.pgName });
const toSqlite = () => ({ client: 'sqlite', path: state.config.sqlitepath });

describe.skipIf(!process.env.TEST_PG_URL)('a database migration', () => {
  it('moves SQLite to PostgreSQL and back, row for row, and removes what it left behind', async () => {
    const db = await startFredy();
    const before = await counts(db);
    const rowsBefore = await allRows(db);
    fs.writeFileSync(fileOf('listings.db.bak-1797357587000'), 'old');

    const started = state.runner.startMigration({
      target: toPostgres(),
      deleteBakFiles: true,
      emptyMisfits: false,
      paths: state.paths,
    });
    const there = await settled();

    expect(there).toMatchObject({ direction: 'to-postgres', phase: 'done', rows: rowsBefore });
    expect(there.error).toBeUndefined();
    expect(readConfig().database).toMatchObject({ client: 'postgres', name: state.pgName });
    expect(db.dialect).toBe('postgres');
    // One setting more: the migration, recorded on the database Fredy runs on now.
    const recorded = { ...before, settings: before.settings + 1 };
    expect(await counts(db)).toEqual(recorded);
    expect(await db.get(`SELECT rooms, size, created_at FROM listings WHERE id = 'l1'`)).toEqual({
      rooms: 2.5,
      size: 65.5,
      created_at: 1797357587000,
    });
    expect(fs.readdirSync(state.dataFolder)).toEqual([]);
    expect(fs.existsSync(state.paths.marker)).toBe(false);
    const last = JSON.parse((await db.get(`SELECT value FROM settings WHERE name = 'databaseLastMigration'`)).value);
    expect(last).toMatchObject({ direction: 'to-postgres', rows: expect.any(Number) });
    expect(last.removed).toEqual(
      expect.arrayContaining([fileOf('listings.db'), fileOf('listings.db.bak-1797357587000')]),
    );
    expect(state.events.map((event) => event.event)).toEqual(state.events.map(() => 'db-migration'));
    // Numbered, so a page can tell the start's answer, which may come last, from a later state.
    expect(started.seq).toBe(0);
    expect(state.events.map((event) => event.data.seq)).toEqual(state.events.map((_, i) => i + 1));
    expect(state.events[0].ids).toEqual(['admin1']);
    expect([...new Set(state.events.map((event) => event.data.phase))]).toEqual([
      'waiting-for-jobs',
      'creating',
      'migrating',
      'copying',
      'comparing',
      'switching',
      'removing',
      'done',
    ]);

    state.runner.startMigration({ target: toSqlite(), deleteBakFiles: false, emptyMisfits: false, paths: state.paths });
    const back = await settled();

    expect(back).toMatchObject({ direction: 'to-sqlite', phase: 'done' });
    expect(readConfig().database).toBeUndefined();
    expect(db.dialect).toBe('sqlite');
    expect(await counts(db)).toEqual(recorded);
    expect(fs.existsSync(fileOf('listings.db'))).toBe(true);
    expect(await pgDatabaseExists(state.pgName)).toBe(true);
    const { createPostgresDriver } = await import(at('lib/services/storage/drivers/postgresDriver.js'));
    const old = createPostgresDriver(toPostgres(), { poolSize: 1 });
    expect(await old.listTables()).toEqual([]);
    await old.close();

    // The database it left is empty, so it is a fine target again.
    state.runner.startMigration({
      target: toPostgres(),
      deleteBakFiles: false,
      emptyMisfits: false,
      paths: state.paths,
    });
    const again = await settled();

    expect(again).toMatchObject({ direction: 'to-postgres', phase: 'done' });
    expect(again.error).toBeUndefined();
    expect(db.dialect).toBe('postgres');
  });

  it('moves a database older versions of Fredy left extra tables and columns in, and leaves those behind', async () => {
    const db = await startFredy();
    await db.execute(`ALTER TABLE listings ADD COLUMN city TEXT`);
    await db.execute(`UPDATE listings SET city = 'Köln'`);
    await db.execute(`CREATE TABLE oauth_clients (id TEXT PRIMARY KEY, name TEXT)`);
    await db.execute(`INSERT INTO oauth_clients (id, name) VALUES ('c1', 'old client')`);
    const before = await counts(db);

    state.runner.startMigration({
      target: toPostgres(),
      deleteBakFiles: false,
      emptyMisfits: false,
      paths: state.paths,
    });
    const there = await settled();

    expect(there.error).toBeUndefined();
    expect(there).toMatchObject({ direction: 'to-postgres', phase: 'done' });
    expect(await counts(db)).toEqual({ ...before, settings: before.settings + 1 });
    expect(await db.tableExists('oauth_clients')).toBe(false);
  });

  it('on the way back copies and drops only its own tables, never those of others in the same database', async () => {
    const db = await startFredy();
    state.runner.startMigration({
      target: toPostgres(),
      deleteBakFiles: false,
      emptyMisfits: false,
      paths: state.paths,
    });
    expect(await settled()).toMatchObject({ phase: 'done' });
    await db.execute('CREATE TABLE other_app (x INTEGER)');
    await db.execute('INSERT INTO other_app (x) VALUES (1)');

    state.runner.startMigration({ target: toSqlite(), deleteBakFiles: false, emptyMisfits: false, paths: state.paths });
    const back = await settled();

    expect(back).toMatchObject({ direction: 'to-sqlite', phase: 'done' });
    expect(back.error).toBeUndefined();
    expect(await db.tableExists('other_app')).toBe(false);
    expect(back.removed).not.toContain('other_app');
    const { createPostgresDriver } = await import(at('lib/services/storage/drivers/postgresDriver.js'));
    const old = createPostgresDriver(toPostgres(), { poolSize: 1 });
    expect(await old.listTables()).toEqual(['other_app']);
    expect(await old.query('SELECT x FROM other_app')).toEqual([{ x: 1 }]);
    await old.close();
  });

  it('waits for a running job, naming it, and refuses a second start meanwhile', async () => {
    await startFredy();
    state.runState.markRunning('j1', 'Wohnung in Köln');

    state.runner.startMigration({
      target: toPostgres(),
      deleteBakFiles: false,
      emptyMisfits: false,
      paths: state.paths,
    });
    await vi.waitFor(() => expect(state.runner.currentMigration().waitingFor).toEqual(['Wohnung in Köln']));

    expect(() =>
      state.runner.startMigration({
        target: toPostgres(),
        deleteBakFiles: false,
        emptyMisfits: false,
        paths: state.paths,
      }),
    ).toThrow(state.runner.BusyError);
    expect(readConfig().database).toBeUndefined();

    state.runState.markFinished('j1');
    expect((await settled()).phase).toBe('done');
  });

  it('cancelled during the copy, leaves Fredy on SQLite and drops the database it created', async () => {
    const db = await startFredy();
    const before = await counts(db);
    state.onEvent = (run) => {
      if (run.phase === 'copying') state.runner.cancelMigration();
    };

    state.runner.startMigration({
      target: toPostgres(),
      deleteBakFiles: false,
      emptyMisfits: false,
      paths: state.paths,
    });
    const run = await settled();

    expect(run.phase).toBe('cancelled');
    expect(readConfig().database).toBeUndefined();
    expect(db.dialect).toBe('sqlite');
    expect(await counts(db)).toEqual({ ...before, settings: before.settings + 1 });
    expect(await pgDatabaseExists(state.pgName)).toBe(false);
    expect(fs.existsSync(state.paths.marker)).toBe(false);
    expect(state.runner.cancelMigration()).toBe(false);
  });

  it('stops before the switch when the counts differ, and keeps everything', async () => {
    const db = await startFredy({
      copy: async (original) => {
        const actual = await original();
        return {
          ...actual,
          copyDatabase: async (source, target, options) => {
            const result = await actual.copyDatabase(source, target, options);
            await target.execute(`DELETE FROM jobs WHERE id = 'j2'`);
            return result;
          },
        };
      },
    });
    const before = await counts(db);

    state.runner.startMigration({
      target: toPostgres(),
      deleteBakFiles: false,
      emptyMisfits: false,
      paths: state.paths,
    });
    const run = await settled();

    expect(run.phase).toBe('failed');
    expect(run.error).toMatch(/jobs/);
    expect(readConfig().database).toBeUndefined();
    expect(db.dialect).toBe('sqlite');
    expect(await counts(db)).toEqual({ ...before, settings: before.settings + 1 });
    expect(await pgDatabaseExists(state.pgName)).toBe(false);
    expect(fs.existsSync(state.paths.marker)).toBe(false);
    const last = JSON.parse((await db.get(`SELECT value FROM settings WHERE name = 'databaseLastMigration'`)).value);
    expect(last).toMatchObject({ direction: 'to-postgres', error: expect.stringMatching(/jobs/) });
  });

  it('puts config and database back when the switch fails', async () => {
    const db = await startFredy({ failSwitch: true });

    state.runner.startMigration({
      target: toPostgres(),
      deleteBakFiles: false,
      emptyMisfits: false,
      paths: state.paths,
    });
    const run = await settled();

    expect(run).toMatchObject({ phase: 'failed', error: 'settings cache unreadable' });
    expect(readConfig().database).toBeUndefined();
    expect(db.dialect).toBe('sqlite');
    expect(await db.get(`SELECT name FROM jobs WHERE id = 'j1'`)).toEqual({ name: 'Wohnung in Köln' });
    expect(await pgDatabaseExists(state.pgName)).toBe(false);
    expect(fs.existsSync(state.paths.marker)).toBe(false);
  });

  it('keeps the marker when the old data cannot be removed, so the page can offer it again', async () => {
    await startFredy();
    state.onEvent = (run) => {
      if (run.phase === 'removing') fs.chmodSync(state.dataFolder, 0o555);
    };

    state.runner.startMigration({
      target: toPostgres(),
      deleteBakFiles: false,
      emptyMisfits: false,
      paths: state.paths,
    });
    const run = await settled();
    fs.chmodSync(state.dataFolder, 0o755);

    expect(run).toMatchObject({ phase: 'done', error: expect.any(String) });
    expect(readConfig().database).toMatchObject({ name: state.pgName });
    expect(fs.existsSync(fileOf('listings.db'))).toBe(true);
    expect(JSON.parse(fs.readFileSync(state.paths.marker, 'utf8'))).toMatchObject({
      direction: 'to-postgres',
      source: { client: 'sqlite', path: state.config.sqlitepath },
    });

    const removed = await state.runner.removeOldSource({ deleteBakFiles: false, paths: state.paths });

    expect(removed).toEqual(expect.arrayContaining([fileOf('listings.db')]));
    expect(fs.existsSync(fileOf('listings.db'))).toBe(false);
    expect(fs.existsSync(state.paths.marker)).toBe(false);
  });

  it('removes what a killed run left on its target, the database included when the run created it', async () => {
    await startFredy();
    const { writeMarker } = await import(at('lib/services/storage/migration/marker.js'));
    await asAdmin(`CREATE DATABASE "${state.pgName}"`);
    writeMarker(
      {
        direction: 'to-postgres',
        source: toSqlite(),
        target: toPostgres(),
        createdDatabase: true,
        startedAt: '2026-12-15T20:00:00.000Z',
      },
      state.paths.marker,
    );

    await state.runner.removeLeftovers({ target: toPostgres(), paths: state.paths });

    expect(await pgDatabaseExists(state.pgName)).toBe(false);
    expect(fs.existsSync(state.paths.marker)).toBe(false);
    expect(fs.existsSync(fileOf('listings.db'))).toBe(true);
  });
});

describe('one thing at a time', () => {
  it('refuses a backup while a migration holds the database', async () => {
    await startFredy();
    const { acquireDatabaseLock, BusyError } = await import(at('lib/services/storage/databaseLock.js'));
    const { createBackupZip } = await import(at('lib/services/storage/backupRestoreService.js'));
    const release = acquireDatabaseLock('migration');

    await expect(createBackupZip()).rejects.toThrow(BusyError);

    release();
  });
});
