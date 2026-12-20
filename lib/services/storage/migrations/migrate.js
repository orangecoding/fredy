/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * Migration Runner
 * I know there are external libs out there, but
 * a) most of them are pretty bloated
 * b) I wanted to have something that fit's this limited use-case
 * c) I was searching for justifications anyway to build a migration system on my own. Don't judge me ;)
 *
 * Executes all migration files in lib/services/storage/migrations/sql in natural order.
 * Each migration runs in its own transaction. If a migration fails, only that
 * migration is rolled back and the process stops with a non-zero exit code.
 * Already applied migrations are skipped using the schema_migrations table.
 *
 * Usage:
 *   CLI: pnpm run migratedb
 *   Programmatic:
 *     import { runMigrations } from './lib/services/storage/migrations/migrate.js';
 *     await runMigrations();
 *
 * Migration file format. Up to 63 (SQLite only, they receive the better-sqlite3 connection):
 *   export function up(db) {
 *     db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL)");
 *   }
 * From 64 on (both databases, they receive the transaction of the database facade):
 *   export async function up(tx) {
 *     await tx.execute('ALTER TABLE users ADD COLUMN nickname TEXT');
 *   }
 *
 */
import fs from 'fs';
import path from 'path';
import { pathToFileURL, fileURLToPath } from 'url';
import crypto from 'crypto';
import db from '../db.js';
import logger from '../../logger.js';
import { up as postgresBaseline } from './pg/baseline.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
/**
 * Absolute path to the migrations directory (lib/services/storage/migrations/sql).
 * @type {string}
 */
export const MIGRATIONS_DIR = path.join(ROOT, 'lib', 'services', 'storage', 'migrations', 'sql');

/**
 * Migrations up to this number were written for better-sqlite3 and run on SQLite only. Every later
 * one runs on both databases through the facade.
 * @type {number}
 */
export const LAST_SQLITE_ONLY_MIGRATION = 63;

/**
 * Ensures that the given directory exists, creating it recursively if needed.
 * @param {string} p - Path to the directory.
 */
function ensureDir(p) {
  if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
}

/**
 * Lists all migration files in the migrations directory.
 * Migration files must follow the format: <number>.<label>.js
 * @param {string} [dir]
 * @returns {Array<{id:number, name:string, label:string, path:string}>}
 */
export function listMigrationFiles(dir = MIGRATIONS_DIR) {
  ensureDir(dir);
  return fs
    .readdirSync(dir)
    .filter((f) => /^\d+\..+\.js$/.test(f))
    .map((file) => {
      const [idStr, ...rest] = file.split('.');
      const id = Number.parseInt(idStr, 10);
      const label = rest.slice(0, -1).join('.');
      const fullPath = path.join(dir, file);
      return { id, name: file, label, path: fullPath };
    })
    .sort((a, b) => (a.id === b.id ? a.name.localeCompare(b.name) : a.id - b.id));
}

/**
 * Calculates the SHA-256 checksum of a file.
 * @param {string} filePath - Path to the file.
 * @returns {string} Hex-encoded checksum.
 */
function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Dynamically imports a migration module and returns its `up` function.
 * @param {string} filePath - Path to the migration file.
 * @returns {Promise<Function>} Migration function.
 * @throws {Error} If the migration file does not export a valid function.
 */
async function loadMigrationModule(filePath) {
  const mod = await import(pathToFileURL(filePath).href);
  const fn = mod.up || mod.default;
  if (typeof fn !== 'function') {
    throw new Error(`Migration ${filePath} must export function up(db) or default function(db)`);
  }
  return fn;
}

/**
 * Loads all previously executed migrations from the database.
 * @param {typeof db} facade
 * @returns {Promise<Map<string,string>>} Map of migration name to checksum.
 */
async function loadExecutedMigrations(facade) {
  const executed = new Map();
  if (!(await facade.tableExists('schema_migrations'))) return executed;
  const rows = await facade.query('SELECT name, checksum FROM schema_migrations ORDER BY applied_at ASC');
  for (const r of rows) executed.set(r.name, r.checksum);
  return executed;
}

/** Now, in the format SQLite's `datetime('now')` wrote for every migration before 64. */
function appliedAt() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

const RECORD_SQL =
  'INSERT INTO schema_migrations (name, checksum, applied_at, duration_ms) VALUES (@name, @checksum, @applied_at, @duration_ms)';

/**
 * Run one migration and record it, all in one transaction. Up to 63 on the better-sqlite3
 * connection, as they were written; from 64 on through the facade.
 *
 * @param {typeof db} facade
 * @param {{id: number, name: string}} m
 * @param {Function} fn
 * @param {string} checksum
 * @returns {Promise<number>} How long it took, in ms.
 */
async function applyMigration(facade, m, fn, checksum) {
  const t0 = Date.now();
  if (m.id <= LAST_SQLITE_ONLY_MIGRATION) {
    const raw = facade.raw();
    raw.transaction(() => {
      fn(raw);
      const duration_ms = Date.now() - t0;
      raw.prepare(RECORD_SQL).run({ name: m.name, checksum, applied_at: appliedAt(), duration_ms });
    })();
  } else {
    await facade.withTransaction(async (tx) => {
      await fn(tx);
      const duration_ms = Date.now() - t0;
      await tx.execute(RECORD_SQL, { name: m.name, checksum, applied_at: appliedAt(), duration_ms });
    });
  }
  return Date.now() - t0;
}

