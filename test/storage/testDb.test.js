/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import db from '../../lib/services/storage/db.js';
import { createTestDb, facadeOver } from '../helpers/testDb.js';

describe('test database helpers', () => {
  it('createTestDb hands out a fresh database with every migration applied', async () => {
    const t = await createTestDb();
    expect(t).toBe(db);
    expect(await db.tableExists('listings')).toBe(true);
    const { n } = await db.get('SELECT count(*) AS n FROM schema_migrations');
    expect(n).toBeGreaterThanOrEqual(64);
    await db.execute("INSERT INTO users (id, username, password, last_login, is_admin) VALUES ('u', 'u', 'x', 0, 0)");
    await createTestDb();
    expect(await db.query('SELECT id FROM users')).toEqual([]);
  });

  it('createTestDb without migrations is empty', async () => {
    await createTestDb({ migrate: false });
    expect(await db.listTables()).toEqual([]);
  });

  it('facadeOver puts the shared facade on a handle the test built', async () => {
    const handle = new Database(':memory:');
    handle.exec('CREATE TABLE z (v INTEGER); INSERT INTO z VALUES (3)');
    await facadeOver(handle);
    expect(await db.query('SELECT v FROM z')).toEqual([{ v: 3 }]);
  });
});
