/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import logger from '../../logger.js';
import { registerSqlFunctions } from '../sqlFunctions.js';

/**
 * Prepared statements kept per connection. better-sqlite3 caches nothing itself, so every call
 * parsed and planned its statement again - the session lookup and the listings table several times
 * per request. Bounded, because some callers build SQL with a varying number of placeholders.
 */
const STATEMENT_CACHE_SIZE = 200;

/**
 * Open a database file with the pragmas Fredy runs on.
 *
 * - journal_mode = WAL: readers do not block the writer, and the stdio MCP server can read while
 *   Fredy writes.
 * - synchronous = NORMAL: safe with WAL, much faster than FULL.
 * - cache_size = -64000: about 64 MB page cache.
 * - foreign_keys = ON: referential integrity.
 *
 * @param {string} file
 * @returns {import('better-sqlite3').Database}
 */
function openFile(file) {
  if (file !== ':memory:') {
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }
  const handle = new Database(file);
  try {
    if (file !== ':memory:') handle.pragma('journal_mode = WAL');
    handle.pragma('synchronous = NORMAL');
    handle.pragma('cache_size = -64000');
    handle.pragma('foreign_keys = ON');
    handle.pragma('optimize');
  } catch (e) {
    logger.warn('Failed to apply one or more PRAGMAs:', e.message);
  }
  return handle;
}

/**
 * Bind parameters the way the call gave them: an array binds `?` in order, an object binds `@name`.
 *
 * @param {import('better-sqlite3').Statement} statement
 * @param {'all'|'get'|'run'} method
 * @param {object|any[]|undefined} params
 */
function call(statement, method, params) {
  if (Array.isArray(params)) return statement[method](...params);
  return statement[method](params ?? {});
}

/**
 * better-sqlite3 behind the async driver API every storage module uses, so the same code runs on
 * PostgreSQL. The work itself stays synchronous: an `await` on a result costs a microtask, not a
 * thread hop.
 *
 * One connection serves the whole process. A transaction that awaits between its statements must
 * not see another caller's statement land inside it, so while one is open every call from outside
 * waits for it. Calls made inside it go through the transaction object (or join it through the
 * facade), never through this wait, or they would wait for themselves.
 *
 * @param {{ file?: string, handle?: import('better-sqlite3').Database }} options
 *   `file` opens that file (`:memory:` for a throwaway database), `handle` wraps a connection the
 *   caller opened.
 */
