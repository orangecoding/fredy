/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { asAdmin, testTarget } from '../helpers/testDb.js';

const ROOT = path.resolve('.');
const PG = Boolean(process.env.TEST_PG_URL);

/** Distinctive, so a response that carries it is caught by a plain search. */
const SECRET = 'Tr0ub4dor&3-secret';

let state;

/**
 * The router behind the admin hook as api.js registers it, on a fresh test database of `dialect`
 * that stands for the one Fredy runs on. conf/config.json and the marker are this test's own.
 */
async function buildApp({ admin = true, dialect = 'sqlite' } = {}) {
  vi.resetModules();
  vi.doMock(path.join(ROOT, 'lib/services/storage/settingsStorage.js'), async (original) => {
    const actual = await original();
    return { ...actual, getSettings: async () => ({ ...(await actual.getSettings()), demoMode: state.demoMode }) };
  });
  vi.doMock(path.join(ROOT, 'lib/utils.js'), async (original) => ({
    ...(await original()),
    readConfigFromStorage: async () => state.config,
  }));
  vi.doMock(path.join(ROOT, 'lib/services/storage/migration/marker.js'), async (original) => {
    const actual = await original();
    return { ...actual, readMarker: () => actual.readMarker(state.markerFile) };
  });
  const db = await (await import('../helpers/testDb.js')).createTestDb({ dialect });
  const { adminHook } = await import('../../lib/api/security.js');
  const databasePlugin = (await import('../../lib/api/routes/databaseRouter.js')).default;
  const generalSettingsPlugin = (await import('../../lib/api/routes/generalSettingsRoute.js')).default;
  const app = Fastify();
  app.addHook('preHandler', async (request) => {
    request.session = { currentUser: 'admin1' };
    request.currentUser = { id: 'admin1', isAdmin: admin };
  });
  app.register(async (sub) => {
    sub.addHook('preHandler', adminHook);
    sub.register(databasePlugin, { prefix: '/api/admin/database' });
  });
  app.register(generalSettingsPlugin, { prefix: '/api/admin/generalSettings' });
  await app.ready();
  state.apps.push(app);
  return { app, db };
}

/** Every response body this test saw, to look for the password in. */
const call = async (app, method, url, payload) => {
  const response = await app.inject({ method, url: `/api/admin/database${url}`, payload });
  state.bodies.push(response.body);
  return response;
};

const item = (response, id) => response.json().items.find((entry) => entry.id === id);

beforeEach(() => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fredy-dbrouter-'));
  state = {
    demoMode: false,
    folder,
    // sqlitepath reads a leading slash as "inside Fredy's folder", so the temporary folder goes relative.
    config: { sqlitepath: path.relative(process.cwd(), folder) },
    markerFile: path.join(folder, '.db-migration.json'),
    apps: [],
    bodies: [],
    databases: [],
    roles: [],
  };
});

afterEach(async () => {
  for (const app of state.apps) await app.close();
  for (const name of state.databases) await asAdmin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  for (const role of state.roles) await asAdmin(`DROP ROLE IF EXISTS "${role}"`);
  fs.rmSync(state.folder, { recursive: true, force: true });
  for (const body of state.bodies) expect(body).not.toContain(SECRET);
});

describe('who may use it', () => {
  it('refuses a user who is not an admin', async () => {
    const { app } = await buildApp({ admin: false });

    expect((await call(app, 'GET', '')).statusCode).toBe(401);
    expect((await call(app, 'POST', '/check', { target: { client: 'postgres' } })).statusCode).toBe(401);
  });

  it('refuses everything in demo mode', async () => {
    state.demoMode = true;
    const { app } = await buildApp();

    for (const [method, url] of [
      ['GET', ''],
      ['POST', '/check'],
    ]) {
      const response = await call(app, method, url, {});
      expect({ url, status: response.statusCode }).toEqual({ url, status: 403 });
    }
  });
});

