/*
 * Copyright (c) 2027 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';

const state = { allowed: false };
let app;
let routes;

async function buildApp() {
  const loginPlugin = (await import('../../lib/api/routes/loginRoute.js')).default;
  app = Fastify();
  app.addHook('onRequest', async (request) => {
    request.session = { cookie: {}, regenerate: vi.fn(async () => {}) };
  });
  await app.register(loginPlugin, { prefix: '/api/login' });
  await app.ready();
  return app;
}

beforeEach(async () => {
  vi.resetModules();
  state.allowed = false;
  vi.doMock('../../lib/services/security/oidc.js', () => ({ localLoginAllowed: async () => state.allowed }));
  vi.doMock('../../lib/services/storage/userStorage.js', () => ({
    getUser: vi.fn(async () => null),
    getUsers: vi.fn(async () => []),
    getUserWithSecretsForLogin: vi.fn(async () => null),
    setLastLoginToNow: vi.fn(),
    updatePasswordHash: vi.fn(),
    upsertUser: vi.fn(),
  }));
  vi.doMock('../../lib/services/storage/passkeyStorage.js', () => ({
    getPasskeyByCredentialId: vi.fn(),
    getPasskeyOfUser: vi.fn(),
    isPasswordLocked: vi.fn(),
    markPasskeyUsed: vi.fn(),
    removePasskey: vi.fn(),
  }));
  vi.doMock('../../lib/services/security/passkeys.js', () => ({
    issueChallenge: vi.fn(),
    relyingPartyOf: vi.fn(),
    takeChallenge: vi.fn(),
    verifyAssertion: vi.fn(),
  }));
  vi.doMock('../../lib/services/storage/settingsStorage.js', () => ({
    getSettings: vi.fn(async () => ({ demoMode: false })),
  }));
  vi.doMock('../../lib/services/tracking/Tracker.js', () => ({ trackDemoAccessed: vi.fn(), trackPoi: vi.fn() }));
  vi.doMock('../../lib/services/tour/tourService.js', () => ({ cancelTourOnLogout: vi.fn() }));
  vi.doMock('../../lib/services/security/passwordResetCode.js', () => ({
    clearResetCode: vi.fn(),
    issueResetCode: vi.fn(() => ({ code: null, expiresAt: Date.now() + 180_000, exhausted: false })),
    matchesResetCode: vi.fn(),
  }));
  vi.doMock('../../lib/services/logger.js', () => ({
    default: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), warnConsoleOnly: vi.fn() },
  }));
  routes = await buildApp();
});

afterEach(async () => {
  await app?.close();
  app = null;
});

describe('global local-login lockout', () => {
  it('refuses password and passkey authentication while local login is disabled', async () => {
    const password = await routes.inject({
      method: 'POST',
      url: '/api/login',
      payload: { username: 'alice', password: 'pw' },
    });
    const passkeyOptions = await routes.inject({ method: 'POST', url: '/api/login/passkey/options', payload: {} });
    const passkey = await routes.inject({ method: 'POST', url: '/api/login/passkey', payload: {} });

    expect(password.statusCode).toBe(403);
    expect(password.json()).toEqual({ code: 'local-login-disabled' });
    expect(passkeyOptions.statusCode).toBe(403);
    expect(passkeyOptions.json()).toEqual({ code: 'local-login-disabled' });
    expect(passkey.statusCode).toBe(403);
    expect(passkey.json()).toEqual({ code: 'local-login-disabled' });
  });

  it('allows the break-glass override and leaves password-reset codes available', async () => {
    state.allowed = true;
    const password = await routes.inject({
      method: 'POST',
      url: '/api/login',
      payload: { username: 'missing', password: 'pw' },
    });
    const resetCode = await routes.inject({
      method: 'POST',
      url: '/api/login/reset-code',
      payload: { username: 'alice' },
    });

    expect(password.statusCode).toBe(401);
    expect(resetCode.statusCode).toBe(200);
  });
});
