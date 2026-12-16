/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import db, { createFacade, resolveDbPath } from '../db.js';
import { describeTarget, readDatabaseConfig, sameDatabase } from '../dbConfig.js';
import { createPostgresDriver, sanitizePgError } from '../drivers/postgresDriver.js';
import { createSqliteDriver } from '../drivers/sqliteDriver.js';
import { runMigrations } from '../migrations/migrate.js';
import { createDatabase } from '../startup.js';
import { refreshCachesAfterRestore } from '../backupRestoreService.js';
import { acquireDatabaseLock, BusyError } from '../databaseLock.js';
import { getSettings, upsertSettings } from '../settingsStorage.js';
import { getUsers } from '../userStorage.js';
import { copyDatabase, tablesToCopy } from './copyDatabase.js';
import { enterMaintenance, leaveMaintenance } from './maintenance.js';
import { markerFilePath, readMarker, removeMarker, writeMarker } from './marker.js';
import { sendToUsers } from '../../sse/sse-broker.js';
import { configFilePath, readConfigFromStorage, updateConfigOnDisk } from '../../../utils.js';
import logger from '../../logger.js';

export { BusyError };

/**
 * A database migration, SQLite to PostgreSQL or back, as the spec's "The migration on the server"
 * lays it out: maintenance, create, migrate, copy, compare, switch, leave maintenance, remove the
 * source. One at a time, and never next to a backup or a restore.
 *
 * Until the counts are compared it can be cancelled, and any failure up to the switch leaves Fredy on
 * its source with what the run created on the target removed again. The marker (marker.js) is there
 * from before the target is touched until the source is removed or the target cleaned up, so a run
 * that was killed is found again.
 */

/** The last migration, on the database Fredy runs on afterwards. Not shown with the other settings. */
export const LAST_MIGRATION_SETTING = 'databaseLastMigration';

/** Set by "Keep SQLite" on the first-run card, and by migration 64 on installs that already had data. */
export const CHOICE_SETTING = 'databaseChoiceMade';

/**
 * Whether the first-run card asks where Fredy keeps its data: on SQLite, outside demo mode, until an
 * administrator kept SQLite or a migration ran (whichever way it went, they found the page).
 *
 * @param {Record<string, any>} settings All settings, the internal ones included.
 * @param {{ client: string }} target The database Fredy runs on.
 * @returns {boolean}
 */
export function isChoicePending(settings, target) {
  return (
    target.client === 'sqlite' &&
    settings.demoMode !== true &&
    settings[CHOICE_SETTING] !== true &&
    settings[LAST_MIGRATION_SETTING] == null
  );
}

const CANCELLABLE = new Set(['waiting-for-jobs', 'creating', 'migrating', 'copying']);

const BAK_FILE = /^listings\.db\.bak-\d+$/;

/**
 * `seq` counts the run's states, so a page can tell a later one from the start's answer or a
 * re-read, which may reach it after newer events.
 *
 * @typedef {{ id: string, seq: number, direction: 'to-postgres' | 'to-sqlite',
 *   phase: 'waiting-for-jobs'|'creating'|'migrating'|'copying'|'comparing'|'switching'|'removing'|'done'|'failed'|'cancelled',
 *   waitingFor?: string[], table?: string, copied?: number, total?: number, error?: string, removed?: string[] }} RunState
 */

/** @type {RunState | null} */
let run = null;
/** @type {AbortController | null} */
let controller = null;
/** The admins at the start of the run, who are told of every change. */
let adminIds = [];

/** @returns {RunState | null} the run going on, or the last one */
export function currentMigration() {
  return run;
}

/** conf/config.json and the marker. Injectable so tests do not touch the real ones. */
function defaultPaths() {
  return { config: configFilePath(), marker: markerFilePath() };
}

/**
 * Start a migration to `target` and return at once; it goes on in the background and tells every
 * admin of each change over SSE (event `db-migration`).
 *
 * @param {{ target: object, deleteBakFiles?: boolean, emptyMisfits?: boolean, paths?: { config: string, marker: string } }} options
 *   `target` as readTargetInput gives it, after the Check found nothing in the way.
 * @returns {RunState}
 * @throws {BusyError} while a migration, a backup or a restore runs
 */
