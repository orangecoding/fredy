/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';

/**
 * Every exported storage function that talks to the database is declared async. On PostgreSQL
 * nothing else is possible, and a function that only returns a promise without saying so is the one
 * a caller forgets to await.
 *
 * Read from the source rather than from the imported functions: the test runner rewrites imports,
 * so `db.query` is no longer in a function's text once it is loaded.
 */
const STORAGE_DIR = path.resolve('lib/services/storage');
const NOT_STORAGE = new Set(['db.js', 'sqlFunctions.js', 'dbConfig.js', 'sqlDialect.js']);
const MODULES = [
  ...fs
    .readdirSync(STORAGE_DIR)
    .filter((file) => file.endsWith('.js') && !NOT_STORAGE.has(file))
    .map((file) => path.join(STORAGE_DIR, file)),
  path.resolve('lib/mcp/mcpOAuthStorage.js'),
  path.resolve('lib/services/debug/debugLogStorage.js'),
];
const TOUCHES_DB = /\bdb\.(query|get|execute|iterate|withTransaction|tableExists|listTables|optimize|close|raw)\(/;

/**
 * The exported functions of a module with their source text. A top-level declaration starts at the
 * first column, so one ends where the next line does that is not its own closing bracket.
 *
 * @param {string} source
 * @returns {{name: string, isAsync: boolean, text: string}[]}
 */
function exportedFunctions(source) {
  const lines = source.split('\n');
  const found = [];
  for (let i = 0; i < lines.length; i++) {
    const head = lines[i].match(
      /^export (async )?function\*? (\w+)|^export const (\w+) = (async )?(\(|\w+ =>|function)/,
    );
    if (!head) continue;
    let end = i + 1;
    while (end < lines.length && !/^[^\s})\]]/.test(lines[end])) end++;
    found.push({
      name: head[2] ?? head[3],
      isAsync: Boolean(head[1] ?? head[4]),
      text: lines.slice(i, end).join('\n'),
    });
  }
  return found;
}

describe('storage modules', () => {
  it('finds sync and async exports and where each one ends', () => {
    const source = [
      'export const reads = async (id) => {',
      '  return db.query(`SELECT 1`, [id]);',
      '};',
      '',
      'export function writes() {',
      "  return db.execute('DELETE FROM t');",
      '}',
      'async function helper() {',
      "  await db.execute('DELETE FROM u');",
      '}',
      'export const pure = (a) => a + 1;',
    ].join('\n');

    expect(exportedFunctions(source).map(({ name, isAsync, text }) => [name, isAsync, TOUCHES_DB.test(text)])).toEqual([
      ['reads', true, true],
      ['writes', false, true],
      ['pure', false, false],
    ]);
  });

  it.each(MODULES.map((file) => [path.relative(process.cwd(), file), file]))(
    '%s declares every export that uses the database async',
    (_name, file) => {
      const sync = exportedFunctions(fs.readFileSync(file, 'utf8'))
        .filter((fn) => TOUCHES_DB.test(fn.text) && !fn.isAsync)
        .map((fn) => fn.name);
      expect(sync).toEqual([]);
    },
  );
});
