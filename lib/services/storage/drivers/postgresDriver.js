/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import pg from 'pg';
import logger from '../../logger.js';
import { toPgClientConfig } from '../dbConfig.js';
import { toPgSql } from './placeholders.js';

/**
 * int8 and numeric arrive from pg as strings, because they can exceed what a JavaScript number
 * holds exactly. Fredy's are counts, ids and millisecond timestamps, far below 2^53, and SQLite hands
 * them over as numbers, so they are read as numbers here too. Set on the pool, never on pg's global
 * type table.
 */
const NUMBER_OIDS = new Set([20, 1700]);
const types = {
  getTypeParser(oid, format) {
    if (NUMBER_OIDS.has(oid) && format !== 'binary') return Number;
    return pg.types.getTypeParser(oid, format);
  },
};

/** Fields of a pg error worth keeping. Each passes the password filter too. */
const ERROR_FIELDS = ['code', 'detail', 'hint', 'constraint', 'table', 'column', 'schema', 'severity', 'routine'];

/** Network failures, and the SQLSTATEs of a server shutting down or not taking connections yet. */
const UNREACHABLE_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  '57P01',
  '57P02',
  '57P03',
]);

/**
 * Whether the error says the server is away rather than that the query failed. pg raises some of
 * these without a code, only with its own wording; SQLSTATE class 08 is a broken connection.
 */
function isUnreachable(error) {
  const errors = [error, ...(Array.isArray(error?.errors) ? error.errors : [])];
  return errors.some(
    (e) =>
      UNREACHABLE_CODES.has(e?.code) ||
      /^08/.test(e?.code ?? '') ||
      /Connection terminated|timeout exceeded when trying to connect/i.test(e?.message ?? ''),
  );
}

/**
 * A copy of a pg error with the password taken out, as typed and as it reads in a URL. pg repeats
 * connection settings in some of its messages, and these errors reach the log and the screen. The
 * original is not kept as `cause` for the same reason.
 *
 * @param {any} error
 * @param {{ password?: string }} target
 * @returns {Error & { code?: string, unreachable?: true }}
 */
export function sanitizePgError(error, target) {
  const password = target?.password ?? '';
  const secrets = password === '' ? [] : [...new Set([encodeURIComponent(password), password])];
  secrets.sort((a, b) => b.length - a.length);
  const clean = (text) => (typeof text === 'string' ? secrets.reduce((t, s) => t.split(s).join('***'), text) : text);

  // A host with two addresses (`localhost`: ::1 and 127.0.0.1) that refuses both arrives as an
  // AggregateError with an empty message of its own; what went wrong is in its errors.
  const inner = Array.isArray(error?.errors) ? error.errors.map((e) => e?.message).filter(Boolean) : [];
  const message = error?.message || inner.join('; ') || error?.code || String(error);
  const sanitized = new Error(clean(message));
  for (const field of ERROR_FIELDS) {
    if (error?.[field] != null) sanitized[field] = clean(error[field]);
  }
  // Read by the API's error handler, which answers 503 "Database not reachable" for it.
  if (isUnreachable(error)) sanitized.unreachable = true;
  return sanitized;
}

/**
 * PostgreSQL behind the same async driver API as SQLite.
 *
 * A pool of connections serves the process; a transaction takes one connection for its whole run,
 * so calls from outside it go on in parallel on others. Statements keep better-sqlite3's
 * placeholders and are rewritten on the way (see `toPgSql`).
 *
 * @param {import('../dbConfig.js').PostgresTarget} target
 * @param {{ poolSize?: number }} [options]
 */