export function startMigration({ target, deleteBakFiles = false, emptyMisfits = false, paths = defaultPaths() }) {
  const release = acquireDatabaseLock('migration');
  controller = new AbortController();
  run = {
    id: crypto.randomUUID(),
    seq: 0,
    direction: target.client === 'postgres' ? 'to-postgres' : 'to-sqlite',
    phase: 'waiting-for-jobs',
  };
  execute({ target, deleteBakFiles, emptyMisfits, paths, signal: controller.signal })
    .catch((error) => logger.error('The database migration ended unexpectedly.', error))
    .finally(release);
  return run;
}

/**
 * Stop the run, possible until the row counts are compared.
 *
 * @returns {boolean} whether there was a run to stop
 */
export function cancelMigration() {
  if (run == null || !CANCELLABLE.has(run.phase) || controller.signal.aborted) return false;
  controller.abort();
  return true;
}

function update(changes) {
  run = { ...run, ...changes, seq: run.seq + 1 };
  sendToUsers(adminIds, 'db-migration', run);
}

async function execute({ target, deleteBakFiles, emptyMisfits, paths, signal }) {
  const config = await readConfigFromStorage(paths.config);
  const source = readDatabaseConfig(config);
  const startedAt = new Date().toISOString();
  // Opens the source's driver if nothing has yet, so it can be handed back after a failed switch.
  await db.tableExists('schema_migrations');
  const sourceDriver = db.driver;
  adminIds = (await getUsers()).filter((user) => user.isAdmin).map((user) => user.id);
  update({});

  let marker = null;
  let targetFacade = null;
  let rows = 0;
  try {
    await enterMaintenance({ onWaiting: (names) => update({ waitingFor: names }) });
    signal.throwIfAborted();
    const createdDatabase = !(await targetExists(target));
    marker = { direction: run.direction, source, target, createdDatabase, startedAt };
    writeMarker(marker, paths.marker);
    update({ phase: 'creating', waitingFor: undefined });
    if (createdDatabase) await createTarget(target);
    signal.throwIfAborted();

    update({ phase: 'migrating' });
    targetFacade = createFacade();
    await targetFacade.useDriver(openDriver(target));
    await runMigrations({ facade: targetFacade });
    signal.throwIfAborted();

    update({ phase: 'copying' });
    await copyDatabase(db, targetFacade, {
      signal,
      emptyMisfits,
      onProgress: ({ table, copied, total }) => update({ table, copied, total }),
    });

    update({ phase: 'comparing', table: undefined, copied: undefined, total: undefined });
    rows = await compareCounts(db, targetFacade);

    update({ phase: 'switching' });
    await switchTo(target, { config, sourceDriver, targetDriver: targetFacade.driver, paths });
  } catch (error) {
    const cancelled = signal.aborted;
    const message = cancelled ? undefined : messageOf(error);
    if (!cancelled) logger.error('The database migration failed. Fredy stays on its database.', error);
    await targetFacade?.close().catch(() => {});
    if (marker != null) {
      try {
        await removeTargetData(target, marker.createdDatabase);
        removeMarker(paths.marker);
      } catch (cleanupError) {
        // The marker stays, so the Database page offers to remove the leftovers.
        logger.error('Removing what the migration created on its target failed.', cleanupError);
      }
    }
    leaveMaintenance();
    await recordMigration({ at: startedAt, direction: run.direction, rows: 0, removed: [], cancelled, error: message });
    update({ phase: cancelled ? 'cancelled' : 'failed', error: message });
    return;
  }

  const { droppedLogLines } = leaveMaintenance();
  if (droppedLogLines > 0) logger.info(`The debug log dropped ${droppedLogLines} lines during the database migration.`);
  update({ phase: 'removing' });
  const removed = [];
  let removeError;
  try {
    await removeSource(source, sourceDriver, { deleteBakFiles, removed });
    removeMarker(paths.marker);
  } catch (error) {
    removeError = messageOf(error);
    logger.error('Fredy moved to its new database, but removing the old one failed.', error);
  }
  await recordMigration({ at: startedAt, direction: run.direction, rows, removed, error: removeError });
  update({ phase: 'done', rows, removed, error: removeError });
}