describe('GET /', () => {
  it('names the SQLite database in use, its tables, and the files earlier restores left', async () => {
    fs.writeFileSync(path.join(state.folder, 'listings.db.bak-1797357587000'), 'old');
    fs.writeFileSync(path.join(state.folder, 'unrelated.txt'), 'x');
    const { app } = await buildApp();

    const body = (await call(app, 'GET', '')).json();

    expect(body.current).toMatchObject({ client: 'sqlite', path: state.config.sqlitepath });
    expect(body.current.tables).toContainEqual({ name: 'settings', rows: expect.any(Number) });
    expect(body.current.tables.map((table) => table.name)).not.toContain('schema_migrations');
    expect(body.current.rows).toBe(body.current.tables.reduce((sum, table) => sum + table.rows, 0));
    expect(body.bakFiles).toEqual([{ name: 'listings.db.bak-1797357587000', sizeBytes: 3, createdAt: 1797357587000 }]);
    expect(body.leftover).toBeNull();
    expect(body.oldSourceLeft).toBe(false);
    expect(body.oldSource).toBeNull();
  });

  it('counts only the tables a migration copies, not those older versions of Fredy left', async () => {
    const { app, db } = await buildApp();
    await db.execute(`CREATE TABLE oauth_clients (id TEXT PRIMARY KEY)`);
    await db.execute(`INSERT INTO oauth_clients (id) VALUES ('c1')`);

    const body = (await call(app, 'GET', '')).json();

    expect(body.current.tables.map((table) => table.name)).not.toContain('oauth_clients');
    expect(body.current.rows).toBe(body.current.tables.reduce((sum, table) => sum + table.rows, 0));
  });

  it('names the old database a migration could not remove, without its password', async () => {
    const { writeMarker } = await import('../../lib/services/storage/migration/marker.js');
    writeMarker(
      {
        direction: 'to-sqlite',
        source: {
          client: 'postgres',
          host: 'db.lan',
          port: 5432,
          name: 'fredy',
          user: 'fredy',
          password: SECRET,
          sslmode: 'require',
        },
        target: { client: 'sqlite', path: state.config.sqlitepath },
        createdDatabase: true,
        startedAt: '2026-12-15T20:00:00.000Z',
      },
      state.markerFile,
    );
    const { app } = await buildApp();

    const body = (await call(app, 'GET', '')).json();

    expect(body.oldSourceLeft).toBe(true);
    expect(body.oldSource).toEqual({
      client: 'postgres',
      host: 'db.lan',
      port: 5432,
      name: 'fredy',
      user: 'fredy',
      sslmode: 'require',
      passwordSet: true,
    });
  });
});

describe('DELETE /bak-files/:name', () => {
  it('deletes a file GET lists, and nothing else', async () => {
    fs.writeFileSync(path.join(state.folder, 'listings.db.bak-1797357587000'), 'old');
    fs.writeFileSync(path.join(state.folder, 'config.json'), '{}');
    const { app } = await buildApp();

    const traversal = await call(app, 'DELETE', '/bak-files/..%2Fconfig.json');
    const unlisted = await call(app, 'DELETE', '/bak-files/config.json');
    const listed = await call(app, 'DELETE', '/bak-files/listings.db.bak-1797357587000');

    expect(traversal.statusCode).toBe(404);
    expect(unlisted.statusCode).toBe(404);
    expect(listed.statusCode).toBe(200);
    expect(fs.readdirSync(state.folder).sort()).toEqual(['config.json']);
  });
});

describe('POST /migrate', () => {
  it('asks who is there before anything starts', async () => {
    const { app } = await buildApp();

    const response = await call(app, 'POST', '/migrate', {
      target: { client: 'postgres', host: 'localhost', port: 1, name: 'fredy', user: 'fredy', password: SECRET },
      password: 'not the one',
    });
    const page = (await call(app, 'GET', '')).json();

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ code: 'wrong-password' });
    expect(page.run).toBeNull();
  });

  it('refuses to start while the Check finds an error', async () => {
    const { app, db } = await buildApp();
    const hasher = await import('../../lib/services/security/hash.js');
    await db.execute(`INSERT INTO users (id, username, password, is_admin) VALUES ('admin1', 'admin', ?, 1)`, [
      await hasher.hash('right'),
    ]);

    const response = await call(app, 'POST', '/migrate', {
      target: { client: 'postgres', host: 'localhost', port: 1, name: 'fredy', user: 'fredy', password: SECRET },
      password: 'right',
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'check-failed', items: [{ id: 'reachable', status: 'error' }] });
    expect((await call(app, 'GET', '')).json().run).toBeNull();
  });

  it('shows the last migration on the page', async () => {
    const { app } = await buildApp();
    const { upsertSettings } = await import('../../lib/services/storage/settingsStorage.js');
    const last = { at: '2026-12-15T20:00:00.000Z', direction: 'to-sqlite', rows: 12, removed: ['jobs'] };
    await upsertSettings({ databaseLastMigration: last });

    expect((await call(app, 'GET', '')).json().lastMigration).toEqual(last);
  });
});

