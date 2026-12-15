/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import Database from 'better-sqlite3';
import { asAdmin } from '../helpers/testDb.js';
import { parsePostgresUrl } from '../../lib/services/storage/dbConfig.js';

const root = path.resolve('.');
const onPostgres = Boolean(process.env.TEST_PG_URL);
const STARTUP = root + '/lib/services/storage/startup.js';

const hex = () => crypto.randomBytes(4).toString('hex');

/** A folder for `sqlitepath`, which reads a leading slash as "inside Fredy's folder". */
function sqliteFolder({ rows = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fredy-startup-'));
  if (rows != null) {
    const handle = new Database(path.join(dir, 'listings.db'));
    handle.exec('CREATE TABLE users (id TEXT)');
    for (const id of rows) handle.prepare('INSERT INTO users (id) VALUES (?)').run(id);
    handle.close();
  }
  return path.relative(process.cwd(), dir);
}

function quietLog() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
}

/** @returns {string} Every line the log received. */
function logged(log) {
  return Object.values(log)
    .flatMap((fn) => fn.mock.calls.flat())
    .map((value) => (value instanceof Error ? value.message : String(value)))
    .join('\n');
}

/**
 * The startup module and the facade it opens, fresh, with PostgreSQL replaced by `fakes` when
 * given: a driver per database name.
 *
 * @param {{ fakes?: Record<string, any> }} [options]
 */
async function loadStartup({ fakes } = {}) {
  vi.resetModules();
  if (fakes != null) {
    vi.doMock(root + '/lib/services/storage/drivers/postgresDriver.js', async (importOriginal) => ({
      ...(await importOriginal()),
      createPostgresDriver: (target) => fakes[target.name],
    }));
    vi.doMock(root + '/lib/services/storage/migrations/migrate.js', async (importOriginal) => ({
      ...(await importOriginal()),
      runMigrations: vi.fn(async () => {}),
    }));
  }
  const startup = await import(STARTUP);
  const { default: db } = await import(root + '/lib/services/storage/db.js');
  return { ...startup, db };
}

const SECRET_TARGET = {
  client: 'postgres',
  host: 'db.secret.lan',
  name: 'fredy_prod',
  user: 'fredy_owner',
  password: 'hunter2!',
};

/** A PostgreSQL driver that is never reached, for tests that need none of its answers. */
function fakeDriver(overrides) {
  return { dialect: 'postgres', close: async () => {}, ...overrides };
}

afterEach(() => {
  vi.doUnmock(root + '/lib/services/storage/drivers/postgresDriver.js');
  vi.doUnmock(root + '/lib/services/storage/migrations/migrate.js');
});

