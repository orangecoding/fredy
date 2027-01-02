/*
 * Copyright (c) 2027 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, vi } from 'vitest';

/**
 * A full global settings row set, as `getSettings()` would compile it: operator configuration,
 * the two flags the whole UI needs, and the session signing secret that must never leave the
 * process.
 */
const STORED_SETTINGS = {
  demoMode: false,
  analyticsEnabled: true,
  interval: 60,
  port: 9998,
  baseUrl: 'https://fredy.example',
  sessionTTL: 4,
  sqlitepath: '/db',
  proxyUrl: 'http://user:hunter2@proxy.example:8080',
  browserCdpUrl: 'http://browser.example:9222/?token=secret-cdp-token',
  oidcClientSecret: 'oidc-client-secret',
  workingHours: { from: '08:00', to: '20:00' },
  session_secret: 'super-secret-signing-key',
  proxyAuthSecret: 'shared-with-the-proxy',
  web_push_vapid: { publicKey: 'public-vapid-key', privateKey: 'private-vapid-key' },
  databaseChoiceMade: true,
  databaseLastMigration: { at: '2026-12-15T20:00:00.000Z', direction: 'to-postgres', rows: 12, removed: [] },
};

const settingsRows = Object.entries(STORED_SETTINGS).map(([name, value]) => ({
  name,
  value: JSON.stringify(value),
}));

vi.mock('../../lib/services/storage/db.js', () => ({
  default: { query: async () => settingsRows, execute: async () => ({ changes: 1, rows: [] }) },
}));
vi.mock('../../lib/utils.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readConfigFromStorage: async () => ({
    sqlitepath: '/db',
    baseUrl: 'https://from-config.example',
    allowLocalLoginOverride: true,
    database: { client: 'postgres', host: 'db.lan', name: 'fredy', user: 'fredy', password: 'pg-secret-pw' },
  }),
}));

const { getSettings, getPublicSettings, getConfigFileSettingNames } =
  await import('../../lib/services/storage/settingsStorage.js');

describe('settings exposure', () => {
  describe('getPublicSettings', () => {
    it('drops the session, proxy-auth and OIDC client secrets', async () => {
      const published = await getPublicSettings();
      expect(published).not.toHaveProperty('session_secret');
      expect(published).not.toHaveProperty('proxyAuthSecret');
      expect(published).not.toHaveProperty('oidcClientSecret');
    });

    it('drops the VAPID key pair, whose private half signs every push', async () => {
      const published = await getPublicSettings();
      expect(published).not.toHaveProperty('web_push_vapid');
    });

    it('keeps every non-secret setting', async () => {
      const published = await getPublicSettings();
      for (const name of Object.keys(STORED_SETTINGS)) {
        if (
          [
            'baseUrl',
            'session_secret',
            'proxyAuthSecret',
            'oidcClientSecret',
            'web_push_vapid',
            'databaseChoiceMade',
            'databaseLastMigration',
          ].includes(name)
        ) {
          continue;
        }
        expect(published[name]).toEqual(STORED_SETTINGS[name]);
      }
    });

    // Bookkeeping of the database choice and the last migration; the Database page reads the latter itself.
    it('drops the settings that only keep track of the database', async () => {
      const published = await getPublicSettings();
      expect(published).not.toHaveProperty('allowLocalLoginOverride');
      expect(published).not.toHaveProperty('databaseChoiceMade');
      expect(published).not.toHaveProperty('databaseLastMigration');
    });

    it('leaves getSettings untouched, so server-side callers still see the secret', async () => {
      const internal = await getSettings();
      expect(internal.session_secret).toBe('super-secret-signing-key');
    });

    it('lets explicit config-file values win while database-only settings remain available', async () => {
      const settings = await getSettings();

      expect(settings.baseUrl).toBe('https://from-config.example');
      expect(settings.port).toBe(STORED_SETTINGS.port);
      expect(getConfigFileSettingNames()).toEqual(['baseUrl', 'allowLocalLoginOverride']);
    });

    // The settings travel far: the admin settings answer, the debug bundle. The database block of
    // conf/config.json holds the PostgreSQL password and is read where it is needed instead.
    it('never takes the database block of the config in', async () => {
      const internal = await getSettings();
      expect(internal).not.toHaveProperty('database');
      expect(JSON.stringify(internal)).not.toContain('pg-secret-pw');
      expect(JSON.stringify(await getPublicSettings())).not.toContain('pg-secret-pw');
    });

    it('returns a copy, so a caller cannot mutate the settings cache', async () => {
      const published = await getPublicSettings();
      published.demoMode = 'tampered';
      expect((await getSettings()).demoMode).toBe(false);
    });
  });

  describe('GET /api/admin/generalSettings', () => {
    /**
     * Register the route plugin against a tiny fastify double and return the GET handler.
     * @param {boolean} isAdmin - What the security layer should report for the request.
     * @returns {Promise<(request: any) => Promise<Record<string, any>>>}
     */
    async function loadGetHandler(isAdmin) {
      vi.resetModules();
      vi.doMock('../../lib/services/storage/db.js', () => ({
        default: { query: async () => settingsRows, execute: async () => ({ changes: 1, rows: [] }) },
      }));
      vi.doMock('../../lib/utils.js', async (importOriginal) => ({
        ...(await importOriginal()),
        readConfigFromStorage: async () => ({ sqlitepath: '/db', baseUrl: 'https://from-config.example' }),
      }));
      vi.doMock('../../lib/api/security.js', () => ({ isAdmin: () => isAdmin }));
      vi.doMock('../../lib/services/tracking/Tracker.js', () => ({ trackPoi: vi.fn() }));

      const plugin = (await import('../../lib/api/routes/generalSettingsRoute.js')).default;
      const routes = {};
      await plugin({ get: (path, handler) => (routes[`GET ${path}`] = handler), post: () => {} });
      return routes['GET /'];
    }

    it('never returns the session secret or the proxy-auth secret, not even to an admin', async () => {
      const handler = await loadGetHandler(true);
      const payload = await handler({});
      expect(payload).not.toHaveProperty('session_secret');
      expect(payload).not.toHaveProperty('proxyAuthSecret');
    });

    it('gives an admin the operator configuration', async () => {
      const handler = await loadGetHandler(true);
      const payload = await handler({});
      expect(payload.proxyUrl).toBe(STORED_SETTINGS.proxyUrl);
      expect(payload.browserCdpUrl).toBe(STORED_SETTINGS.browserCdpUrl);
      expect(payload.sqlitepath).toBe('/db');
      expect(payload.baseUrl).toBe('https://from-config.example');
      expect(payload.configFileSettings).toEqual(['baseUrl']);
      expect(payload.sessionTTL).toBe(4);
    });

    it('withholds operator configuration from a non-admin', async () => {
      const handler = await loadGetHandler(false);
      const payload = await handler({});
      for (const secret of [
        'proxyUrl',
        'browserCdpUrl',
        'sqlitepath',
        'sessionTTL',
        'port',
        'baseUrl',
        'session_secret',
      ]) {
        expect(payload).not.toHaveProperty(secret);
      }
    });

    it('still gives a non-admin the flags the app needs to boot', async () => {
      const handler = await loadGetHandler(false);
      const payload = await handler({});
      // App.jsx gates the demo banner and the tracking consent modal on these two; the dashboard
      // renders the interval. Anything less and the UI breaks for regular users.
      expect(payload).toEqual({ demoMode: false, analyticsEnabled: true, interval: 60 });
    });
  });
});
