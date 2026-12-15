/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

/**
 * Which account a name typed into the login form belongs to, against a real database. The route
 * tests replace `userStorage` with a stub, so the case rules can only be checked here.
 */
describe('userStorage login name lookup', () => {
  let db;
  let userStorage;

  beforeEach(async () => {
    vi.resetModules();
    const { createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();

    userStorage = await import('../../lib/services/storage/userStorage.js');
  });

  /**
   * @param {string} id
   * @param {string} username
   */
  const insert = async (id, username) =>
    await db.execute(`INSERT INTO users (id, username, password) VALUES (?, ?, 'hash-' || ?)`, [id, username, id]);

  it('signs "Demo" and "DEMO" in as "demo"', async () => {
    await insert('demo-1', 'demo');
    for (const typed of ['demo', 'Demo', 'DEMO', 'dEmO']) {
      const user = await userStorage.getUserWithSecretsForLogin(typed);
      expect(user?.id, typed).toBe('demo-1');
      expect(user.password).toBe('hash-demo-1');
    }
  });

  it('folds case beyond ASCII', async () => {
    await insert('joerg-1', 'Jörg');
    expect((await userStorage.getUserWithSecretsForLogin('jÖrg'))?.id).toBe('joerg-1');
  });

  it('keeps two names that differ only in case reachable by their exact spelling, and nothing else', async () => {
    await insert('kim-1', 'kim');
    await insert('kim-2', 'Kim');
    expect((await userStorage.getUserWithSecretsForLogin('kim'))?.id).toBe('kim-1');
    expect((await userStorage.getUserWithSecretsForLogin('Kim'))?.id).toBe('kim-2');
    expect(await userStorage.getUserWithSecretsForLogin('KIM')).toBeNull();
  });

  it('finds nobody for an unknown, empty or non-string name', async () => {
    await insert('demo-1', 'demo');
    expect(await userStorage.getUserWithSecretsForLogin('demos')).toBeNull();
    expect(await userStorage.getUserWithSecretsForLogin('')).toBeNull();
    expect(await userStorage.getUserWithSecretsForLogin(undefined)).toBeNull();
    expect(await userStorage.getUserWithSecretsForLogin({ username: 'demo' })).toBeNull();
  });

  it('lists every spelling of a name for the uniqueness check', async () => {
    await insert('kim-1', 'kim');
    await insert('kim-2', 'Kim');
    await insert('other', 'kimberly');
    const ids = (await userStorage.getUsersByUsernameIgnoringCase('KIM')).map((user) => user.id).sort();
    expect(ids).toEqual(['kim-1', 'kim-2']);
  });

  it('leaves the exact lookup proxy auth uses exact', async () => {
    await insert('demo-1', 'demo');
    expect(await userStorage.getUserByUsername('Demo')).toBeNull();
    expect((await userStorage.getUserByUsername('demo'))?.id).toBe('demo-1');
  });
});
