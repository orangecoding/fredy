/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { postgresColumnTypes } from '../migrations/pg/baseline.js';

/**
 * Copying Fredy's data from one database to another, SQLite or PostgreSQL either way, for the
 * database migration. Both sides are database facades whose schema the migrations already built;
 * the copy carries every row over as it is, ids included.
 */

/** Rows read and written per round. */
export const BATCH_SIZE = 500;

/**
 * Rows per round for a table with a binary column. Attachments are files of up to 10 MB in the
 * database, so a round of {@link BATCH_SIZE} of them would hold gigabytes in memory.
 */
const BINARY_BATCH_SIZE = 10;

/** Statement parameters per INSERT, under SQLite's limit of 32766 and PostgreSQL's of 65535. */
const MAX_PARAMETERS = 30_000;

/** Longest value text a misfit or an error repeats. */
const MAX_VALUE_LENGTH = 120;

const quote = (name) => `"${String(name).replaceAll('"', '""')}"`;

/**
 * @typedef {{ name: string, type: string, identity: boolean }} Column
 *   `type` as the database declares it, upper case: 'BIGINT', 'DOUBLE PRECISION' on PostgreSQL,
 *   'INTEGER', 'BLOB', 'JSON' and whatever else on SQLite.
 */

/**
 * @param {any} facade
 * @param {string} table
 * @returns {Promise<Column[]>} In the table's column order.
 */
async function columnsOf(facade, table) {
  if (facade.dialect === 'postgres') {
    return facade.query(
      `SELECT column_name AS name, upper(data_type) AS type, is_identity = 'YES' AS "identity"
         FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = ?
        ORDER BY ordinal_position`,
      [table],
    );
  }
  const rows = await facade.query('SELECT name, upper(type) AS type FROM pragma_table_info(?) ORDER BY cid', [table]);
  return rows.map((row) => ({ ...row, identity: false }));
}

/**
 * @param {any} facade
 * @returns {Promise<Map<string, Set<string>>>} Table → the tables its foreign keys point at.
 */
async function foreignKeys(facade) {
  const parents = new Map();
  const add = (child, parent) => {
    if (!parents.has(child)) parents.set(child, new Set());
    parents.get(child).add(parent);
  };
  if (facade.dialect === 'postgres') {
    const rows = await facade.query(
      `SELECT child.relname AS child, parent.relname AS parent
         FROM pg_constraint c
         JOIN pg_class child ON child.oid = c.conrelid
         JOIN pg_class parent ON parent.oid = c.confrelid
         JOIN pg_namespace n ON n.oid = child.relnamespace
        WHERE c.contype = 'f' AND n.nspname = current_schema()`,
    );
    for (const { child, parent } of rows) add(child, parent);
    return parents;
  }
  for (const table of await facade.listTables()) {
    for (const { parent } of await facade.query('SELECT DISTINCT "table" AS parent FROM pragma_foreign_key_list(?)', [
      table,
    ])) {
      add(table, parent);
    }
  }
  return parents;
}

/**
 * Fredy's tables, every table after the ones its foreign keys point at, so a copy in this order
 * never inserts a row before the row it refers to. `schema_migrations` is left out: each database
 * keeps its own.
 *
 * @param {any} facade
 * @returns {Promise<string[]>}
 */
export async function tableOrder(facade) {
  const tables = (await facade.listTables()).filter((table) => table !== 'schema_migrations');
  const parents = await foreignKeys(facade);
  const order = [];
  const placed = new Set();
  while (order.length < tables.length) {
    const ready = tables.filter(
      (table) =>
        !placed.has(table) &&
        [...(parents.get(table) ?? [])].every(
          (parent) => parent === table || placed.has(parent) || !tables.includes(parent),
        ),
    );
    if (ready.length === 0) {
      const left = tables.filter((table) => !placed.has(table));
      throw new Error(`The foreign keys of ${left.join(', ')} point at each other, so no table can go first.`);
    }
    for (const table of ready) {
      order.push(table);
      placed.add(table);
    }
  }
  return order;
}