/**
 * Bring an empty PostgreSQL database to the state migrations 0 to 63 leave a SQLite database in,
 * in one transaction: the baseline creates it, and those migrations are recorded as applied with
 * the checksums of their files. They were written for better-sqlite3 and never run on PostgreSQL.
 *
 * @param {typeof db} facade
 * @param {{name: string, id: number, path: string}[]} files
 */
async function createPostgresBaseline(facade, files) {
  logger.info("Creating Fredy's tables in the PostgreSQL database.");
  await facade.withTransaction(async (tx) => {
    await postgresBaseline(tx);
    for (const m of files.filter((file) => file.id <= LAST_SQLITE_ONLY_MIGRATION)) {
      await tx.execute(RECORD_SQL, {
        name: m.name,
        checksum: sha256File(m.path),
        applied_at: appliedAt(),
        duration_ms: 0,
      });
    }
  });
}

/**
 * Executes all pending migrations.
 * Ensures that each migration runs inside its own transaction.
 * Already applied migrations are skipped; a changed file of an applied one only gets its checksum
 * updated. On success, runs the database's own optimisation.
 *
 * @param {{ facade?: typeof db, dir?: string, files?: {name: string, id: number, path: string}[] }} [options]
 *   The database (the app's by default), the folder of migration files (the shipped one by
 *   default), and which of them to run (all of them by default).
 */
export async function runMigrations({ facade = db, dir = MIGRATIONS_DIR, files = listMigrationFiles(dir) } = {}) {
  ensureDir(path.join(ROOT, 'db'));

  if (files.length === 0) {
    logger.info('No migration files found under', dir);
    return;
  }

  if (facade.dialect === 'postgres' && !(await facade.tableExists('schema_migrations'))) {
    await createPostgresBaseline(facade, files);
  }

  const executed = await loadExecutedMigrations(facade);

  let appliedMigrations = 0;
  for (const m of files) {
    const checksum = sha256File(m.path);

    if (executed.has(m.name)) {
      const prev = executed.get(m.name);
      if (prev !== checksum) {
        logger.info(`Mismatch found in migration ${m.name}. Fixing.`);
        await facade.execute('UPDATE schema_migrations SET checksum = @checksum WHERE name = @name', {
          checksum,
          name: m.name,
        });
        executed.set(m.name, checksum);
      }
      continue;
    }

    appliedMigrations++;
    logger.info(`Applying migration: ${m.name}`);
    const fn = await loadMigrationModule(m.path);

    try {
      const duration = await applyMigration(facade, m, fn, checksum);
      logger.info(`Migration applied: ${m.name} (${duration} ms)`);
    } catch (e) {
      logger.error(`Migration failed and was rolled back: ${m.name}`, e);
      // Rethrow rather than setting process.exitCode and returning: an exit code only takes
      // effect once the event loop drains, which never happens here because the caller goes on
      // to start the HTTP server and the schedulers. Fredy would serve traffic against a schema
      // missing this migration and everything after it, surfacing later as opaque
      // "no such column" errors far from the cause.
      throw new Error(`Migration failed and was rolled back: ${m.name}`, { cause: e });
    }
  }

  await facade.optimize();
  if (appliedMigrations > 0) {
    logger.info('All migrations completed successfully.');
  }
}

/**
 * Detects whether the current file is being executed directly via Node.js.
 * This allows `node lib/services/storage/migrations/migrate.js` to run migrations directly.
 * @returns {boolean} True if the file was run directly.
 */
/** What a process other than Fredy's own start says about a PostgreSQL database Fredy never set up. */
export const NOT_SET_UP_MESSAGE = 'Start Fredy itself once first, it sets up the database.';

/**
 * Pending migrations, for processes other than Fredy's own start: the stdio MCP server and
 * `pnpm migratedb`. On PostgreSQL they run only on a database that already holds
 * `schema_migrations`. Setting one up (the baseline) is left to Fredy's start, which first makes
 * sure the old SQLite data is not still sitting next to it; a baseline laid from here would let
 * Fredy start empty beside that data.
 *
 * @throws {Error} With {@link NOT_SET_UP_MESSAGE} on a PostgreSQL database Fredy has not set up.
 */
export async function runMigrationsIfSetUp() {
  if (db.dialect === 'postgres' && !(await db.tableExists('schema_migrations'))) {
    throw new Error(NOT_SET_UP_MESSAGE);
  }
  await runMigrations();
}

const isDirectRun = (() => {
  try {
    const thisFile = import.meta.url;
    const invoked = pathToFileURL(process.argv[1] || '').href;
    return thisFile === invoked;
  } catch {
    return false;
  }
})();

if (isDirectRun) {
  // `pnpm migratedb` must exit non-zero on a failed migration so a deploy pipeline notices.
  try {
    await db.init();
    await runMigrationsIfSetUp();
  } catch (e) {
    logger.error(e.message, e.cause ?? e);
    process.exit(1);
  }
}
