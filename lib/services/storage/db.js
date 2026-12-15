/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import fs from 'fs';
import path from 'path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readConfigFromStorage } from '../../utils.js';
import { createSqliteDriver } from './drivers/sqliteDriver.js';
import { createPostgresDriver } from './drivers/postgresDriver.js';
import { readDatabaseConfig } from './dbConfig.js';

/**
 * Statements that only read. Fredy's own SQL outside the migrations begins with SELECT, INSERT,
 * UPDATE or DELETE, so everything else counts as a write and is held while writes are held -
 * INSERT ... RETURNING through `query` included.
 */
const READ = /^\s*(SELECT|WITH)\b/i;

/**
 * The directory `sqlitepath` names, resolved against the working directory. A leading slash means
 * "relative to Fredy's folder", which is how the shipped config (`/db`) has always been read.
 *
 * @param {string|undefined|null} sqlitepath
 * @returns {{ dir: string, dbPath: string }}
 */
export function resolveDbPath(sqlitepath) {
  const rawDir = sqlitepath && sqlitepath.length > 0 ? sqlitepath : '/db';
  const relDir = rawDir.startsWith('/') ? rawDir.slice(1) : rawDir;
  const absDir = path.isAbsolute(relDir) ? relDir : path.join(process.cwd(), relDir);
  return { dir: absDir, dbPath: path.join(absDir, 'listings.db') };
}

/**
 * The SQLite directory and file from the current config. Creates the directory.
 *
 * @returns {Promise<{dir: string, dbPath: string}>}
 */
export async function computeDbPath() {
  const cfg = await readConfigFromStorage();
  const resolved = resolveDbPath(cfg?.sqlitepath);
  if (!fs.existsSync(resolved.dir)) fs.mkdirSync(resolved.dir, { recursive: true });
  return resolved;
}

/**
 * A database facade: one driver at a time behind one API, so storage modules never know whether
 * Fredy runs on SQLite or PostgreSQL. Every call is async.
 *
 * A transaction is carried through the async calls made inside it: a storage function called from
 * within `withTransaction` joins the transaction instead of queueing behind it (which on SQLite
 * would wait forever) or taking another pooled connection (which on PostgreSQL would not see the
 * transaction's own writes). A nested `withTransaction` becomes a savepoint.
 *
 * Tests get their own facade from {@link createFacade}; the app uses the default export.
 */
export function createFacade() {
  /** @type {any} */
  let driver = null;
  /** @type {import('./dbConfig.js').SqliteTarget | import('./dbConfig.js').PostgresTarget | null} */
  let target = null;
  const als = new AsyncLocalStorage();

  function current() {
    if (driver == null) {
      // Never fall back to a default file. A caller that runs before `init()` (or a test that
      // forgot to point the facade at its own database) would otherwise open the real
      // listings.db and write into it.
      if (target == null) throw new Error('The database is not initialised yet. Call db.init() first.');
      driver =
        target.client === 'postgres'
          ? createPostgresDriver(target)
          : createSqliteDriver({ file: resolveDbPath(target.path).dbPath });
    }
    return driver;
  }

  function activeTx() {
    const tx = als.getStore();
    return tx != null && tx.open && tx.driver === driver ? tx : null;
  }

  /** Set while writes are held: resolves when they may go on. */
  let held = null;
  let releaseHeld = () => {};
  /** Write calls and top-level transactions under way, for `holdWrites` to wait on. */
  let writing = 0;
  let idleWaiters = [];

  /**
   * Run `op` on the driver, held back while writes are held when it writes. A call inside an open
   * transaction joins it and is never held: `holdWrites` waits for that transaction to end. The
   * check of `held` and the count are taken in the same microtask, and `current()` is read only
   * after the wait, so a held write lands on the database the facade runs on once released.
   */
  async function write(op) {
    while (held != null) await held;
    writing++;
    try {
      return await op(current());
    } finally {
      if (--writing === 0) for (const resolve of idleWaiters.splice(0)) resolve();
    }
  }

  function run(sql, op) {
    const tx = activeTx();
    if (tx != null) return op(tx);
    return READ.test(sql) ? op(current()) : write(op);
  }

  const facade = {
    get dialect() {
      return current().dialect;
    },

    /** The driver in use, or null before the first call. */
    get driver() {
      return driver;
    },

    /**
     * Take the database to use from the config: SQLite in `sqlitepath`, or PostgreSQL as its
     * `database` block says. Nothing connects yet; the first call does.
     *
     * @param {Record<string, any>} [config] - conf/config.json as a whole; read from disk when omitted.
     * @throws {Error} When the `database` block is wrong.
     */
    async init(config) {
      target = readDatabaseConfig(config ?? (await readConfigFromStorage()));
    },

    /**
     * Run on another driver from now on. Closes nothing: the caller owns the old driver.
     * @param {any} next
     */
    async useDriver(next) {
      driver = next;
    },

    query(sql, params) {
      return run(sql, (on) => on.query(sql, params));
    },

    get(sql, params) {
      return run(sql, (on) => on.get(sql, params));
    },

    execute(sql, params) {
      return run(sql, (on) => on.execute(sql, params));
    },

    iterate(sql, params, batchSize) {
      return current().iterate(sql, params, batchSize);
    },

    /**
     * @template T
     * @param {(tx: any) => Promise<T>} fn
     * @returns {Promise<T>}
     */
    withTransaction(fn) {
      const tx = activeTx();
      if (tx != null) return tx.savepoint((inner) => als.run(inner, () => fn(inner)));
      return write((on) => on.withTransaction((t) => als.run(t, () => fn(t))));
    },

    /**
     * Hold every write from now on, until `releaseWrites`, and wait for the ones under way: write
     * calls and transactions. Reads go on. The database migration copies while writes are held, so
     * nothing changes on the source behind the copy: a cron that started before keeps running, and
     * its writes wait and then land on the database Fredy runs on after the switch.
     *
     * @returns {Promise<void>}
     */
    async holdWrites() {
      if (held == null) held = new Promise((resolve) => (releaseHeld = resolve));
      while (writing > 0) await new Promise((resolve) => idleWaiters.push(resolve));
    },

    /** Let the held writes go on. */
    releaseWrites() {
      held = null;
      releaseHeld();
    },

    tableExists(name) {
      return current().tableExists(name);
    },

    listTables() {
      return current().listTables();
    },

    optimize() {
      return current().optimize();
    },

    /** Close the driver. The next call opens the configured database again. */
    async close() {
      const closing = driver;
      driver = null;
      await closing?.close();
    },

    /** The better-sqlite3 connection. SQLite only. */
    raw() {
      const d = current();
      if (d.dialect !== 'sqlite') throw new Error('raw() is SQLite only');
      return d.raw();
    },
  };
  return facade;
}

const db = createFacade();
export default db;