/**
 * @param {any} facade
 * @param {string[]} tables
 * @returns {Promise<Record<string, number>>}
 */
export async function countRows(facade, tables) {
  const counts = {};
  for (const table of tables) {
    counts[table] = (await facade.get(`SELECT COUNT(*) AS n FROM ${quote(table)}`)).n;
  }
  return counts;
}

const INT8_MIN = -(2n ** 63n);
const INT8_MAX = 2n ** 63n - 1n;
const DECIMAL_TEXT = /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/;
const FLOAT_WORD = /^\s*([+-]?(infinity|inf)|nan)\s*$/i;

/**
 * Whether PostgreSQL takes a value read from SQLite into a column of the given type. SQLite keeps
 * any value in any column; PostgreSQL refuses text that is no number in a numeric column, a
 * fraction in an integer column, and a NUL character in text.
 *
 * @param {string} type - The PostgreSQL column type, e.g. 'BIGINT'.
 * @param {unknown} value
 * @returns {boolean}
 */
function fitsPostgres(type, value) {
  if (value == null) return true;
  switch (type) {
    case 'BIGINT': {
      if (typeof value === 'bigint') return value >= INT8_MIN && value <= INT8_MAX;
      if (typeof value === 'number') return Number.isInteger(value) && Math.abs(value) < 2 ** 63;
      if (typeof value !== 'string' || !/^\s*[+-]?\d+\s*$/.test(value)) return false;
      const parsed = BigInt(value.trim());
      return parsed >= INT8_MIN && parsed <= INT8_MAX;
    }
    case 'DOUBLE PRECISION':
      if (typeof value === 'number' || typeof value === 'bigint') return true;
      if (typeof value !== 'string') return false;
      // A number written out beyond what a double holds is out of range for PostgreSQL too.
      return FLOAT_WORD.test(value) || (DECIMAL_TEXT.test(value) && Number.isFinite(Number(value)));
    case 'TEXT':
      return !Buffer.isBuffer(value) && !(typeof value === 'string' && value.includes('\u0000'));
    default:
      return true;
  }
}

/** @returns {string} The value as a person reads it, shortened. */
function showValue(value) {
  const text = Buffer.isBuffer(value) ? `${value.length} bytes of binary data` : String(value);
  return text.length > MAX_VALUE_LENGTH ? `${text.slice(0, MAX_VALUE_LENGTH)}…` : text;
}

/** The SQL condition under which a SQLite value may not fit a PostgreSQL column, to read fewer rows. */
function maybeMisfit(column, type) {
  const c = quote(column);
  if (type === 'BIGINT') return `typeof(${c}) NOT IN ('integer', 'null')`;
  if (type === 'DOUBLE PRECISION') return `typeof(${c}) IN ('text', 'blob')`;
  if (type === 'TEXT') return `typeof(${c}) = 'blob' OR instr(CAST(${c} AS BLOB), x'00') > 0`;
  return null;
}

/**
 * The values in a SQLite database that PostgreSQL would refuse, for the check before a migration
 * to it. A copy stops at the first of them unless told to store them as empty.
 *
 * @param {any} source
 * @param {'sqlite' | 'postgres'} targetDialect
 * @returns {Promise<Array<{ table: string, column: string, rowId: string, value: string }>>} By
 *   table order, then column, then row. Empty when the target is SQLite, which keeps any value.
 */
