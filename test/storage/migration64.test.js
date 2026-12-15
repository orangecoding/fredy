/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { listMigrationFiles, runMigrations } from '../../lib/services/storage/migrations/migrate.js';
import { createTestDb, forEachDialect } from '../helpers/testDb.js';

/** Migrations 0 to 63, to bring a database to the state migration 64 finds on an existing install. */
const UP_TO_63 = listMigrationFiles().filter((file) => file.id <= 63);

forEachDialect((dialect) => {
  describe(`migration 64 on ${dialect}`, () => {
    let db;

    beforeEach(async () => {
      db = await createTestDb({ dialect, migrate: false });
      await runMigrations({ files: UP_TO_63 });
    });

    const addJob = async () => {
      await db.execute(`INSERT INTO users (id, username, password) VALUES ('u1', 'u1', 'x')`);
      await db.execute(`INSERT INTO jobs (id, user_id) VALUES ('j1', 'u1')`);
    };

    const choiceMade = async () =>
      (await db.get(`SELECT value FROM settings WHERE name = 'databaseChoiceMade' AND user_id IS NULL`))?.value;

    it('takes an install that already has a job as one that chose its database', async () => {
      await addJob();
      await runMigrations();
      expect(String(await choiceMade())).toBe('true');
    });

    it('leaves a fresh install to choose', async () => {
      await runMigrations();
      expect(await choiceMade()).toBeUndefined();
    });

    it('numbers feed items it gets from now on in the order they are added', async () => {
      await addJob();
      await runMigrations();
      await db.execute(
        `INSERT INTO configured_adapter (id, user_id, adapter_id, name, created_at, updated_at) VALUES ('c1', 'u1', 'rss', 'feed', 1, 1)`,
      );
      for (const id of ['b', 'a', 'c']) {
        await db.execute(
          `INSERT INTO notification_feed_item (id, channel_id, kind, title, created_at) VALUES (?, 'c1', 'new', ?, 5)`,
          [id, id],
        );
      }
      const rows = await db.query('SELECT id FROM notification_feed_item ORDER BY created_at, seq');
      expect(rows.map((r) => r.id)).toEqual(['b', 'a', 'c']);
    });
  });
});

describe('migration 64 on an existing SQLite feed', () => {
  it('numbers the items in the order they were sent', async () => {
    const db = await createTestDb({ dialect: 'sqlite', migrate: false });
    await runMigrations({ files: UP_TO_63 });
    await db.execute(`INSERT INTO users (id, username, password) VALUES ('u1', 'u1', 'x')`);
    await db.execute(
      `INSERT INTO configured_adapter (id, user_id, adapter_id, name, created_at, updated_at) VALUES ('c1', 'u1', 'rss', 'feed', 1, 1)`,
    );
    const sent = [
      ['old', 1],
      ['b', 5],
      ['a', 5],
      ['c', 5],
    ];
    for (const [id, createdAt] of sent) {
      await db.execute(
        `INSERT INTO notification_feed_item (id, channel_id, kind, title, created_at) VALUES (?, 'c1', 'new', ?, ?)`,
        [id, id, createdAt],
      );
    }

    await runMigrations();

    const rows = await db.query('SELECT id FROM notification_feed_item ORDER BY seq');
    expect(rows.map((r) => r.id)).toEqual(['old', 'b', 'a', 'c']);
    expect(await db.get(`SELECT id FROM notification_feed_item WHERE id = 'a'`)).toEqual({ id: 'a' });
  });
});
