/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import crypto from 'crypto';
import Database from 'better-sqlite3';
import pg from 'pg';
import db, { createFacade } from '../../lib/services/storage/db.js';
import { parsePostgresUrl, readDatabaseConfig, toPgClientConfig } from '../../lib/services/storage/dbConfig.js';
import { createPostgresDriver } from '../../lib/services/storage/drivers/postgresDriver.js';
import { createSqliteDriver } from '../../lib/services/storage/drivers/sqliteDriver.js';
import { runMigrations } from '../../lib/services/storage/migrations/migrate.js';

/**
 * The databases tests run on: SQLite always, PostgreSQL too when `TEST_PG_URL` names a server
 * (an admin login, e.g. postgres://postgres:postgres@localhost:55432/postgres).
 */
export const DIALECTS = ['sqlite', ...(process.env.TEST_PG_URL ? ['postgres'] : [])];

/**
 * Run `fn` once per database tests run on, for tests whose SQL must behave the same on both.
 *
 * @param {(dialect: 'sqlite' | 'postgres') => void} fn
 */
export function forEachDialect(fn) {
  for (const dialect of DIALECTS) fn(dialect);
}

/**
 * The server `TEST_PG_URL` names, as a database target.
 *
 * @returns {import('../../lib/services/storage/dbConfig.js').PostgresTarget}
 */
export function testTarget() {
  if (!process.env.TEST_PG_URL) throw new Error('TEST_PG_URL is not set');
  return readDatabaseConfig({ database: { client: 'postgres', ...parsePostgresUrl(process.env.TEST_PG_URL) } });
}

/**
 * Run a statement on the server `TEST_PG_URL` names, as its login, in its own database.
 *
 * @param {string} sql
 * @returns {Promise<any[]>} The rows.
 */
export async function asAdmin(sql) {
  const client = new pg.Client(toPgClientConfig(testTarget()));
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}

/**
 * The PostgreSQL databases this test file made, kept on globalThis so that a copy of this module a
 * test imports after `vi.resetModules()` still finds and drops the ones an earlier copy made.
 * `current` is dropped before the next one is made, all of them after the file
 * (test/helpers/dropTestDatabases.js).
 *
 * @type {{ current: {name: string, facade: typeof db} | null, template: string | null }}
 */
const pgState = (globalThis.__fredyTestPg ??= { current: null, template: null });

async function dropPgDatabase() {
  const open = pgState.current;
  if (open == null) return;
  pgState.current = null;
  await open.facade.close();
  await asAdmin(`DROP DATABASE IF EXISTS "${open.name}" WITH (FORCE)`);
}

/** Drop every PostgreSQL database this test file made. Called after each file, see dropTestDatabases.js. */
export async function dropTestDatabases() {
  await dropPgDatabase();
  if (pgState.template == null) return;
  const name = pgState.template;
  pgState.template = null;
  await asAdmin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
}

const pgName = (kind) => `fredy_test_${kind}${crypto.randomBytes(4).toString('hex')}`;

/**
 * A migrated database to copy every migrated test database of this file from: running the
 * baseline for each test would cost far more than copying the result.
 *
 * @returns {Promise<string>}
 */
async function pgTemplate() {
  if (pgState.template != null) return pgState.template;
  const name = pgName('tpl_');
  await asAdmin(`CREATE DATABASE "${name}"`);
  pgState.template = name;
  const facade = createFacade();
  await facade.useDriver(createPostgresDriver({ ...testTarget(), name }, { poolSize: 1 }));
  try {
    await runMigrations({ facade });
  } finally {
    await facade.close();
  }
  return name;
}

/**
 * The SQLite counterpart of {@link pgState}: the serialized image of a migrated in-memory database,
 * made once per test file. On globalThis for the same reason, a module copy after
 * `vi.resetModules()` reuses it.
 *
 * @type {{ template: Buffer | null }}
 */
const sqliteState = (globalThis.__fredyTestSqlite ??= { template: null });

/**
 * An in-memory SQLite connection, empty or loaded from a serialized image. foreign_keys is a setting
 * of the connection, not part of the image, so it is switched on here as Fredy's driver does for
 * its own files. The driver's other pragmas only tune file access.
 *
 * @param {Buffer} [image]
 * @returns {import('better-sqlite3').Database}
 */
