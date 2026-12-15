/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect } from 'vitest';
import { toPgSql } from '../../lib/services/storage/drivers/placeholders.js';

/**
 * Storage modules write `@name` and `?` as better-sqlite3 binds them. PostgreSQL numbers its
 * parameters, so the PostgreSQL driver rewrites them, and must leave alone what only looks like one.
 */
describe('toPgSql', () => {
  it('numbers named parameters in order of first use', () => {
    expect(toPgSql('SELECT * FROM t WHERE a = @a AND b = @b', { b: 2, a: 1 })).toEqual({
      text: 'SELECT * FROM t WHERE a = $1 AND b = $2',
      values: [1, 2],
    });
  });

  it('gives a repeated name the same number', () => {
    expect(toPgSql('SELECT @id AS x WHERE y = @id OR z = @other', { id: 7, other: 8 })).toEqual({
      text: 'SELECT $1 AS x WHERE y = $1 OR z = $2',
      values: [7, 8],
    });
  });

  it('numbers positional parameters in order', () => {
    expect(toPgSql('SELECT * FROM t WHERE a = ? AND b IN (?, ?)', ['x', 'y', 'z'])).toEqual({
      text: 'SELECT * FROM t WHERE a = $1 AND b IN ($2, $3)',
      values: ['x', 'y', 'z'],
    });
  });

  it('leaves SQL without parameters as it is', () => {
    expect(toPgSql('SELECT 1')).toEqual({ text: 'SELECT 1', values: [] });
  });

  it('leaves what is inside a string literal alone, doubled quotes included', () => {
    const sql = `SELECT '@x it''s ?' AS a, b FROM t WHERE c = @c`;
    expect(toPgSql(sql, { c: 1 })).toEqual({ text: `SELECT '@x it''s ?' AS a, b FROM t WHERE c = $1`, values: [1] });
  });

  it('leaves a quoted identifier alone', () => {
    expect(toPgSql('SELECT "@weird?" FROM t WHERE a = ?', [1]).text).toBe('SELECT "@weird?" FROM t WHERE a = $1');
  });

  it('leaves comments alone', () => {
    const sql = 'SELECT a -- not @x or ?\nFROM t /* @y ? /* nested @z */ still ? */ WHERE b = @b';
    expect(toPgSql(sql, { b: 1 })).toEqual({
      text: 'SELECT a -- not @x or ?\nFROM t /* @y ? /* nested @z */ still ? */ WHERE b = $1',
      values: [1],
    });
  });

  it('leaves a dollar-quoted body alone', () => {
    const sql = "CREATE FUNCTION f() RETURNS text AS $body$ SELECT '?' || @x $body$ LANGUAGE sql; SELECT $$ ? $$, ?";
    expect(toPgSql(sql, [1]).text).toBe(
      "CREATE FUNCTION f() RETURNS text AS $body$ SELECT '?' || @x $body$ LANGUAGE sql; SELECT $$ ? $$, $1",
    );
  });

  it('leaves casts and operators that start with @ alone', () => {
    expect(toPgSql('SELECT x::jsonb @> y::jsonb, @@ z FROM t WHERE a = @a', { a: 1 }).text).toBe(
      'SELECT x::jsonb @> y::jsonb, @@ z FROM t WHERE a = $1',
    );
  });

  it('refuses a name the parameters do not have', () => {
    expect(() => toPgSql('SELECT @missing', { other: 1 })).toThrow('Missing SQL parameter: missing');
  });

  // better-sqlite3 binds undefined as NULL, by name and by position, and only refuses a name the
  // object does not carry at all. Callers pass `listing.description` and the like straight through,
  // so a stricter PostgreSQL side would fail where SQLite stores NULL.
  it('binds a name set to undefined as null, as better-sqlite3 does', () => {
    expect(toPgSql('SELECT @a', { a: undefined }).values).toEqual([null]);
  });

  it('binds an undefined position as null, as better-sqlite3 does', () => {
    expect(toPgSql('SELECT ?, ?', [1, undefined]).values).toEqual([1, null]);
  });

  it('refuses more question marks than values', () => {
    expect(() => toPgSql('SELECT ?, ?', [1])).toThrow('Missing SQL parameter: 2');
  });

  it('binds null as null', () => {
    expect(toPgSql('SELECT @a', { a: null }).values).toEqual([null]);
  });
});