export function createSqliteDriver({ file, handle } = {}) {
  if (handle == null && file == null) throw new Error('createSqliteDriver needs a file or a handle');
  const conn = handle ?? openFile(file);
  try {
    registerSqlFunctions(conn);
  } catch (e) {
    logger.debug('Registering SQL functions failed:', e.message);
  }

  /** @type {Map<string, import('better-sqlite3').Statement>} */
  const statements = new Map();
  let active = false;
  /** @type {Promise<void>} */
  let idle = Promise.resolve();
  /** @type {() => void} */
  let release = () => {};
  let savepoints = 0;
  let closed = false;

  const onExit = () => {
    try {
      if (!closed) conn.pragma('optimize');
    } catch (e) {
      logger.debug('PRAGMA optimize on exit failed:', e.message);
    }
  };
  if (file != null && file !== ':memory:') process.once('beforeExit', onExit);

  function prepare(sql) {
    let statement = statements.get(sql);
    if (statement != null) {
      statements.delete(sql);
    } else {
      statement = conn.prepare(sql);
      if (statements.size >= STATEMENT_CACHE_SIZE) statements.delete(statements.keys().next().value);
    }
    statements.set(sql, statement);
    return statement;
  }

  const ops = {
    query: (sql, params) => call(prepare(sql), 'all', params),
    get: (sql, params) => {
      const statement = prepare(sql);
      return statement.reader ? call(statement, 'get', params) : undefined;
    },
    execute: (sql, params) => {
      const statement = prepare(sql);
      if (statement.reader) {
        const rows = call(statement, 'all', params);
        return { changes: rows.length, rows };
      }
      const info = call(statement, 'run', params);
      return { changes: info.changes, rows: [] };
    },
  };

  /** @param {Tx} tx */
  async function runSavepoint(tx, fn) {
    const name = `fredy_sp_${++savepoints}`;
    conn.exec(`SAVEPOINT ${name}`);
    try {
      const result = await fn(tx);
      conn.exec(`RELEASE ${name}`);
      return result;
    } catch (e) {
      conn.exec(`ROLLBACK TO ${name}`);
      conn.exec(`RELEASE ${name}`);
      throw e;
    }
  }

  /**
   * @typedef {object} Tx
   * @property {'sqlite'} dialect
   * @property {boolean} open
   * @property {object} driver
   * @property {(sql: string, params?: object|any[]) => Promise<object[]>} query
   * @property {(sql: string, params?: object|any[]) => Promise<object|undefined>} get
   * @property {(sql: string, params?: object|any[]) => Promise<{changes: number, rows: object[]}>} execute
   * @property {<T>(fn: (tx: Tx) => Promise<T>) => Promise<T>} savepoint
   */

  const driver = {
    dialect: /** @type {'sqlite'} */ ('sqlite'),

    async query(sql, params) {
      while (active) await idle;
      return ops.query(sql, params);
    },

    async get(sql, params) {
      while (active) await idle;
      return ops.get(sql, params);
    },

    async execute(sql, params) {
      while (active) await idle;
      return ops.execute(sql, params);
    },

    /**
     * Rows in batches, for tables too big to hold at once. Pages with LIMIT/OFFSET rather than an
     * open cursor, because better-sqlite3 refuses every other statement on the connection while a
     * cursor is open, and the caller awaits between batches. Stable only while nobody writes, which
     * is what the copier's maintenance mode makes sure of.
     */
    async *iterate(sql, params, batchSize = 1000) {
      const paged = `SELECT * FROM (${sql}) LIMIT ${Number(batchSize)} OFFSET ?`;
      const named = params != null && !Array.isArray(params) && Object.keys(params).length > 0;
      if (named) throw new Error('iterate takes positional parameters only');
      const values = Array.isArray(params) ? params : [];
      for (let offset = 0; ; offset += batchSize) {
        while (active) await idle;
        const rows = conn.prepare(paged).all(...values, offset);
        if (rows.length > 0) yield rows;
        if (rows.length < batchSize) return;
      }
    },

    async withTransaction(fn) {
      // Checked and taken in the same microtask: every caller re-reads `active` right after its own
      // `await idle`, with no await between that check and the work. A helper that returned
      // after the loop cost one more tick, in which every waiter saw the connection free and two
      // transactions or a plain write and a transaction both went ahead.
      while (active) await idle;
      active = true;
      idle = new Promise((resolve) => (release = resolve));
      const tx = {
        dialect: driver.dialect,
        driver,
        open: true,
        query: async (sql, params) => ops.query(sql, params),
        get: async (sql, params) => ops.get(sql, params),
        execute: async (sql, params) => ops.execute(sql, params),
        savepoint: (inner) => runSavepoint(tx, inner),
      };
      try {
        conn.exec('BEGIN');
        try {
          const result = await fn(tx);
          conn.exec('COMMIT');
          return result;
        } catch (e) {
          if (conn.inTransaction) conn.exec('ROLLBACK');
          throw e;
        }
      } finally {
        tx.open = false;
        active = false;
        release();
      }
    },

    async tableExists(name) {
      while (active) await idle;
      return ops.get("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?", [name]) != null;
    },

    async listTables() {
      while (active) await idle;
      return ops
        .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .map((r) => r.name);
    },

    /**
     * Run SQLite's PRAGMA optimize: it refreshes the query planner's statistics where they went
     * stale. Cheap; called after migrations and on exit.
     */
    async optimize() {
      try {
        conn.pragma('optimize');
      } catch (e) {
        logger.warn('PRAGMA optimize failed:', e.message);
      }
    },

    /** Closes synchronously before its first await, so a caller that does not await is safe too. */
    async close() {
      if (closed) return;
      closed = true;
      process.removeListener('beforeExit', onExit);
      try {
        conn.pragma('optimize');
      } catch (e) {
        logger.debug('PRAGMA optimize before close failed:', e.message);
      }
      statements.clear();
      conn.close();
    },

    /** The better-sqlite3 connection, for the SQLite-only migrations 0 to 63, backups and restores. */
    raw() {
      return conn;
    },
  };
  return driver;
}
