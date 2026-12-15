/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

let db;
let demoMode = true;

vi.mock('../../../lib/services/storage/settingsStorage.js', () => ({
  getSettings: async () => ({ demoMode }),
  getUserSettings: () => ({}),
  upsertSettings: () => {},
}));

const demoRow = async () => await db.get(`SELECT is_admin AS "isAdmin" FROM users WHERE username = 'demo'`);

describe('userStorage.ensureDemoUserExists', () => {
  let ensureDemoUserExists;

  beforeEach(async () => {
    demoMode = true;
    vi.resetModules();
    const { createTestDb } = await import('../../helpers/testDb.js');
    db = await createTestDb();
    ({ ensureDemoUserExists } = await import('../../../lib/services/storage/userStorage.js'));
  });

  it('creates the demo user without admin rights', async () => {
    await ensureDemoUserExists();

    expect((await demoRow()).isAdmin).toBe(0);
  });

  it('demotes an existing demo user that still has admin rights', async () => {
    await db.execute(`INSERT INTO users (id, username, password, is_admin) VALUES ('u1', 'demo', 'x', 1)`);

    await ensureDemoUserExists();

    expect((await demoRow()).isAdmin).toBe(0);
    expect((await db.get(`SELECT COUNT(1) AS n FROM users WHERE username = 'demo'`)).n).toBe(1);
  });
});