describe('the first-run choice', () => {
  /** What the app reads on every page: `database.choicePending` of the general settings. */
  const pending = async (app) =>
    (await app.inject({ method: 'GET', url: '/api/admin/generalSettings' })).json().database?.choicePending;

  it('is pending on a fresh install on SQLite until an administrator keeps SQLite', async () => {
    const { app } = await buildApp();
    expect(await pending(app)).toBe(true);

    expect((await call(app, 'POST', '/choice', { keep: true })).statusCode).toBe(204);

    expect(await pending(app)).toBe(false);
  });

  it('is not pending where migration 64 found a job and took the choice as made', async () => {
    const { app, db } = await buildApp();
    const { refreshSettingsCache } = await import('../../lib/services/storage/settingsStorage.js');
    await db.execute(
      `INSERT INTO settings (id, create_date, user_id, name, value) VALUES ('c1', 1, NULL, 'databaseChoiceMade', 'true')`,
    );
    await refreshSettingsCache();

    expect(await pending(app)).toBe(false);
  });

  it('is not pending once a migration ran, whichever way it went', async () => {
    const { app } = await buildApp();
    const { upsertSettings } = await import('../../lib/services/storage/settingsStorage.js');
    await upsertSettings({ databaseLastMigration: { at: '2026-12-15T20:00:00.000Z', direction: 'to-sqlite' } });

    expect(await pending(app)).toBe(false);
  });

  it('is not pending in demo mode, which resets every hour', async () => {
    state.demoMode = true;
    const { app } = await buildApp();

    expect(await pending(app)).toBe(false);
  });

  it('keeps nothing for a body that does not say to keep SQLite', async () => {
    const { app } = await buildApp();

    expect((await call(app, 'POST', '/choice', {})).statusCode).toBe(400);
    expect(await pending(app)).toBe(true);
  });
});

