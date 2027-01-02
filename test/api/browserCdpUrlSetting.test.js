/*
 * Copyright (c) 2027 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, vi } from 'vitest';

const root = (await import('node:path')).resolve('.');

let upserted;

/**
 * Register the settings plugin against a fastify double and return its POST handler.
 *
 * @returns {Promise<(request: any, reply: any) => Promise<any>>}
 */
async function loadPostHandler() {
  upserted = [];
  vi.resetModules();
  vi.doMock(root + '/lib/services/storage/settingsStorage.js', () => ({
    getConfigFileSettingNames: () => [],
    getSettings: async () => ({ demoMode: false }),
    getPublicSettings: async () => ({}),
    upsertSettings: (settings) => upserted.push(settings),
  }));
  vi.doMock(root + '/lib/api/security.js', () => ({ isAdmin: () => true }));
  vi.doMock(root + '/lib/services/tracking/Tracker.js', () => ({ trackPoi: vi.fn() }));
  vi.doMock(root + '/lib/services/storage/userStorage.js', () => ({ ensureDemoUserExists: vi.fn() }));
  const utils = await vi.importActual(root + '/lib/utils.js');
  vi.doMock(root + '/lib/utils.js', () => ({ ...utils, updateConfigOnDisk: vi.fn() }));

  const plugin = (await import(root + '/lib/api/routes/generalSettingsRoute.js')).default;
  const routes = {};
  await plugin({ get: () => {}, post: (path, handler) => (routes[`POST ${path}`] = handler) });
  return routes['POST /'];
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

describe('browserCdpUrl setting', () => {
  async function post(body) {
    const handler = await loadPostHandler();
    const reply = replyDouble();
    await handler({ body }, reply);
    return reply.recorded;
  }

  it.each([
    'http://browser-host:9222',
    'https://browser-host:9222/?token=secret',
    'ws://browser-host:9222/devtools/browser/abc',
    'wss://user:pass@browser-host:9222/devtools/browser/abc',
  ])('stores %s', async (browserCdpUrl) => {
    const result = await post({ browserCdpUrl });

    expect(result.status).toBe(200);
    expect(upserted[0].browserCdpUrl).toBe(browserCdpUrl);
  });

  it('trims the value, since every launch reads it as stored', async () => {
    const result = await post({ browserCdpUrl: '  http://browser-host:9222 \n' });

    expect(result.status).toBe(200);
    expect(upserted[0].browserCdpUrl).toBe('http://browser-host:9222');
  });

  it('accepts an empty value, which turns the remote browser off', async () => {
    const result = await post({ browserCdpUrl: '   ' });

    expect(result.status).toBe(200);
    expect(upserted[0].browserCdpUrl).toBe('');
  });

  it.each([
    ['http URL with user:pass (rejected by fetch)', 'http://user:pass@browser-host:9222', /fetch\(\)/],
    ['https URL with username only', 'https://user@browser-host:9222', /fetch\(\)/],
    ['bare host and port without scheme', 'browser-host:9222', /browserCdpUrl must look like/],
    ['unsupported scheme', 'socks5://browser-host:9222', /browserCdpUrl must look like/],
    ['scheme without a host', 'ws://', /browserCdpUrl must look like/],
    ['text that is no URL', 'my remote browser', /browserCdpUrl must look like/],
  ])('rejects %s', async (_label, browserCdpUrl, pattern) => {
    const result = await post({ browserCdpUrl });

    expect(result.status).toBe(400);
    expect(result.payload.error).toMatch(pattern);
    expect(upserted).toHaveLength(0);
  });

  it('leaves the setting untouched when the request does not mention it', async () => {
    const result = await post({ baseUrl: 'https://fredy.example' });

    expect(result.status).toBe(200);
    expect(upserted[0]).not.toHaveProperty('browserCdpUrl');
  });
});