export async function findMisfits(source, targetDialect) {
  if (targetDialect !== 'postgres' || source.dialect !== 'sqlite') return [];
  const types = postgresColumnTypes();
  const tables = await tableOrder(source);
  const misfits = [];
  for (const table of tables) {
    const columns = (await columnsOf(source, table))
      .map(({ name }) => ({ name, type: types[table]?.[name] }))
      .filter(({ name, type }) => maybeMisfit(name, type) != null);
    if (columns.length === 0) continue;
    const key = (await source.query('SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk', [table])).map(
      (row) => row.name,
    );
    const where = columns.map(({ name, type }) => `(${maybeMisfit(name, type)})`).join(' OR ');
    const rows = await source.query(`SELECT rowid AS "fredyRowid", * FROM ${quote(table)} WHERE ${where}`);
    for (const row of rows) {
      const rowId = key.length > 0 ? key.map((name) => String(row[name])).join(', ') : String(row.fredyRowid);
      for (const { name, type } of columns) {
        if (!fitsPostgres(type, row[name])) misfits.push({ table, column: name, rowId, value: showValue(row[name]) });
      }
    }
  }
  const tableIndex = new Map(tables.map((table, i) => [table, i]));
  return misfits.sort(
    (a, b) =>
      tableIndex.get(a.table) - tableIndex.get(b.table) ||
      a.column.localeCompare(b.column) ||
      a.rowId.localeCompare(b.rowId),
  );
}

/**
 * The tables a migration copies and compares, parents first: Fredy's own, the ones on both sides. A
 * PostgreSQL database may hold tables of others as well, and Fredy's are the ones on the SQLite
 * side, which never holds anything else. A SQLite database may still hold tables older versions of
 * Fredy left (see leftBehind), which the freshly migrated target does not have.
 *
 * @param {any} source
 * @param {any} target
 * @returns {Promise<string[]>}
 */
export async function tablesToCopy(source, target) {
  const ours = new Set(await (source.dialect === 'sqlite' ? source : target).listTables());
  const there = new Set(await target.listTables());
  return (await tableOrder(source)).filter((table) => ours.has(table) && there.has(table));
}

/**
 * What a SQLite database holds that Fredy no longer has: tables and columns older versions left,
 * since a migration changed afterwards only gets its checksum updated where it already ran
 * (`listings.city`, which migration 8 meant to drop; the `oauth_*` tables of migration 32, which
 * migration 36 replaced). No code reads them, and a migration leaves them behind. A test holds
 * postgresColumnTypes against a migrated SQLite database, so nothing Fredy uses is among them.
 *
 * @param {any} source
 * @returns {Promise<string[]>} `table` for a whole table, `table.column` for a column, sorted.
 *   Empty for a PostgreSQL source, which starts from the baseline and may hold tables of others.
 */
export async function leftBehind(source) {
  if (source.dialect !== 'sqlite') return [];
  const known = postgresColumnTypes();
  const names = [];
  for (const table of await tableOrder(source)) {
    if (known[table] == null) {
      names.push(table);
      continue;
    }
    for (const { name } of await columnsOf(source, table)) {
      if (known[table][name] == null) names.push(`${table}.${name}`);
    }
  }
  return names.sort();
}

/**
 * Copy every row of `source` into `target`, table by table, parents first, in batches, keeping ids.
 * The target's own rows (the settings its migrations wrote) are deleted first, so afterwards it
 * holds what the source holds and nothing else. On PostgreSQL every identity then continues after
 * the highest copied id.
 *
 * @param {any} source
 * @param {any} target
 * @param {{
 *   onProgress?: (p: { table: string, copied: number, total: number }) => void,
 *   signal?: AbortSignal,
 *   emptyMisfits?: boolean,
 * }} [options] - `signal` stops the copy before its next batch. `emptyMisfits` stores a value
 *   PostgreSQL refuses as NULL; without it the copy stops there, naming table and column.
 * @returns {Promise<{ tables: Record<string, number> }>} Rows copied per table.
 */
export async function copyDatabase(source, target, { onProgress, signal, emptyMisfits = false } = {}) {
  const tables = await tablesToCopy(source, target);
  for (const table of [...tables].reverse()) {
    await target.execute(`DELETE FROM ${quote(table)}`);
  }
  const copied = {};
  for (const table of tables) {
    signal?.throwIfAborted();
    copied[table] = await copyTable(source, target, table, { onProgress, signal, emptyMisfits });
  }
  if (target.dialect === 'postgres') await continueIdentities(target, tables);
  return { tables: copied };
}

