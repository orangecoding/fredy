/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

const IDENTIFIER_START = /[A-Za-z_]/;
const IDENTIFIER_PART = /[A-Za-z0-9_]/;

/**
 * Where a quoted part that starts at `start` ends: past its closing quote, a doubled quote being
 * part of the text.
 *
 * @param {string} sql
 * @param {number} start - Index of the opening quote.
 * @returns {number}
 */
function endOfQuoted(sql, start) {
  const quote = sql[start];
  let i = start + 1;
  while (i < sql.length) {
    if (sql[i] === quote) {
      if (sql[i + 1] === quote) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return i;
}

/**
 * Where a block comment that starts at `start` ends. PostgreSQL nests them.
 *
 * @param {string} sql
 * @param {number} start
 * @returns {number}
 */
function endOfBlockComment(sql, start) {
  let depth = 0;
  let i = start;
  while (i < sql.length) {
    if (sql.startsWith('/*', i)) {
      depth++;
      i += 2;
    } else if (sql.startsWith('*/', i)) {
      depth--;
      i += 2;
      if (depth === 0) return i;
    } else {
      i++;
    }
  }
  return i;
}

/**
 * The dollar quote (`$$` or `$tag$`) that starts at `start`, or null. `$1` is a parameter, not a
 * quote: a tag cannot start with a digit.
 *
 * @param {string} sql
 * @param {number} start
 * @returns {string | null}
 */
function dollarTagAt(sql, start) {
  if (start > 0 && IDENTIFIER_PART.test(sql[start - 1])) return null;
  const match = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(start, start + 64));
  return match ? match[0] : null;
}

/**
 * Rewrite better-sqlite3's placeholders into PostgreSQL's numbered ones.
 *
 * `@name` takes its value from the object (a name used twice gets one number), `?` from the array in
 * order. Text inside string literals, quoted identifiers, comments and dollar quotes is left as it
 * is, and so are `@` operators (`@>`, `@@`) and `::` casts. Not understood, because Fredy's SQL does
 * not use them: `E'...'` strings with backslash escapes, and the jsonb operators `?`, `?|`, `?&`.
 *
 * @param {string} sql
 * @param {object | any[]} [params]
 * @returns {{ text: string, values: any[] }}
 * @throws {Error} For a parameter the values do not have.
 */
export function toPgSql(sql, params) {
  const positional = Array.isArray(params) ? params : [];
  const named = params != null && !Array.isArray(params) ? params : {};
  const values = [];
  /** @type {Map<string, number>} */
  const numbers = new Map();
  let text = '';
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];
    let end = i + 1;

    if (ch === "'" || ch === '"') {
      end = endOfQuoted(sql, i);
    } else if (ch === '-' && sql[i + 1] === '-') {
      const newline = sql.indexOf('\n', i);
      end = newline === -1 ? sql.length : newline;
    } else if (ch === '/' && sql[i + 1] === '*') {
      end = endOfBlockComment(sql, i);
    } else if (ch === '$' && dollarTagAt(sql, i) != null) {
      const tag = dollarTagAt(sql, i);
      const close = sql.indexOf(tag, i + tag.length);
      end = close === -1 ? sql.length : close + tag.length;
    } else if (ch === ':' && sql[i + 1] === ':') {
      end = i + 2;
    } else if (ch === '?') {
      const index = values.length;
      if (index >= positional.length) throw new Error(`Missing SQL parameter: ${index + 1}`);
      values.push(positional[index] ?? null);
      text += `$${values.length}`;
      i++;
      continue;
    } else if (ch === '@' && IDENTIFIER_START.test(sql[i + 1] ?? '')) {
      end = i + 2;
      while (end < sql.length && IDENTIFIER_PART.test(sql[end])) end++;
      const name = sql.slice(i + 1, end);
      if (!numbers.has(name)) {
        if (!Object.hasOwn(named, name)) throw new Error(`Missing SQL parameter: ${name}`);
        values.push(named[name] ?? null);
        numbers.set(name, values.length);
      }
      text += `$${numbers.get(name)}`;
      i = end;
      continue;
    }

    text += sql.slice(i, end);
    i = end;
  }

  return { text, values };
}
