/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect } from 'vitest';
import { createTestDb } from '../helpers/testDb.js';

/**
 * Migration 14 stored provider_details without an id, which SQLite lets a TEXT primary key be and
 * PostgreSQL does not: a copy of such a database to PostgreSQL stopped at that row.
 */
describe('migration 65 - settings without an id', () => {
  it('leaves no setting without an id, and keeps what provider_details holds', async () => {
    const db = await createTestDb({ dialect: 'sqlite' });

    expect(await db.get('SELECT COUNT(*) AS n FROM settings WHERE id IS NULL')).toEqual({ n: 0 });
    expect(await db.get(`SELECT value FROM settings WHERE name = 'provider_details'`)).toEqual({ value: '[]' });
  });

  it('gives each setting without an id its own, global and per user alike', async () => {
    const db = await createTestDb({ dialect: 'sqlite' });
    await db.execute(`INSERT INTO settings (name, value, create_date, user_id) VALUES ('a', '"global"', 1, NULL)`);
    await db.execute(`INSERT INTO settings (name, value, create_date, user_id) VALUES ('a', '"own"', 1, 'u1')`);
    const { up } = await import('../../lib/services/storage/migrations/sql/65.settings-without-id.js');

    await db.withTransaction((tx) => up(tx));

    const rows = await db.query(`SELECT id, value FROM settings WHERE name = 'a' ORDER BY value`);
    expect(rows.map((row) => row.value)).toEqual(['"global"', '"own"']);
    expect(rows.every((row) => typeof row.id === 'string' && row.id.length > 0)).toBe(true);
    expect(rows[0].id).not.toBe(rows[1].id);
  });
});