describe.skipIf(!PG)('POST /check against PostgreSQL', () => {
  /** A login of its own, with or without the right to create databases. */
  const role = async ({ createdb = false } = {}) => {
    const name = `fredy_test_role_${crypto.randomBytes(4).toString('hex')}`;
    await asAdmin(`CREATE ROLE "${name}" LOGIN PASSWORD '${SECRET}' ${createdb ? 'CREATEDB' : 'NOCREATEDB'}`);
    state.roles.push(name);
    return name;
  };

  /** A database of `owner`, empty unless tables are named. */
  const database = async ({ owner, tables = [] } = {}) => {
    const name = `fredy_test_target_${crypto.randomBytes(4).toString('hex')}`;
    await asAdmin(`CREATE DATABASE "${name}"${owner ? ` OWNER "${owner}"` : ''}`);
    state.databases.push(name);
    if (tables.length > 0) {
      const { createPostgresDriver } = await import('../../lib/services/storage/drivers/postgresDriver.js');
      const driver = createPostgresDriver({ ...testTarget(), name }, { poolSize: 1 });
      for (const table of tables) await driver.execute(`CREATE TABLE "${table}" (id TEXT)`);
      await driver.close();
    }
    return name;
  };

  const targetFor = (fields) => {
    const { host, port, sslmode } = testTarget();
    return { client: 'postgres', host, port, sslmode, ...fields };
  };

  it('finds every item ok for an empty database of a login that is not superuser', async () => {
    const user = await role();
    const name = await database({ owner: user });
    const { app } = await buildApp();

    const response = await call(app, 'POST', '/check', { target: targetFor({ name, user, password: SECRET }) });

    expect(response.json().items.map(({ id, status }) => ({ id, status }))).toEqual([
      { id: 'reachable', status: 'ok' },
      { id: 'tls', status: 'ok' },
      { id: 'version', status: 'ok' },
      { id: 'database', status: 'ok' },
      { id: 'superuser', status: 'ok' },
      { id: 'misfits', status: 'ok' },
    ]);
    expect(item(response, 'database').params).toEqual({ state: 'exists-empty' });
    expect(response.json()).toMatchObject({ canContinue: true, misfits: [] });
  });

  it('refuses a database that holds tables, naming three of them', async () => {
    const name = await database({ tables: ['a_one', 'b_two', 'c_three', 'd_four'] });
    const { user, password } = testTarget();
    const { app } = await buildApp();

    const response = await call(app, 'POST', '/check', { target: targetFor({ name, user, password }) });

    expect(item(response, 'database')).toEqual({
      id: 'database',
      status: 'error',
      params: { state: 'exists-tables', tables: ['a_one', 'b_two', 'c_three'], count: 4 },
    });
    expect(response.json().canContinue).toBe(false);
  });

  it('tells a missing database the login may create from one it may not', async () => {
    const mayCreate = await role({ createdb: true });
    const mayNot = await role();
    const missing = `fredy_test_target_${crypto.randomBytes(4).toString('hex')}`;
    const { app } = await buildApp();

    const allowed = await call(app, 'POST', '/check', {
      target: targetFor({ name: missing, user: mayCreate, password: SECRET }),
    });
    const refused = await call(app, 'POST', '/check', {
      target: targetFor({ name: missing, user: mayNot, password: SECRET }),
    });

    expect(item(allowed, 'database')).toEqual({
      id: 'database',
      status: 'ok',
      params: { state: 'missing-can-create' },
    });
    expect(allowed.json().canContinue).toBe(true);
    expect(item(refused, 'database')).toEqual({
      id: 'database',
      status: 'error',
      params: { state: 'missing-cannot-create', right: 'CREATEDB' },
    });
  });

  it('warns about a superuser login and lets it continue', async () => {
    const name = await database();
    const { user, password } = testTarget();
    const { app } = await buildApp();

    const response = await call(app, 'POST', '/check', { target: targetFor({ name, user, password }) });

    expect(item(response, 'superuser').status).toBe('warning');
    expect(response.json().canContinue).toBe(true);
  });

  it('recognises what a killed migration left in the database', async () => {
    const user = await role();
    const name = await database({ owner: user, tables: ['jobs', 'listings'] });
    const { writeMarker } = await import('../../lib/services/storage/migration/marker.js');
    writeMarker(
      {
        direction: 'to-postgres',
        target: targetFor({ name, user, password: SECRET }),
        createdDatabase: false,
        startedAt: '2026-12-15T20:00:00.000Z',
      },
      state.markerFile,
    );
    const { app } = await buildApp();

    const response = await call(app, 'POST', '/check', { target: targetFor({ name, user, password: SECRET }) });
    const page = (await call(app, 'GET', '')).json();

    expect(item(response, 'database')).toEqual({
      id: 'database',
      status: 'error',
      params: { state: 'leftover', startedAt: '2026-12-15T20:00:00.000Z' },
    });
    expect(page.leftover).toEqual({
      target: expect.objectContaining({ name, user }),
      startedAt: '2026-12-15T20:00:00.000Z',
    });
    expect(page.oldSourceLeft).toBe(false);
  });

  it('reports a refused login without the password', async () => {
    const user = await role();
    const name = await database({ owner: user });
    const { app } = await buildApp();

    const response = await call(app, 'POST', '/check', {
      target: targetFor({ name, user, password: `${SECRET}-wrong` }),
    });

    expect(response.json().items).toEqual([
      { id: 'reachable', status: 'error', params: { message: expect.any(String) } },
    ]);
    expect(response.json().canContinue).toBe(false);
  });

  it('lists values PostgreSQL does not take as an error, and as a warning once they may be stored as empty', async () => {
    const user = await role();
    const name = await database({ owner: user });
    const { app, db } = await buildApp();
    await db.execute(`INSERT INTO users (id, username, password, is_admin) VALUES ('u1', 'u1', 'x', 0)`);
    await db.execute(`INSERT INTO jobs (id, user_id, name, enabled) VALUES ('j1', 'u1', 'j', 1)`);
    await db.execute(
      `INSERT INTO listings (id, hash, job_id, provider, title, link, price, created_at) VALUES ('l-bad', 'h', 'j1', 'p', 't', 'https://x', 'n/a', 1)`,
    );
    const target = targetFor({ name, user, password: SECRET });

    const strict = await call(app, 'POST', '/check', { target });
    const lenient = await call(app, 'POST', '/check', { target, emptyMisfits: true });

    expect(item(strict, 'misfits')).toEqual({ id: 'misfits', status: 'error', params: { count: 1 } });
    expect(strict.json().misfits).toEqual([{ table: 'listings', column: 'price', rowId: 'l-bad', value: 'n/a' }]);
    expect(strict.json().canContinue).toBe(false);
    expect(item(lenient, 'misfits')).toEqual({ id: 'misfits', status: 'warning', params: { count: 1 } });
    expect(lenient.json().canContinue).toBe(true);
  });

  it('names what older versions of Fredy left behind as a warning, which does not stop the migration', async () => {
    const user = await role();
    const name = await database({ owner: user });
    const { app, db } = await buildApp();
    await db.execute(`ALTER TABLE listings ADD COLUMN city TEXT`);
    await db.execute(`CREATE TABLE oauth_clients (id TEXT PRIMARY KEY)`);

    const response = await call(app, 'POST', '/check', { target: targetFor({ name, user, password: SECRET }) });

    expect(item(response, 'left-behind')).toEqual({
      id: 'left-behind',
      status: 'warning',
      params: { names: ['listings.city', 'oauth_clients'] },
    });
    expect(response.json().canContinue).toBe(true);
  });

  it('shows the PostgreSQL database in use without its password', async () => {
    const { app, db } = await buildApp({ dialect: 'postgres' });
    const { name } = await db.get('SELECT current_database() AS name');
    state.config = { ...state.config, database: { ...testTarget(), name, password: SECRET } };

    const body = (await call(app, 'GET', '')).json();

    expect(body.current).toMatchObject({ client: 'postgres', name, passwordSet: true, superuser: true });
    expect(body.current.serverVersion).toMatch(/^\d+/);
    expect(body.current.sizeBytes).toBeGreaterThan(0);
  });
});