export function createPostgresDriver(target, { poolSize = 10 } = {}) {
  const pool = new pg.Pool({
    ...toPgClientConfig(target),
    max: poolSize,
    // Without it a server that drops packets leaves a call waiting for the operating system's
    // TCP timeout, minutes on some systems.
    connectionTimeoutMillis: 10_000,
    application_name: 'fredy',
    types,
  });
  // An idle connection the server closes (a restart, a network blip) is reported here. Without a
  // listener pg throws it as an uncaught error and takes the process down; the pool replaces the
  // connection on its own.
  pool.on('error', (error) => {
    logger.warn(`A PostgreSQL connection was lost: ${sanitizePgError(error, target).message}`);
  });
  let closed = false;

  /**
   * @param {pg.Pool | pg.PoolClient} client
   * @param {string} sql
   * @param {object | any[]} [params]
   */
  async function run(client, sql, params) {
    const { text, values } = toPgSql(sql, params);
    let result;
    try {
      result = await client.query(text, values);
    } catch (error) {
      throw sanitizePgError(error, target);
    }
    // Several statements in one text without parameters answer one result each.
    return Array.isArray(result) ? result[result.length - 1] : result;
  }

  /** @param {pg.Pool | pg.PoolClient} client */
  const statementsOn = (client) => ({
    query: async (sql, params) => (await run(client, sql, params)).rows,
    get: async (sql, params) => (await run(client, sql, params)).rows[0],
    execute: async (sql, params) => {
      const result = await run(client, sql, params);
      return { changes: result.rowCount ?? 0, rows: result.rows };
    },
  });
  const onPool = statementsOn(pool);

  async function connect() {
    try {
      return await pool.connect();
    } catch (error) {
      throw sanitizePgError(error, target);
    }
  }

  const driver = {
    dialect: /** @type {'postgres'} */ ('postgres'),
    ...onPool,

    /**
     * Rows in batches, for tables too big to hold at once: a cursor in a read-only transaction on
     * one connection, so every batch comes from the same snapshot and the table is read once. The
     * connection goes back to the pool when the reader is done or stops early.
     */
    async *iterate(sql, params, batchSize = 1000) {
      const named = params != null && !Array.isArray(params) && Object.keys(params).length > 0;
      if (named) throw new Error('iterate takes positional parameters only');
      const { text, values } = toPgSql(sql, Array.isArray(params) ? params : []);
      const client = await connect();
      let broken;
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await client.query(`DECLARE fredy_iterate NO SCROLL CURSOR FOR ${text}`, values);
        for (;;) {
          const { rows } = await client.query(`FETCH FORWARD ${Number(batchSize)} FROM fredy_iterate`);
          if (rows.length > 0) yield rows;
          if (rows.length < batchSize) return;
        }
      } catch (error) {
        throw sanitizePgError(error, target);
      } finally {
        await client.query('ROLLBACK').catch((error) => (broken = error));
        client.release(broken);
      }
    },

    async withTransaction(fn) {
      const client = await connect();
      const on = statementsOn(client);
      const control = async (text) => {
        try {
          await client.query(text);
        } catch (error) {
          throw sanitizePgError(error, target);
        }
      };
      let savepoints = 0;
      const tx = {
        dialect: driver.dialect,
        driver,
        open: true,
        ...on,
        async savepoint(inner) {
          const name = `fredy_sp_${++savepoints}`;
          await control(`SAVEPOINT ${name}`);
          try {
            const result = await inner(tx);
            await control(`RELEASE SAVEPOINT ${name}`);
            return result;
          } catch (error) {
            await control(`ROLLBACK TO SAVEPOINT ${name}`);
            await control(`RELEASE SAVEPOINT ${name}`);
            throw error;
          }
        },
      };

      // A connection whose ROLLBACK failed is in an unknown state: handed back with the error, the
      // pool closes it instead of giving it to the next caller.
      let broken;
      try {
        await control('BEGIN');
        try {
          const result = await fn(tx);
          await control('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK').catch((rollbackError) => (broken = rollbackError));
          throw error;
        }
      } finally {
        tx.open = false;
        client.release(broken);
      }
    },

    async tableExists(name) {
      const row = await onPool.get(
        `SELECT 1 AS found FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = ?`,
        [name],
      );
      return row != null;
    },

    async listTables() {
      const rows = await onPool.query(
        `SELECT table_name AS name FROM information_schema.tables
          WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'
          ORDER BY table_name`,
      );
      return rows.map((r) => r.name);
    },

    /** Refresh the planner's statistics, as SQLite's PRAGMA optimize does. Called after migrations. */
    async optimize() {
      try {
        await pool.query('ANALYZE');
      } catch (error) {
        logger.warn(`ANALYZE failed: ${sanitizePgError(error, target).message}`);
      }
    },

    /**
     * What the database assistant shows and checks: the server version, whether the login may
     * create databases, and how big the database is.
     *
     * @returns {Promise<{ version: string, superuser: boolean, canCreateDb: boolean, sizeBytes: number }>}
     */
    async serverInfo() {
      return onPool.get(
        `SELECT current_setting('server_version') AS version,
                r.rolsuper AS superuser,
                (r.rolsuper OR r.rolcreatedb) AS "canCreateDb",
                pg_database_size(current_database()) AS "sizeBytes"
           FROM pg_roles r
          WHERE r.rolname = current_user`,
      );
    },

    async close() {
      if (closed) return;
      closed = true;
      await pool.end();
    },

    raw() {
      throw new Error('raw() is SQLite only');
    },
  };
  return driver;
}