/**
 * @param {any} source
 * @param {any} target
 * @param {string} table
 * @param {{ onProgress?: Function, signal?: AbortSignal, emptyMisfits: boolean }} options
 * @returns {Promise<number>} Rows copied.
 */
async function copyTable(source, target, table, { onProgress, signal, emptyMisfits }) {
  const sourceColumns = await columnsOf(source, table);
  const targetColumns = new Map((await columnsOf(target, table)).map((column) => [column.name, column]));
  // A column the target lacks is one older versions of Fredy left behind: see leftBehind.
  const kept = sourceColumns.filter((column) => targetColumns.has(column.name));
  const columns = kept.map((column) => targetColumns.get(column.name));

  const binary = kept.some((column) => column.type === 'BLOB' || column.type === 'BYTEA');
  const batchSize = binary ? BINARY_BATCH_SIZE : BATCH_SIZE;
  const total = (await countRows(source, [table]))[table];
  // SQLite pages with LIMIT/OFFSET, which needs a fixed order; PostgreSQL reads one snapshot.
  const order = source.dialect === 'sqlite' ? ' ORDER BY rowid' : '';
  const select = `SELECT ${columns.map((column) => quote(column.name)).join(', ')} FROM ${quote(table)}${order}`;

  let copied = 0;
  for await (const rows of source.iterate(select, [], batchSize)) {
    signal?.throwIfAborted();
    const values = rows.map((row) =>
      columns.map((column) => forTarget(target, table, column, row[column.name], emptyMisfits)),
    );
    await insertRows(target, table, columns, values);
    copied += rows.length;
    onProgress?.({ table, copied, total });
  }
  return copied;
}

/**
 * @param {any} target
 * @param {string} table
 * @param {Column} column - The target's column.
 * @param {unknown} value
 * @param {boolean} emptyMisfits
 */
function forTarget(target, table, column, value, emptyMisfits) {
  if (target.dialect !== 'postgres') return value;
  if (!fitsPostgres(column.type, value)) {
    if (emptyMisfits) return null;
    throw new Error(
      `${table}.${column.name} holds "${showValue(value)}", which PostgreSQL does not take as ${column.type}. ` +
        'Store such values as empty, or correct them first.',
    );
  }
  return column.type === 'BYTEA' && typeof value === 'string' ? Buffer.from(value) : value;
}

/**
 * One transaction per batch, split into INSERTs that stay under the parameter limit.
 *
 * @param {any} target
 * @param {string} table
 * @param {Column[]} columns
 * @param {unknown[][]} values
 */
async function insertRows(target, table, columns, values) {
  const perStatement = Math.max(1, Math.floor(MAX_PARAMETERS / columns.length));
  const names = columns.map((column) => quote(column.name)).join(', ');
  const placeholders = `(${columns.map(() => '?').join(', ')})`;
  await target.withTransaction(async (tx) => {
    for (let i = 0; i < values.length; i += perStatement) {
      const chunk = values.slice(i, i + perStatement);
      await tx.execute(
        `INSERT INTO ${quote(table)} (${names}) VALUES ${chunk.map(() => placeholders).join(', ')}`,
        chunk.flat(),
      );
    }
  });
}

/**
 * Let every identity column of the copied tables continue after its highest value; the copy wrote
 * the ids itself, which leaves the sequences where they started.
 *
 * @param {any} target
 * @param {string[]} tables
 */
async function continueIdentities(target, tables) {
  const identities = await target.query(
    `SELECT table_name AS "table", column_name AS "column"
       FROM information_schema.columns
      WHERE table_schema = current_schema() AND is_identity = 'YES'`,
  );
  for (const { table, column } of identities) {
    if (!tables.includes(table)) continue;
    await target.execute(
      `SELECT setval(pg_get_serial_sequence(?, ?), COALESCE(MAX(${quote(column)}), 0) + 1, false) FROM ${quote(table)}`,
      [quote(table), column],
    );
  }
}