/** Whether the target database is there already: the PostgreSQL database, or the listings.db file. */
async function targetExists(target) {
  if (target.client === 'sqlite') return fs.existsSync(resolveDbPath(target.path).dbPath);
  const driver = createPostgresDriver(target, { poolSize: 1 });
  try {
    await driver.get('SELECT 1 AS one');
    return true;
  } catch (error) {
    // 3D000: the database does not exist.
    if (error?.code === '3D000') return false;
    throw error;
  } finally {
    await driver.close();
  }
}

async function createTarget(target) {
  if (target.client === 'sqlite') {
    fs.mkdirSync(resolveDbPath(target.path).dir, { recursive: true });
    return;
  }
  if (!(await createDatabase(target))) {
    throw new Error(`The user ${target.user} may not create the database ${target.name}.`);
  }
}

function openDriver(target) {
  return target.client === 'postgres'
    ? createPostgresDriver(target)
    : createSqliteDriver({ file: resolveDbPath(target.path).dbPath });
}

/**
 * @returns {Promise<number>} the rows copied in all
 * @throws {Error} naming the first table whose counts differ
 */
async function compareCounts(source, target) {
  let rows = 0;
  for (const table of await tablesToCopy(source, target)) {
    const sql = `SELECT COUNT(*) AS n FROM "${table}"`;
    const here = Number((await source.get(sql)).n);
    const there = Number((await target.get(sql)).n);
    if (here !== there) {
      throw new Error(`${table} holds ${here} rows, its copy ${there}. Nothing was switched.`);
    }
    rows += here;
  }
  return rows;
}

/**
 * Steps 7 and 8: point conf/config.json and the facade at the target. A failure on the way puts both
 * back on the source.
 */
async function switchTo(target, { config, sourceDriver, targetDriver, paths }) {
  const database = target.client === 'postgres' ? target : undefined;
  updateConfigOnDisk({ database }, paths.config);
  try {
    await db.init({ ...config, database });
    await db.useDriver(targetDriver);
    await refreshCachesAfterRestore();
    for (const table of await db.listTables()) await db.get(`SELECT 1 AS one FROM "${table}" LIMIT 1`);
  } catch (error) {
    updateConfigOnDisk({ database: config.database }, paths.config);
    await db.init(config);
    await db.useDriver(sourceDriver);
    await refreshCachesAfterRestore();
    throw error;
  }
}

/**
 * Step 10. SQLite: listings.db with its -wal and -shm, and the .bak- files when asked, never the
 * folder. PostgreSQL: every table, schema_migrations included, never the database.
 *
 * @param {object} source
 * @param {any} driver - On the source; closed here.
 * @param {{ deleteBakFiles: boolean, removed: string[] }} options - `removed` collects what is gone,
 *   also when a later step fails.
 */
async function removeSource(source, driver, { deleteBakFiles, removed }) {
  if (source.client === 'postgres') {
    try {
      await dropFredyObjects(driver, removed);
    } finally {
      await driver.close();
    }
    return;
  }
  await driver?.close();
  const { dir, dbPath } = resolveDbPath(source.path);
  const bakFiles = deleteBakFiles ? fs.readdirSync(dir).filter((name) => BAK_FILE.test(name)) : [];
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`, ...bakFiles.map((name) => path.join(dir, name))]) {
    if (!fs.existsSync(file)) continue;
    fs.unlinkSync(file);
    removed.push(file);
  }
}

/** Drop what a run created on its target: the database when it created it, its tables otherwise. */
async function removeTargetData(target, createdDatabase) {
  if (target.client === 'sqlite') {
    const { dbPath } = resolveDbPath(target.path);
    for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) fs.rmSync(file, { force: true });
    return;
  }
  if (createdDatabase) {
    const server = createPostgresDriver({ ...target, name: 'postgres' }, { poolSize: 1 });
    try {
      await server.execute(`DROP DATABASE IF EXISTS "${target.name.replaceAll('"', '""')}" WITH (FORCE)`);
    } finally {
      await server.close();
    }
    return;
  }
  const driver = createPostgresDriver(target, { poolSize: 1 });
  try {
    await dropFredyObjects(driver);
  } catch (error) {
    if (error?.code !== '3D000') throw error;
  } finally {
    await driver.close();
  }
}

