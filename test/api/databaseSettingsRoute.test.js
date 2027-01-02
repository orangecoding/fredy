/*
 * Copyright (c) 2027 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, vi } from 'vitest';

const root = (await import('node:path')).resolve('.');
const PASSWORD = 'pg-secret-pw';

let upserted;
let configWrites;

/**
 * Register the settings plugin against a fastify double, with conf/config.json pointing at
 * PostgreSQL, and return its handlers.
 *
 * @returns {Promise<Record<string, (request: any, reply: any) => Promise<any>>>}
 */
async function loadRoutes() {
  upserted = [];
  configWrites = [];
  vi.resetModules();
  vi.doMock(root + '/lib/services/storage/settingsStorage.js', () => ({
    getConfigFileSettingNames: () => [],
    getSettings: async () => ({ demoMode: false }),
    getPublicSettings: async () => ({ sqlitepath: '/db', port: 9998 }),
    upsertSettings: (settings) => upserted.push(settings),
  }));
  vi.doMock(root + '/lib/api/security.js', () => ({ isAdmin: () => true }));
  vi.doMock(root + '/lib/services/tracking/Tracker.js', () => ({ trackPoi: vi.fn() }));
  vi.doMock(root + '/lib/services/storage/userStorage.js', () => ({ ensureDemoUserExists: vi.fn() }));
  const utils = await vi.importActual(root + '/lib/utils.js');
  vi.doMock(root + '/lib/utils.js', () => ({
    ...utils,
    updateConfigOnDisk: (changes) => configWrites.push(changes),
    readConfigFromStorage: async () => ({
      sqlitepath: '/db',
      database: { client: 'postgres', host: 'db.lan', name: 'fredy', user: 'fredy', password: PASSWORD },
    }),
  }));

  const plugin = (await import(root + '/lib/api/routes/generalSettingsRoute.js')).default;
  const routes = {};
  await plugin({
    get: (path, handler) => (routes[`GET ${path}`] = handler),
    post: (path, handler) => (routes[`POST ${path}`] = handler),
  });
  return routes;
}

/** A reply double that records what the handler answered. */
function replyDouble() {
  const recorded = { status: 200, payload: undefined };
  return {
    recorded,
    code(status) {
      recorded.status = status;
      return this;
    },
    send(payload) {
      recorded.payload = payload;
      return this;
    },
  };
}

/**
 * Where the database lives is set in conf/config.json, by the database assistant or by hand, never
 * by the general settings form: a wrong folder there pointed Fredy at an empty database, and the
 * database block holds the PostgreSQL password.
 */
describe('general settings and the database', () => {
  it('leaves the database folder and the database block alone on save', async () => {
    const routes = await loadRoutes();
    const reply = replyDouble();

    await routes['POST /'](
      { body: { sqlitepath: '/elsewhere', database: { client: 'postgres', host: 'evil' }, port: 9998 } },
      reply,
    );

    expect(reply.recorded.status).toBe(200);
    expect(configWrites).toEqual([]);
    expect(upserted).toEqual([{ port: 9998 }]);
  });

  it('describes the database to an admin without its password', async () => {
    const routes = await loadRoutes();

    const body = await routes['GET /']({});

    expect(body.database).toEqual({
      client: 'postgres',
      host: 'db.lan',
      port: 5432,
      name: 'fredy',
      user: 'fredy',
      sslmode: 'require',
      passwordSet: true,
      choicePending: false,
    });
    expect(JSON.stringify(body)).not.toContain(PASSWORD);
  });
});