describe.skipIf(!PG)('POST /check against SQLite, while Fredy runs on PostgreSQL', () => {
  it('finds an empty folder ready', async () => {
    const { app } = await buildApp({ dialect: 'postgres' });
    state.config = { ...state.config, database: testTarget() };

    const response = await call(app, 'POST', '/check', { target: { client: 'sqlite' } });

    expect(response.json().items.map(({ id, status }) => ({ id, status }))).toEqual([
      { id: 'folder-writable', status: 'ok' },
      { id: 'no-file', status: 'ok' },
      { id: 'disk-space', status: 'ok' },
    ]);
    expect(response.json().canContinue).toBe(true);
  });

  it('refuses a folder whose listings.db holds data', async () => {
    const Database = (await import('better-sqlite3')).default;
    const file = new Database(path.join(state.folder, 'listings.db'));
    file.exec(`CREATE TABLE t (x TEXT); INSERT INTO t VALUES ('kept')`);
    file.close();
    const { app } = await buildApp({ dialect: 'postgres' });
    state.config = { ...state.config, database: testTarget() };

    const response = await call(app, 'POST', '/check', { target: { client: 'sqlite' } });

    expect(item(response, 'no-file').status).toBe('error');
    expect(response.json().canContinue).toBe(false);
  });

  it('refuses a migration to the database Fredy already runs on', async () => {
    const { app } = await buildApp({ dialect: 'postgres' });
    state.config = { ...state.config, database: testTarget() };

    const response = await call(app, 'POST', '/check', { target: { ...testTarget(), client: 'postgres' } });

    expect(response.statusCode).toBe(400);
  });
});
