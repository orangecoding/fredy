/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { afterAll } from 'vitest';

/*
 * Drops the PostgreSQL databases a test file made through createTestDb. A setup file, so the hook is
 * there for every file: one registered by testDb.js itself is lost when a test first imports it
 * inside a hook, after `vi.resetModules()`.
 */
afterAll(async () => {
  if (globalThis.__fredyTestPg == null) return;
  const { dropTestDatabases } = await import('./testDb.js');
  await dropTestDatabases();
});
