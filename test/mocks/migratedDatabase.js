/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import Database from 'better-sqlite3';
import { createFacade } from '../../lib/services/storage/db.js';
import { createSqliteDriver } from '../../lib/services/storage/drivers/sqliteDriver.js';
import { runMigrations } from '../../lib/services/storage/migrations/migrate.js';

/**
 * The production schema, in memory: every migration run in order against a fresh database.
 *
 * For tests that want real storage behind the code they exercise, which is where a rule that two
 * callers share is best checked - no stand-in to disagree with the schema.
 *
 * @returns {Promise<import('better-sqlite3').Database>}
 */
export async function migratedDatabase() {
  const database = new Database(':memory:');
  const facade = createFacade();
  await facade.useDriver(createSqliteDriver({ handle: database }));
  await runMigrations({ facade });
  return database;
}
