/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';

const ROOT = path.resolve('.');
const MAINTENANCE = path.join(ROOT, 'lib/services/storage/migration/maintenance.js');
const RUN_STATE = path.join(ROOT, 'lib/services/jobs/run-state.js');

const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

/** Maintenance and run-state from one module registry, as the server has them. */
async function loadMaintenance() {
  vi.resetModules();
  return { maintenance: await import(MAINTENANCE), runState: await import(RUN_STATE) };
}

/**
 * A server with the write gate in front and one route per kind of request the gate tells apart.
 * `slowWrite` holds its POST open until the test releases it.
 */
async function gatedServer(maintenance) {
  let release;
  const slowWrite = new Promise((resolve) => (release = resolve));
  const app = Fastify();
  app.addHook('onRequest', maintenance.maintenanceGate);
  app.post('/api/jobs', async () => ({ saved: true }));
  app.post('/api/jobs/slow', async () => {
    await slowWrite;
    return { saved: true };
  });
  app.get('/api/jobs', async () => ({ jobs: [] }));
  app.post('/api/login/logout', async () => ({ signedOut: true }));
  app.post('/api/admin/database/migrate/cancel', async () => ({ cancelled: true }));
  app.post('/api/admin/database/migrate', async () => {
    await maintenance.enterMaintenance({ pollMs: 5 });
    return { started: true };
  });
  await app.ready();
  return { app, release };
}