function openInMemory(image) {
  const handle = new Database(image ?? ':memory:');
  handle.pragma('foreign_keys = ON');
  return handle;
}

/**
 * The image every migrated SQLite test database of this file is copied from. Running all migrations
 * for each test made them the bulk of a test's setup (they read and hash every migration file, and
 * log two lines each); copying the image is a memcpy.
 *
 * @returns {Promise<Buffer>}
 */
async function sqliteTemplate() {
  if (sqliteState.template != null) return sqliteState.template;
  const handle = openInMemory();
  const facade = createFacade();
  await facade.useDriver(createSqliteDriver({ handle }));
  try {
    await runMigrations({ facade });
    sqliteState.template = handle.serialize();
  } finally {
    await facade.close();
  }
  return sqliteState.template;
}

/**
 * Point the app's database facade at a fresh, empty database, with every migration applied unless
 * `migrate` is false. On SQLite an in-memory one; on PostgreSQL `fredy_test_<hex>`, made through
 * `TEST_PG_URL` and dropped again when the next one is made and after the file. On both a migrated
 * one is copied from the file's template. The storage modules
 * import the shared facade, and vitest gives every test file its own module graph, so this never
 * leaks into another file.
 *
 * @param {{ migrate?: boolean, dialect?: 'sqlite' | 'postgres' }} [options]
 * @returns {Promise<typeof db>}
 */
export async function createTestDb({ migrate = true, dialect = process.env.TEST_PG_URL ? 'postgres' : 'sqlite' } = {}) {
  await dropPgDatabase();
  await db.close();
  if (dialect === 'postgres') {
    const name = pgName('');
    const template = migrate ? await pgTemplate() : null;
    await asAdmin(template ? `CREATE DATABASE "${name}" TEMPLATE "${template}"` : `CREATE DATABASE "${name}"`);
    pgState.current = { name, facade: db };
    await db.useDriver(createPostgresDriver({ ...testTarget(), name }, { poolSize: 4 }));
    return db;
  }
  await db.useDriver(
    createSqliteDriver(migrate ? { handle: openInMemory(await sqliteTemplate()) } : { file: ':memory:' }),
  );
  return db;
}

/**
 * Users with the given ids (each its own username), for rows that reference one.
 *
 * @param {...string} ids
 */
export async function addUsers(...ids) {
  for (const id of ids) {
    await db.execute(`INSERT INTO users (id, username, password) VALUES (?, ?, 'x')`, [id, id]);
  }
}

/** The user {@link addJobs} gives its jobs to, and tests that need an owner but no particular one. */
export const JOB_OWNER = 'job-owner';

/**
 * Jobs with the given ids, owned by {@link JOB_OWNER}, for listings that need a job to belong to.
 *
 * @param {...string} ids
 */
export async function addJobs(...ids) {
  if ((await db.get('SELECT 1 AS found FROM users WHERE id = ?', [JOB_OWNER])) == null) await addUsers(JOB_OWNER);
  for (const id of ids) await db.execute('INSERT INTO jobs (id, user_id) VALUES (?, ?)', [id, JOB_OWNER]);
}

/**
 * Point the app's database facade at a better-sqlite3 handle the test built itself, for tests that
 * create only the tables they need.
 *
 * @param {import('better-sqlite3').Database} handle
 * @returns {Promise<typeof db>}
 */
export async function facadeOver(handle) {
  await db.useDriver(createSqliteDriver({ handle }));
  return db;
}

/**
 * A `vi.doMock` factory for `db.js`: the real module, with its shared facade on the handle
 * `current()` returns when the mock is first imported. For tests that reset their modules, where a
 * facade pointed beforehand would not be the one the freshly imported code sees.
 *
 *   vi.doMock(root + '/lib/services/storage/db.js', facadeModuleFor(() => db));
 *
 * @param {() => import('better-sqlite3').Database} current
 * @returns {(importOriginal: () => Promise<any>) => Promise<any>}
 */
export function facadeModuleFor(current) {
  return async (importOriginal) => {
    const original = await importOriginal();
    const facade = original.createFacade();
    await facade.useDriver(createSqliteDriver({ handle: current() }));
    return { ...original, default: facade };
  };
}