/**
 * Empty a PostgreSQL database of what Fredy keeps there, so a later migration can move in again:
 * its tables, schema_migrations included, and its functions, which its schema creates with the
 * tables but which no table drop takes along. Tables of others in the same database stay. Fredy's
 * are the ones of the SQLite database it runs on whenever it empties a PostgreSQL one: after the
 * move back, and after a failed or cancelled move there.
 *
 * @param {any} driver - On that database.
 * @param {string[]} [removed] - Collects each table as it is dropped.
 */
async function dropFredyObjects(driver, removed = []) {
  const ours = new Set(await db.listTables());
  for (const table of (await driver.listTables()).filter((name) => ours.has(name))) {
    await driver.execute(`DROP TABLE IF EXISTS "${table.replaceAll('"', '""')}" CASCADE`);
    removed.push(table);
  }
  const functions = await driver.query(
    `SELECT p.oid::regprocedure::text AS signature FROM pg_proc p
      WHERE p.pronamespace = current_schema()::regnamespace AND p.proname LIKE 'fredy\\_%'`,
  );
  for (const { signature } of functions) await driver.execute(`DROP FUNCTION IF EXISTS ${signature}`);
}

/** Written on the database Fredy runs on now. A failure here must not hide how the run ended. */
async function recordMigration(entry) {
  try {
    await upsertSettings({ [LAST_MIGRATION_SETTING]: entry });
  } catch (error) {
    logger.warn('Recording the database migration failed.', error);
  }
}

function messageOf(error) {
  return sanitizePgError(error).message;
}

/**
 * The database page's "Remove leftovers": what a killed run left on its target, while Fredy still
 * runs on its source.
 *
 * @param {{ target: object, paths?: { config: string, marker: string } }} options
 *   `target` as readTargetInput gives it; it carries the password the marker does not.
 * @returns {Promise<void>}
 * @throws {Error} with `statusCode` 409 when there is nothing of that kind to remove
 */
export async function removeLeftovers({ target, paths = defaultPaths() }) {
  const release = acquireDatabaseLock('migration');
  try {
    const marker = readMarker(paths.marker);
    const current = readDatabaseConfig(await readConfigFromStorage(paths.config));
    if (marker == null || sameDatabase(marker.target, describeTarget(current))) {
      throw conflict('No interrupted migration left anything behind.');
    }
    if (!sameDatabase(marker.target, describeTarget(target))) {
      throw conflict('The interrupted migration went to another database.');
    }
    await removeTargetData(target, marker.createdDatabase === true);
    removeMarker(paths.marker);
  } finally {
    release();
  }
}

/**
 * The database page's "Try again" after the old database could not be removed.
 *
 * @param {{ source?: object, deleteBakFiles?: boolean, paths?: { config: string, marker: string } }} options
 *   `source` is needed for a PostgreSQL source, whose password is gone from conf/config.json.
 * @returns {Promise<string[]>} what was removed
 * @throws {Error} with `statusCode` 409 when there is nothing of that kind to remove
 */
export async function removeOldSource({ source: given, deleteBakFiles = false, paths = defaultPaths() }) {
  const release = acquireDatabaseLock('migration');
  try {
    const marker = readMarker(paths.marker);
    const current = readDatabaseConfig(await readConfigFromStorage(paths.config));
    if (marker == null || marker.source == null || !sameDatabase(marker.target, describeTarget(current))) {
      throw conflict('No old database is waiting to be removed.');
    }
    const source = marker.source.client === 'sqlite' ? marker.source : given;
    if (!sameDatabase(marker.source, source == null ? null : describeTarget(source))) {
      throw conflict('The old database was another one.');
    }
    const driver = source.client === 'postgres' ? createPostgresDriver(source, { poolSize: 1 }) : null;
    const removed = [];
    await removeSource(source, driver, { deleteBakFiles, removed });
    removeMarker(paths.marker);
    const last = (await getSettings())[LAST_MIGRATION_SETTING];
    await recordMigration({ ...last, removed: [...(last?.removed ?? []), ...removed], error: undefined });
    return removed;
  } finally {
    release();
  }
}

function conflict(message) {
  const error = new Error(message);
  error.statusCode = 409;
  return error;
}
