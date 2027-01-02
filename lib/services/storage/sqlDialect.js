/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { CONTAINS_CI } from './sqlFunctions.js';

/**
 * The few SQL spellings SQLite and PostgreSQL do not share, as small builders that take the dialect
 * (`db.dialect` or `tx.dialect`) first. JSON lives in TEXT columns on both databases; on PostgreSQL
 * it is cast to jsonb where a function needs it.
 *
 * Each takes SQL fragments (a column, a parameter like `@ids`), never values, and returns a
 * fragment to put into a statement.
 *
 * @typedef {'sqlite' | 'postgres'} Dialect
 */

const JSON_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Whether the JSON array in `columnSql` holds the value `paramSql`.
 *
 * @param {Dialect} dialect
 * @param {string} columnSql
 * @param {string} paramSql
 * @returns {string} A boolean expression.
 */
export function jsonArrayHas(dialect, columnSql, paramSql) {
  return dialect === 'postgres'
    ? `EXISTS (SELECT 1 FROM jsonb_array_elements_text((${columnSql})::jsonb) AS je(value) WHERE je.value = ${paramSql})`
    : `EXISTS (SELECT 1 FROM json_each(${columnSql}) AS je WHERE je.value = ${paramSql})`;
}

/**
 * The values of the JSON array in `columnSql` as rows, for a FROM clause. Each row has one column,
 * `value`: a string element as its text, any other element as its JSON.
 *
 *   `SELECT m.value FROM jobs, ${jsonArrayValues(dialect, 'jobs.shared_with_user', 'm')}`
 *
 * @param {Dialect} dialect
 * @param {string} columnSql
 * @param {string} alias - Name to refer to the rows by.
 * @returns {string}
 */
export function jsonArrayValues(dialect, columnSql, alias) {
  return dialect === 'postgres'
    ? `jsonb_array_elements_text((${columnSql})::jsonb) AS ${alias}(value)`
    : `json_each(${columnSql}) AS ${alias}`;
}

/**
 * The value at `path` in the JSON object in `columnSql`, as text on PostgreSQL. SQLite hands numbers
 * back as numbers, so compare it with text, or cast both sides.
 *
 * @param {Dialect} dialect
 * @param {string} columnSql
 * @param {string[]} path - Object keys, outermost first.
 * @returns {string}
 */
export function jsonText(dialect, columnSql, path) {
  if (path.length === 0 || !path.every((key) => JSON_KEY.test(key))) {
    throw new Error(`Not a JSON path this helper writes: ${JSON.stringify(path)}`);
  }
  return dialect === 'postgres'
    ? `((${columnSql})::jsonb #>> '{${path.join(',')}}')`
    : `json_extract(${columnSql}, '$.${path.join('.')}')`;
}

/**
 * The elements of the JSON array in `columnSql` as rows, for a FROM clause, each one in the column
 * `value`. Anything but an array, invalid JSON and NULL included, gives no rows. Read a field of an
 * object element with {@link jsonObjectField}.
 *
 * @param {Dialect} dialect
 * @param {string} columnSql
 * @param {string} alias - Name to refer to the rows by.
 * @returns {string}
 */
export function jsonArrayElements(dialect, columnSql, alias) {
  return dialect === 'postgres'
    ? `jsonb_array_elements(CASE WHEN ${isJsonArray(dialect, columnSql)} THEN (${columnSql})::jsonb ELSE '[]'::jsonb END) AS ${alias}(value)`
    : `json_each(CASE WHEN ${isJsonArray(dialect, columnSql)} THEN ${columnSql} ELSE '[]' END) AS ${alias}`;
}

/**
 * The field `key` of a row of {@link jsonArrayElements}, as text; NULL when the element is not an
 * object or has no such field.
 *
 * @param {Dialect} dialect
 * @param {string} alias - The alias given to jsonArrayElements.
 * @param {string} key
 * @returns {string}
 */
export function jsonObjectField(dialect, alias, key) {
  if (!JSON_KEY.test(key)) throw new Error(`Not a JSON key this helper writes: ${JSON.stringify(key)}`);
  return dialect === 'postgres'
    ? `(${alias}.value ->> '${key}')`
    : `(CASE WHEN ${alias}.type = 'object' THEN json_extract(${alias}.value, '$.${key}') END)`;
}

/**
 * The texts of `exprSql` over the rows of a group, joined by `separator`; NULL for no rows.
 *
 * @param {Dialect} dialect
 * @param {string} exprSql
 * @param {string} separator - Plain characters, no quote.
 * @returns {string}
 */
export function stringAgg(dialect, exprSql, separator) {
  if (separator.includes("'")) throw new Error('A separator with a quote is not written by this helper.');
  return dialect === 'postgres' ? `string_agg(${exprSql}, '${separator}')` : `group_concat(${exprSql}, '${separator}')`;
}

/**
 * A JSON array of `exprSql` over the rows of a group, as text; `[]` for no rows, as SQLite's
 * json_group_array gives.
 *
 * @param {Dialect} dialect
 * @param {string} exprSql
 * @returns {string}
 */
export function jsonArrayAgg(dialect, exprSql) {
  return dialect === 'postgres' ? `COALESCE(json_agg(${exprSql})::text, '[]')` : `json_group_array(${exprSql})`;
}

/**
 * A text expression to sort by, compared byte by byte on both databases: capitals before small
 * letters, umlauts after z, the order SQLite always had. PostgreSQL would otherwise sort by the
 * language of its locale, and every list would come out in another order after a move.
 *
 * @param {Dialect} dialect
 * @param {string} exprSql
 * @returns {string}
 */
export function orderText(dialect, exprSql) {
  return dialect === 'postgres' ? `${exprSql} COLLATE "C"` : exprSql;
}

/**
 * Whether the text in `columnSql` contains `paramSql`, ignoring case. Not LIKE: SQLite's folds ASCII
 * only, so "köln" would miss "KÖLN", and a "%" or "_" somebody types would be a wildcard. NULL
 * contains nothing.
 *
 * @param {Dialect} dialect
 * @param {string} columnSql
 * @param {string} paramSql - The placeholder of the text to look for, as typed.
 * @returns {string} A boolean expression.
 */
export function containsCi(dialect, columnSql, paramSql) {
  return dialect === 'postgres'
    ? `(strpos(lower(normalize(${columnSql}, NFC)), lower(normalize(CAST(${paramSql} AS TEXT), NFC))) > 0)`
    : `(${CONTAINS_CI}(${columnSql}, ${paramSql}) = 1)`;
}

/**
 * Whether `columnSql` holds a JSON array, false for anything else, invalid JSON and NULL included.
 * Guard a JSON function with it through CASE, which is evaluated in order, not through AND, which
 * PostgreSQL may evaluate in any order.
 *
 * @param {Dialect} dialect
 * @param {string} columnSql
 * @returns {string} A boolean expression.
 */
export function isJsonArray(dialect, columnSql) {
  return dialect === 'postgres'
    ? `fredy_is_json_array(${columnSql})`
    : `(CASE WHEN json_valid(${columnSql}) THEN json_type(${columnSql}) = 'array' ELSE 0 END)`;
}