describe('maintenance', () => {
  let maintenance;
  let runState;

  beforeEach(async () => {
    ({ maintenance, runState } = await loadMaintenance());
  });

  afterEach(() => {
    maintenance.leaveMaintenance();
  });

  it('waits for a running job and reports its name once', async () => {
    runState.markRunning('j1', 'Wohnung in Köln');
    const waiting = [];
    let entered = false;
    const entering = maintenance
      .enterMaintenance({ onWaiting: (names) => waiting.push(names), pollMs: 5 })
      .then(() => (entered = true));

    await tick();
    expect(maintenance.isInMaintenance()).toBe(true);
    expect(entered).toBe(false);
    expect(waiting).toEqual([['Wohnung in Köln']]);

    runState.markFinished('j1');
    await entering;
    expect(entered).toBe(true);
  });

  it('waits for a write that was let through before it began', async () => {
    const { app, release } = await gatedServer(maintenance);
    const saving = app.inject({ method: 'POST', url: '/api/jobs/slow' });
    await tick();
    let entered = false;
    const entering = maintenance.enterMaintenance({ pollMs: 5 }).then(() => (entered = true));

    await tick();
    expect(entered).toBe(false);

    release();
    expect((await saving).statusCode).toBe(200);
    await entering;
    expect(entered).toBe(true);
    await app.close();
  });

  it('does not wait for the request that starts the migration', async () => {
    const { app } = await gatedServer(maintenance);

    const response = await app.inject({ method: 'POST', url: '/api/admin/database/migrate' });

    expect(response.json()).toEqual({ started: true });
    await app.close();
  });

  it('refuses writes with 503 while reads, sign-out and cancel go on', async () => {
    const { app } = await gatedServer(maintenance);
    await maintenance.enterMaintenance();

    const write = await app.inject({ method: 'POST', url: '/api/jobs?x=1' });
    expect(write.statusCode).toBe(503);
    expect(write.json()).toEqual({ code: 'db-migration', error: 'Database migration in progress' });
    expect((await app.inject({ method: 'GET', url: '/api/jobs' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/login/logout' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/admin/database/migrate/cancel' })).statusCode).toBe(200);

    maintenance.leaveMaintenance();
    expect((await app.inject({ method: 'POST', url: '/api/jobs' })).statusCode).toBe(200);
    await app.close();
  });

  it('skips a cron tick in maintenance and runs the next one after it', async () => {
    const task = vi.fn();
    const tickOf = maintenance.skipInMaintenance(task);
    await maintenance.enterMaintenance();

    await tickOf();
    expect(task).not.toHaveBeenCalled();

    maintenance.leaveMaintenance();
    await tickOf();
    expect(task).toHaveBeenCalledOnce();
  });

  it('has every cron tick go through skipInMaintenance', () => {
    const folder = path.join(ROOT, 'lib/services/crons');
    for (const file of fs.readdirSync(folder).filter((name) => name.endsWith('.js'))) {
      const source = fs.readFileSync(path.join(folder, file), 'utf8');
      const schedules = source.match(/cron\.schedule\(/g) ?? [];
      const guarded = source.match(/cron\.schedule\([^,]+,\s*skipInMaintenance\(/g) ?? [];
      expect({ file, guarded: guarded.length }).toEqual({ file, guarded: schedules.length });
    }
  });
});

describe('maintenance and the database', () => {
  let maintenance;
  let db;

  beforeEach(async () => {
    vi.resetModules();
    vi.doMock(path.join(ROOT, 'lib/services/logger.js'), () => ({
      default: { info() {}, warn() {}, error() {}, debug() {}, setDebugLogSink() {} },
    }));
    const { createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    maintenance = await import(MAINTENANCE);
  });

  afterEach(() => {
    maintenance.leaveMaintenance();
    vi.doUnmock(path.join(ROOT, 'lib/services/logger.js'));
  });

  /** @returns {Promise<Error|undefined>} what the store called back with */
  const callback = (fn) => new Promise((resolve) => fn((error) => resolve(error)));

  it('skips session writes in maintenance without failing the request', async () => {
    const { SqliteSessionStore } = await import('../../lib/services/storage/sessionStore.js');
    const store = new SqliteSessionStore();
    const session = { currentUser: null, cookie: { originalMaxAge: 60_000 } };
    expect(await callback((done) => store.set('kept', session, done))).toBeUndefined();
    const before = await db.get(`SELECT data FROM sessions WHERE sid = 'kept'`);
    await maintenance.enterMaintenance();

    const touched = { ...session, createdAt: 1797357587000 };
    expect(await callback((done) => store.compareAndSet('kept', 'kept', touched, done))).toBeUndefined();
    expect(await callback((done) => store.set('new', session, done))).toBeUndefined();

    expect(await db.get(`SELECT data FROM sessions WHERE sid = 'kept'`)).toEqual(before);
    expect(await db.get(`SELECT COUNT(*) AS n FROM sessions WHERE sid = 'new'`)).toEqual({ n: 0 });
  });

  it('holds writes from outside the migration until it ends, while reads go on', async () => {
    await db.execute('CREATE TABLE scratch (x INTEGER)');
    await maintenance.enterMaintenance();

    let landed = false;
    const write = db.execute('INSERT INTO scratch (x) VALUES (1)').then(() => (landed = true));
    await tick();
    expect(landed).toBe(false);
    expect(await db.get('SELECT COUNT(*) AS n FROM scratch')).toEqual({ n: 0 });

    maintenance.leaveMaintenance();
    await write;
    expect(await db.get('SELECT COUNT(*) AS n FROM scratch')).toEqual({ n: 1 });
  });

  it('answers for an expired session in maintenance without deleting it', async () => {
    const { SqliteSessionStore } = await import('../../lib/services/storage/sessionStore.js');
    await db.execute(`INSERT INTO sessions (sid, data, expires_at) VALUES ('old', '{}', 1)`);
    await maintenance.enterMaintenance();

    const store = new SqliteSessionStore();
    const found = await new Promise((resolve) => store.get('old', (error, session) => resolve({ error, session })));
    expect(found).toEqual({ error: null, session: null });
    expect(await db.get(`SELECT COUNT(*) AS n FROM sessions WHERE sid = 'old'`)).toEqual({ n: 1 });
  });

  it('drops debug log lines in maintenance and counts them', async () => {
    const storage = await import('../../lib/services/debug/debugLogStorage.js');
    storage._resetForTests();
    await storage.enableDebugLogging();
    const rows = async () => (await db.get('SELECT COUNT(*) AS n FROM debug_logs')).n;
    await maintenance.enterMaintenance();

    storage.appendLogEntry({ ts: 1, level: 'info', message: 'during the copy' });
    storage.appendLogEntry({ ts: 2, level: 'info', message: 'still during the copy' });
    await storage.whenDebugLogWritten();
    expect(await rows()).toBe(0);
    expect(maintenance.leaveMaintenance()).toEqual({ droppedLogLines: 2 });

    storage.appendLogEntry({ ts: 3, level: 'info', message: 'after it' });
    await storage.whenDebugLogWritten();
    expect(await rows()).toBe(1);
  });
});

describe('the migration marker', () => {
  let folder;
  let file;
  let marker;

  beforeEach(async () => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fredy-marker-'));
    file = path.join(folder, '.db-migration.json');
    marker = await import('../../lib/services/storage/migration/marker.js');
  });

  afterEach(() => {
    fs.rmSync(folder, { recursive: true, force: true });
  });

  const TARGET = {
    client: 'postgres',
    host: 'db.secret.lan',
    port: 5432,
    name: 'fredy_prod',
    user: 'fredy_owner',
    password: 'hunter2!',
    sslmode: 'disable',
  };

  it('is readable by its owner only and holds no password', () => {
    marker.writeMarker(
      { direction: 'to-postgres', target: TARGET, createdDatabase: true, startedAt: '2026-12-15T20:00:00.000Z' },
      file,
    );

    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(file, 'utf8')).not.toContain('hunter2!');
    expect(marker.readMarker(file)).toEqual({
      direction: 'to-postgres',
      target: {
        client: 'postgres',
        host: 'db.secret.lan',
        port: 5432,
        name: 'fredy_prod',
        user: 'fredy_owner',
        sslmode: 'disable',
        passwordSet: true,
      },
      createdDatabase: true,
      startedAt: '2026-12-15T20:00:00.000Z',
    });
  });

  it('is gone after removeMarker, and removing it twice is fine', () => {
    marker.writeMarker(
      { direction: 'to-sqlite', target: { client: 'sqlite', path: '/db' }, createdDatabase: false, startedAt: 'x' },
      file,
    );

    marker.removeMarker(file);
    marker.removeMarker(file);

    expect(marker.readMarker(file)).toBeNull();
  });
});

describe('the standalone MCP server during a migration', () => {
  let folder;
  let paths;
  let guard;
  const SQLITE = { sqlitepath: '/db' };

  beforeEach(async () => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fredy-stdio-'));
    paths = { configPath: path.join(folder, 'config.json'), markerPath: path.join(folder, '.db-migration.json') };
    fs.writeFileSync(paths.configPath, JSON.stringify(SQLITE));
    guard = await import('../../lib/mcp/stdioGuard.js');
  });

  afterEach(() => {
    fs.rmSync(folder, { recursive: true, force: true });
  });

  const call = { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'list_jobs', arguments: {} } };

  it('lets every message through while no migration runs', async () => {
    const startedOn = guard.shownTarget(SQLITE);

    expect(await guard.guardStdioMessage(call, { startedOn, ...paths })).toBeNull();
  });

  it('answers a tool call with an error while the marker exists, and lets other messages through', async () => {
    const startedOn = guard.shownTarget(SQLITE);
    const { writeMarker } = await import('../../lib/services/storage/migration/marker.js');
    writeMarker(
      { direction: 'to-postgres', target: { client: 'sqlite', path: '/db' }, createdDatabase: false, startedAt: 'x' },
      paths.markerPath,
    );

    expect(await guard.guardStdioMessage(call, { startedOn, ...paths })).toEqual({
      reply: {
        jsonrpc: '2.0',
        id: 7,
        result: {
          content: [{ type: 'text', text: 'Fredy is migrating its database, try again in a few minutes' }],
          isError: true,
        },
      },
    });
    expect(
      await guard.guardStdioMessage({ jsonrpc: '2.0', id: 8, method: 'tools/list' }, { startedOn, ...paths }),
    ).toBeNull();
  });

  it('asks to be restarted once the config names another database', async () => {
    const startedOn = guard.shownTarget(SQLITE);
    fs.writeFileSync(
      paths.configPath,
      JSON.stringify({
        ...SQLITE,
        database: { client: 'postgres', host: 'db.lan', name: 'fredy', user: 'fredy', password: 'x' },
      }),
    );

    expect(await guard.guardStdioMessage(call, { startedOn, ...paths })).toEqual({
      exit: 'Fredy now uses another database. Restart your MCP client.',
    });
  });
});
