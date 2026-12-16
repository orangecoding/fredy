/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import fs from 'node:fs';
import path from 'node:path';
import { resolveDbPath } from '../db.js';
import { describeTarget, isLocalHost, readDatabaseConfig, sameDatabase } from '../dbConfig.js';
import { createPostgresDriver, sanitizePgError } from '../drivers/postgresDriver.js';
import { mayCreateDatabases, sqliteHoldsData } from '../startup.js';
import { findMisfits, leftBehind } from './copyDatabase.js';

/**
 * The assistant's Check step: whether a database migration to `target` can start, as a list of
 * items that are each ok, a warning (no action needed) or an error (the migration cannot start).
 */

/** The oldest PostgreSQL Fredy runs on. */
const MIN_POSTGRES_VERSION = 140000;

/** Misfits sent to the page; the count says how many there are in all. */
const MISFITS_SHOWN = 100;

/** Tables named when a database holds some. */
const TABLES_SHOWN = 3;

/**
 * The target a request names, checked: PostgreSQL fields as conf/config.json takes them, or
 * `{ client: 'sqlite' }` for the folder in `sqlitepath`. Always the other kind of database than the
 * one Fredy runs on.
 *
 * @param {unknown} input - `target` from the request body.
 * @param {object} config - conf/config.json as a whole.
 * @returns {object} the target as readDatabaseConfig gives it
 * @throws {Error} with a message for the admin, when the input is no such target
 */
export function readTargetInput(input, config) {
  const current = readDatabaseConfig(config);
  const target =
    input?.client === 'sqlite'
      ? { client: 'sqlite', path: config?.sqlitepath }
      : readDatabaseConfig({ database: { ...input, client: 'postgres' } });
  if (target.client === current.client) {
    throw new Error(`Fredy already runs on ${current.client === 'postgres' ? 'PostgreSQL' : 'SQLite'}.`);
  }
  return target;
}

/**
 * @param {object} target - From readTargetInput.
 * @param {{ source: object, marker: object | null, emptyMisfits?: boolean }} options
 *   `source` is the facade on the database Fredy runs on, `marker` the migration marker, if any.
 * @returns {Promise<{ items: Array<{ id: string, status: 'ok'|'warning'|'error', params: object }>,
 *   canContinue: boolean, misfits: Array<{ table: string, column: string, rowId: string, value: string }> }>}
 */
export async function checkTarget(target, { source, marker, emptyMisfits = false }) {
  const leftover = marker != null && sameDatabase(marker.target, describeTarget(target)) ? marker : null;
  const { items, misfits } =
    target.client === 'postgres'
      ? await checkPostgres(target, { source, leftover, emptyMisfits })
      : { items: await checkSqlite(target, { source, leftover }), misfits: [] };
  return { items, canContinue: items.every((item) => item.status !== 'error'), misfits };
}

const SERVER_INFO = `SELECT current_setting('server_version') AS version,
         current_setting('server_version_num')::int AS "versionNum",
         COALESCE((SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()), false) AS ssl,
         (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser`;

async function checkPostgres(target, { source, leftover, emptyMisfits }) {
  let found;
  try {
    found = await inspectPostgres(target);
  } catch (error) {
    return { items: [item('reachable', 'error', { message: sanitizePgError(error).message })], misfits: [] };
  }
  const { info, state, tables } = found;
  const misfits = await findMisfits(source, 'postgres');
  const left = await leftBehind(source);
  const items = [
    item('reachable', 'ok'),
    item('tls', info.ssl || isLocalHost(target.host) ? 'ok' : 'warning', { inUse: info.ssl }),
    item('version', info.versionNum >= MIN_POSTGRES_VERSION ? 'ok' : 'error', { version: info.version }),
    databaseItem(state, tables, leftover),
    item('superuser', info.superuser ? 'warning' : 'ok'),
    item('misfits', misfits.length === 0 ? 'ok' : emptyMisfits ? 'warning' : 'error', { count: misfits.length }),
  ];
  // Only when there is something, which is rare: a line saying "nothing left behind" tells no one anything.
  if (left.length > 0) items.push(item('left-behind', 'warning', { names: left }));
  return { items, misfits: misfits.slice(0, MISFITS_SHOWN) };
}

/**
 * Connects with the target's own login: to its database, or to the server's `postgres` database
 * when that one does not exist yet.
 */
async function inspectPostgres(target) {
  const onTarget = createPostgresDriver(target, { poolSize: 1 });
  try {
    const info = await onTarget.get(SERVER_INFO);
    const tables = await onTarget.listTables();
    return { info, state: tables.length > 0 ? 'exists-tables' : 'exists-empty', tables };
  } catch (error) {
    // 3D000: the database does not exist.
    if (error?.code !== '3D000') throw error;
  } finally {
    await onTarget.close();
  }
  const onServer = createPostgresDriver({ ...target, name: 'postgres' }, { poolSize: 1 });
  try {
    const info = await onServer.get(SERVER_INFO);
    const state = (await mayCreateDatabases(onServer)) ? 'missing-can-create' : 'missing-cannot-create';
    return { info, state, tables: [] };
  } finally {
    await onServer.close();
  }
}

function databaseItem(state, tables, leftover) {
  if (leftover != null) return item('database', 'error', { state: 'leftover', startedAt: leftover.startedAt });
  switch (state) {
    case 'exists-tables':
      return item('database', 'error', { state, tables: tables.slice(0, TABLES_SHOWN), count: tables.length });
    case 'missing-cannot-create':
      return item('database', 'error', { state, right: 'CREATEDB' });
    default:
      return item('database', 'ok', { state });
  }
}

async function checkSqlite(target, { source, leftover }) {
  const { dir, dbPath } = resolveDbPath(target.path);
  const existing = nearestExisting(dir);
  const writable = existing != null && canWrite(existing);
  let holdsData;
  try {
    holdsData = sqliteHoldsData(dbPath);
  } catch {
    // A file that does not open as SQLite is not overwritten either.
    holdsData = true;
  }
  const { size } = await source.get('SELECT pg_database_size(current_database()) AS size');
  const need = Number(size);
  const free = existing == null ? 0 : freeBytes(existing);
  return [
    item('folder-writable', writable ? 'ok' : 'error', { path: target.path }),
    holdsData
      ? item(
          'no-file',
          'error',
          leftover ? { state: 'leftover', startedAt: leftover.startedAt } : { path: target.path },
        )
      : item('no-file', 'ok'),
    item('disk-space', free >= need ? 'ok' : 'error', { free, need }),
  ];
}

/** The folder itself or the nearest one above it that exists: where it would be created. */
function nearestExisting(dir) {
  for (let current = dir; ; current = path.dirname(current)) {
    if (fs.existsSync(current)) return current;
    if (path.dirname(current) === current) return null;
  }
}

function canWrite(dir) {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function freeBytes(dir) {
  const stats = fs.statfsSync(dir);
  return stats.bavail * stats.bsize;
}

function item(id, status, params = {}) {
  return { id, status, params };
}
