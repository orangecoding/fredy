/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';

// Decoded, not `.pathname`: in a checkout whose path has a space that one says `%20`, the mock below
// then matches no module, and the migration runs on the real conf/config.json.
const utilsPath = fileURLToPath(new URL('../../lib/utils.js', import.meta.url));
const migrationPath = '../../lib/services/storage/migrations/sql/6.settings.js';

let dir;
let configPath;

async function runMigration(config) {
  fs.writeFileSync(configPath, JSON.stringify(config));
  vi.resetModules();
  vi.doMock(utilsPath, async () => ({ ...(await vi.importActual(utilsPath)), configFilePath: () => configPath }));
  const { up } = await import(migrationPath);
  const conn = new Database(':memory:');
  up(conn);
  const settings = Object.fromEntries(
    conn
      .prepare('SELECT name, value FROM settings')
      .all()
      .map((row) => [row.name, JSON.parse(row.value)]),
  );
  conn.close();
  return settings;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fredy-migration6-'));
  configPath = path.join(dir, 'config.json');
});

afterEach(() => {
  vi.doUnmock(utilsPath);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('migration 6 (settings out of conf/config.json)', () => {
  const database = { client: 'postgres', host: 'db', name: 'fredy', user: 'fredy', password: 'p@ss' };

  it('moves the five settings and keeps everything else in the file', async () => {
    const settings = await runMigration({ sqlitepath: '/data', interval: '30', port: 9000, database });

    expect(settings).toMatchObject({ interval: '30', port: 9000, demoMode: false });
    expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toEqual({ sqlitepath: '/data', database });
    expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
  });

  it('leaves a file without any of the five settings alone', async () => {
    const before = JSON.stringify({ sqlitepath: '/data', database });
    await runMigration(JSON.parse(before));

    expect(fs.readFileSync(configPath, 'utf8')).toBe(before);
  });
});