describe('openDatabase', () => {
  it('tries again until PostgreSQL answers, logging a reason once and again only when it changes', async () => {
    const failures = [
      { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 10.0.0.5:5432, password hunter2!' },
      { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 10.0.0.5:5432, password hunter2!' },
      { code: '57P03', message: 'the database system is starting up' },
    ];
    let tries = 0;
    const fake = fakeDriver({
      async tableExists() {
        const failure = failures[tries];
        tries += 1;
        if (failure != null) throw Object.assign(new Error(failure.message), { code: failure.code });
        return true;
      },
    });
    const { openDatabase, databaseState } = await loadStartup({ fakes: { fredy_prod: fake } });
    const log = quietLog();

    const opening = openDatabase({ config: { sqlitepath: sqliteFolder(), database: SECRET_TARGET }, retryMs: 1, log });
    expect(databaseState()).toBe('waiting');

    expect(await opening).toEqual({ status: 'ready' });
    expect(tries).toBe(4);
    expect(log.warn).toHaveBeenCalledTimes(2);
    expect(String(log.warn.mock.calls[0][0])).toContain('ECONNREFUSED');
    expect(String(log.warn.mock.calls[1][0])).toContain('starting up');
    expect(logged(log)).toContain('Fredy reached its PostgreSQL database');
    expect(logged(log)).not.toContain('hunter2!');
    expect(databaseState()).toBe('ready');
  });

  it('opens SQLite in the sqlitepath folder without waiting', async () => {
    const { openDatabase, databaseState, db } = await loadStartup();
    const sqlitepath = sqliteFolder();

    expect(await openDatabase({ config: { sqlitepath }, retryMs: 1, log: quietLog() })).toEqual({ status: 'ready' });

    expect(db.dialect).toBe('sqlite');
    expect(await db.tableExists('schema_migrations')).toBe(true);
    expect(fs.existsSync(path.join(sqlitepath, 'listings.db'))).toBe(true);
    expect(databaseState()).toBe('ready');
    await db.close();
  });
});

describe('the status server', () => {
  it('lets Fredy start without it when its port is taken', async () => {
    const { startStatusServer } = await loadStartup();
    const taken = net.createServer();
    await new Promise((resolve) => taken.listen(0, '0.0.0.0', resolve));
    const log = quietLog();

    try {
      await expect(startStatusServer({ port: taken.address().port }, { log })).resolves.toBeNull();
      expect(log.warn).toHaveBeenCalledWith(expect.stringContaining(`port ${taken.address().port}`));
    } finally {
      await new Promise((resolve) => taken.close(resolve));
    }
  });

  it('answers on the port from the config once started', async () => {
    const { startStatusServer } = await loadStartup();
    const free = net.createServer();
    await new Promise((resolve) => free.listen(0, '0.0.0.0', resolve));
    const port = free.address().port;
    await new Promise((resolve) => free.close(resolve));

    const app = await startStatusServer({ port }, { log: quietLog() });
    try {
      const answer = await fetch(`http://127.0.0.1:${port}/api/login`);
      expect(answer.status).toBe(503);
    } finally {
      await app.close();
    }
  });

  it('answers the API with 503 and every page with the waiting page while the database is away', async () => {
    const { createStatusServer } = await loadStartup();
    const app = createStatusServer();

    const api = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin' } });
    expect(api.statusCode).toBe(503);
    expect(api.json()).toEqual({ code: 'database-unavailable' });

    const page = await app.inject({ method: 'GET', url: '/listings/some-id' });
    expect(page.statusCode).toBe(503);
    expect(page.headers['content-type']).toMatch(/^text\/html/);
    expect(page.body).toContain('Fredy is waiting for its database');
    expect(page.body).toContain(
      "It tries again every 10 seconds and opens by itself once the database answers. Why it cannot connect is in Fredy's log.",
    );
    await app.close();
  });

  it('says Fredy did not start next to its old data, and names no host, login or error', async () => {
    const fake = fakeDriver({ tableExists: async () => false });
    const { openDatabase, createStatusServer, databaseState } = await loadStartup({ fakes: { fredy_prod: fake } });
    const log = quietLog();

    const result = await openDatabase({
      config: { sqlitepath: sqliteFolder({ rows: ['admin'] }), database: SECRET_TARGET },
      retryMs: 1,
      log,
    });
    expect(result).toEqual({ status: 'refused', reason: 'empty-next-to-sqlite-data' });
    expect(databaseState()).toBe('refused');
    expect(logged(log)).toContain('listings.db');

    const app = createStatusServer();
    const page = await app.inject({ method: 'GET', url: '/' });
    expect(page.statusCode).toBe(503);
    expect(page.body).toContain('Fredy did not start');
    expect(page.body).toContain(
      "Its configuration points at an empty database, while its data is still somewhere else. Fredy will not start empty and make your data look lost. What to do is in Fredy's log.",
    );
    expect(page.body).toContain('No sign-in on this page. It shows no addresses or names.');
    for (const secret of ['db.secret.lan', 'fredy_prod', 'fredy_owner', 'hunter2!', 'listings.db']) {
      expect(page.body).not.toContain(secret);
    }
    await app.close();
  });

  it('says Fredy did not start when its database is missing and may not be created', async () => {
    const missing = fakeDriver({
      tableExists: async () => {
        throw Object.assign(new Error('database "fredy_prod" does not exist'), { code: '3D000' });
      },
    });
    const maintenance = fakeDriver({ get: async () => ({ canCreate: false }) });
    const { openDatabase, createStatusServer } = await loadStartup({
      fakes: { fredy_prod: missing, postgres: maintenance },
    });

    const result = await openDatabase({
      config: { sqlitepath: sqliteFolder(), database: SECRET_TARGET },
      retryMs: 1,
      log: quietLog(),
    });
    expect(result).toEqual({ status: 'refused', reason: 'missing-create-right' });

    const app = createStatusServer();
    const page = await app.inject({ method: 'GET', url: '/' });
    expect(page.body).toContain('Fredy did not start');
    for (const secret of ['db.secret.lan', 'fredy_prod', 'fredy_owner', 'hunter2!']) {
      expect(page.body).not.toContain(secret);
    }
    await app.close();
  });
});

describe.skipIf(!onPostgres)('openDatabase on a PostgreSQL server', () => {
  /** Dropped after each test. */
  const made = { databases: [], roles: [] };

  afterEach(async () => {
    const { default: db } = await import(root + '/lib/services/storage/db.js');
    await db.close();
    for (const name of made.databases.splice(0)) await asAdmin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    for (const role of made.roles.splice(0)) await asAdmin(`DROP ROLE IF EXISTS "${role}"`);
  });

  /** The database block for `name` on the test server, as `login` when given. */
  function databaseBlock(name, login) {
    const block = { client: 'postgres', ...parsePostgresUrl(process.env.TEST_PG_URL), name };
    return login == null ? block : { ...block, ...login };
  }

  const databaseExists = async (name) =>
    (await asAdmin(`SELECT 1 FROM pg_database WHERE datname = '${name}'`)).length === 1;

  it('creates the database when the login may, and sets it up', async () => {
    const { openDatabase, db } = await loadStartup();
    const name = `fredy_test_startup_${hex()}`;
    made.databases.push(name);
    const log = quietLog();

    const result = await openDatabase({
      config: { sqlitepath: sqliteFolder(), database: databaseBlock(name) },
      retryMs: 1,
      log,
    });

    expect(result).toEqual({ status: 'ready' });
    expect(await databaseExists(name)).toBe(true);
    expect(db.dialect).toBe('postgres');
    expect(await db.tableExists('schema_migrations')).toBe(true);
    expect(logged(log)).toContain(`Created the PostgreSQL database "${name}"`);
  });

  it('refuses with missing-create-right when the login may not create the database', async () => {
    const { openDatabase, databaseState } = await loadStartup();
    const role = `fredy_test_nocreate_${hex()}`;
    const password = 'p@ss word:/?#';
    await asAdmin(`CREATE ROLE "${role}" LOGIN NOCREATEDB PASSWORD '${password}'`);
    made.roles.push(role);
    const name = `fredy_test_startup_${hex()}`;
    made.databases.push(name);
    const log = quietLog();

    const result = await openDatabase({
      config: { sqlitepath: sqliteFolder(), database: databaseBlock(name, { user: role, password }) },
      retryMs: 1,
      log,
    });

    expect(result).toEqual({ status: 'refused', reason: 'missing-create-right' });
    expect(databaseState()).toBe('refused');
    expect(await databaseExists(name)).toBe(false);
    expect(logged(log)).toContain('CREATEDB');
    expect(logged(log)).not.toContain(password);
  });

  it('refuses an empty database while listings.db in sqlitepath holds data, and writes nothing', async () => {
    const { openDatabase, db } = await loadStartup();
    const name = `fredy_test_startup_${hex()}`;
    await asAdmin(`CREATE DATABASE "${name}"`);
    made.databases.push(name);
    const log = quietLog();

    const result = await openDatabase({
      config: { sqlitepath: sqliteFolder({ rows: ['admin'] }), database: databaseBlock(name) },
      retryMs: 1,
      log,
    });

    expect(result).toEqual({ status: 'refused', reason: 'empty-next-to-sqlite-data' });
    expect(await db.tableExists('schema_migrations')).toBe(false);
    expect(logged(log)).toContain('listings.db');
  });

  it('sets up an empty database next to a listings.db whose tables hold no rows', async () => {
    const { openDatabase, db } = await loadStartup();
    const name = `fredy_test_startup_${hex()}`;
    await asAdmin(`CREATE DATABASE "${name}"`);
    made.databases.push(name);

    const result = await openDatabase({
      config: { sqlitepath: sqliteFolder({ rows: [] }), database: databaseBlock(name) },
      retryMs: 1,
      log: quietLog(),
    });

    expect(result).toEqual({ status: 'ready' });
    expect(await db.tableExists('schema_migrations')).toBe(true);
  });
});

describe.skipIf(!onPostgres)('migrations started by another process', () => {
  it('refuses a PostgreSQL database Fredy has not set up, and leaves it as it is', async () => {
    vi.resetModules();
    const { createTestDb } = await import(root + '/test/helpers/testDb.js');
    const db = await createTestDb({ migrate: false });
    const { runMigrationsIfSetUp } = await import(root + '/lib/services/storage/migrations/migrate.js');

    await expect(runMigrationsIfSetUp()).rejects.toThrow('Start Fredy itself once first, it sets up the database.');
    expect(await db.tableExists('schema_migrations')).toBe(false);
  });

  it('runs on a PostgreSQL database Fredy has set up', async () => {
    vi.resetModules();
    const { createTestDb } = await import(root + '/test/helpers/testDb.js');
    await createTestDb();
    const { runMigrationsIfSetUp } = await import(root + '/lib/services/storage/migrations/migrate.js');

    await expect(runMigrationsIfSetUp()).resolves.toBeUndefined();
  });
});
