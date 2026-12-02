/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';

/**
 * Which account a name typed into the login form belongs to, against a real database. The route
 * tests replace `userStorage` with a stub, so the case rules can only be checked here.
 */
describe('userStorage login name lookup', () => {
  let db;
  let userStorage;

  beforeEach(async () => {
    db = new Database(':memory:');
    db.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        password TEXT NOT NULL,
        last_login INTEGER,
        is_admin INTEGER NOT NULL DEFAULT 0,
        mcp_token TEXT
      );
      CREATE UNIQUE INDEX idx_users_username ON users (username);
    `);

    vi.resetModules();
    vi.doMock('../../lib/services/storage/SqliteConnection.js', () => ({
      default: {
        query: (sql, params) => db.prepare(sql).all(params ?? {}),
        execute: (sql, params) => db.prepare(sql).run(params ?? {}),
        withTransaction: (fn) => db.transaction(() => fn(db))(),
      },
    }));
    userStorage = await import('../../lib/services/storage/userStorage.js');
  });

  afterEach(() => db.close());

  /**
   * @param {string} id
   * @param {string} username
   */
  const insert = (id, username) =>
    db.prepare(`INSERT INTO users (id, username, password) VALUES (?, ?, 'hash-' || ?)`).run(id, username, id);

  it('signs "Demo" and "DEMO" in as "demo"', () => {
    insert('demo-1', 'demo');
    for (const typed of ['demo', 'Demo', 'DEMO', 'dEmO']) {
      const user = userStorage.getUserWithSecretsForLogin(typed);
      expect(user?.id, typed).toBe('demo-1');
      expect(user.password).toBe('hash-demo-1');
    }
  });

  it('folds case beyond ASCII', () => {
    insert('joerg-1', 'Jörg');
    expect(userStorage.getUserWithSecretsForLogin('jÖrg')?.id).toBe('joerg-1');
  });

  it('keeps two names that differ only in case reachable by their exact spelling, and nothing else', () => {
    insert('kim-1', 'kim');
    insert('kim-2', 'Kim');
    expect(userStorage.getUserWithSecretsForLogin('kim')?.id).toBe('kim-1');
    expect(userStorage.getUserWithSecretsForLogin('Kim')?.id).toBe('kim-2');
    expect(userStorage.getUserWithSecretsForLogin('KIM')).toBeNull();
  });

  it('finds nobody for an unknown, empty or non-string name', () => {
    insert('demo-1', 'demo');
    expect(userStorage.getUserWithSecretsForLogin('demos')).toBeNull();
    expect(userStorage.getUserWithSecretsForLogin('')).toBeNull();
    expect(userStorage.getUserWithSecretsForLogin(undefined)).toBeNull();
    expect(userStorage.getUserWithSecretsForLogin({ username: 'demo' })).toBeNull();
  });

  it('lists every spelling of a name for the uniqueness check', () => {
    insert('kim-1', 'kim');
    insert('kim-2', 'Kim');
    insert('other', 'kimberly');
    const ids = userStorage
      .getUsersByUsernameIgnoringCase('KIM')
      .map((user) => user.id)
      .sort();
    expect(ids).toEqual(['kim-1', 'kim-2']);
  });

  it('leaves the exact lookup proxy auth uses exact', () => {
    insert('demo-1', 'demo');
    expect(userStorage.getUserByUsername('Demo')).toBeNull();
    expect(userStorage.getUserByUsername('demo')?.id).toBe('demo-1');
  });
});
