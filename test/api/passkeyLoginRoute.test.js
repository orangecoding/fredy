/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import * as hasher from '../../lib/services/security/hash.js';

/**
 * Signing in with a passkey, and what a passkey changes about signing in with the password. The
 * WebAuthn library is replaced, the host and challenge handling around it is the real one.
 */

const ORIGIN = 'https://fredy.example.com';

let state;
let testSession;

/**
 * @returns {Promise<import('fastify').FastifyInstance>}
 */
async function buildApp() {
  vi.resetModules();
  vi.doMock('@simplewebauthn/server', () => ({
    generateAuthenticationOptions: vi.fn(async () => ({ challenge: 'ch-1' })),
    verifyAuthenticationResponse: vi.fn(async ({ expectedChallenge }) => ({
      verified: expectedChallenge === 'ch-1' && state.assertionValid,
      authenticationInfo: { newCounter: 5 },
    })),
  }));
  vi.doMock('../../lib/services/storage/userStorage.js', () => ({
    getUser: (id) => state.users.find((u) => u.id === id) ?? null,
    getUserWithSecretsForLogin: (username) => state.users.find((u) => u.username === username) ?? null,
    setLastLoginToNow: ({ userId }) => state.lastLogin.push(userId),
    updatePasswordHash: vi.fn(),
    upsertUser: vi.fn(async () => {}),
  }));
  vi.doMock('../../lib/services/storage/passkeyStorage.js', () => ({
    getPasskeyByCredentialId: (id) => state.passkeys.find((p) => p.credentialId === id) ?? null,
    getPasskeyOfUser: (userId) => state.passkeys.find((p) => p.userId === userId) ?? null,
    isPasswordLocked: (userId) => state.passkeys.some((p) => p.userId === userId && p.locksPassword),
    markPasskeyUsed: (id, counter) => state.used.push([id, counter]),
    removePasskey: (userId) => state.removed.push(userId),
  }));
  vi.doMock('../../lib/services/storage/settingsStorage.js', () => ({ getSettings: async () => ({}) }));
  vi.doMock('../../lib/services/tracking/Tracker.js', () => ({ trackDemoAccessed: vi.fn(), trackPoi: vi.fn() }));
  vi.doMock('../../lib/services/tour/tourService.js', () => ({ cancelTourOnLogout: vi.fn() }));
  vi.doMock('../../lib/services/logger.js', () => ({
    default: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), warnConsoleOnly: vi.fn() },
  }));

  const loginPlugin = (await import('../../lib/api/routes/loginRoute.js')).default;
  const app = Fastify();
  app.addHook('onRequest', async (request) => {
    request.session = testSession;
  });
  await app.register(loginPlugin);
  await app.ready();
  return app;
}

const post = (app, url, payload = {}, origin = ORIGIN) =>
  app.inject({ method: 'POST', url, payload, headers: origin ? { origin } : {} });

beforeEach(async () => {
  state = {
    users: [{ id: 'user-1', username: 'kim', isAdmin: false, password: await hasher.hash('right') }],
    passkeys: [
      {
        userId: 'user-1',
        credentialId: 'cred-1',
        publicKey: new Uint8Array([1]),
        counter: 4,
        transports: [],
        rpId: 'fredy.example.com',
        locksPassword: false,
      },
    ],
    assertionValid: true,
    lastLogin: [],
    used: [],
    removed: [],
  };
  testSession = { cookie: {}, regenerate: vi.fn(async () => {}) };
});

describe('POST /passkey/options', () => {
  it('hands out a challenge for this host and keeps it in the session', async () => {
    const app = await buildApp();
    const res = await post(app, '/passkey/options');
    expect(res.statusCode).toBe(200);
    expect(res.json().challenge).toBe('ch-1');
    expect(testSession.passkeyChallenge).toMatchObject({ purpose: 'login', challenge: 'ch-1' });
    await app.close();
  });

  it('refuses plain http on a LAN address, where browsers offer no passkeys', async () => {
    const app = await buildApp();
    const res = await post(app, '/passkey/options', {}, 'http://192.168.1.5:9998');
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ code: 'insecure-origin' });
    await app.close();
  });
});

describe('POST /passkey', () => {
  it('signs the owner of the passkey in', async () => {
    const app = await buildApp();
    await post(app, '/passkey/options');
    const res = await post(app, '/passkey', { response: { id: 'cred-1' } });
    expect(res.statusCode).toBe(200);
    expect(testSession.regenerate).toHaveBeenCalled();
    expect(testSession.currentUser).toBe('user-1');
    expect(state.used).toEqual([['cred-1', 5]]);
    expect(state.lastLogin).toEqual(['user-1']);
    await app.close();
  });

  it('refuses a passkey Fredy does not know', async () => {
    const app = await buildApp();
    await post(app, '/passkey/options');
    const res = await post(app, '/passkey', { response: { id: 'cred-x' } });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ code: 'passkey-unknown' });
    expect(testSession.currentUser).toBeUndefined();
    await app.close();
  });

  it('names the host a passkey belongs to when it is used on another', async () => {
    state.passkeys[0].rpId = 'fredy.lan.example.com';
    const app = await buildApp();
    await post(app, '/passkey/options');
    const res = await post(app, '/passkey', { response: { id: 'cred-1' } });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ code: 'passkey-wrong-host', host: 'fredy.lan.example.com' });
    expect(testSession.currentUser).toBeUndefined();
    await app.close();
  });

  it('refuses an answer without a challenge handed out first', async () => {
    const app = await buildApp();
    const res = await post(app, '/passkey', { response: { id: 'cred-1' } });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ code: 'passkey-failed' });
    expect(testSession.currentUser).toBeUndefined();
    await app.close();
  });

  it('uses a challenge once', async () => {
    const app = await buildApp();
    await post(app, '/passkey/options');
    state.assertionValid = false;
    expect((await post(app, '/passkey', { response: { id: 'cred-1' } })).statusCode).toBe(401);
    state.assertionValid = true;
    const res = await post(app, '/passkey', { response: { id: 'cred-1' } });
    expect(res.json()).toEqual({ code: 'passkey-failed' });
    await app.close();
  });

  it('refuses an insecure origin', async () => {
    const app = await buildApp();
    const res = await post(app, '/passkey', { response: { id: 'cred-1' } }, 'http://fredy.lan:9998');
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ code: 'insecure-origin' });
    await app.close();
  });

  it('refuses a body without a response', async () => {
    const app = await buildApp();
    await post(app, '/passkey/options');
    const res = await post(app, '/passkey', {});
    expect(res.statusCode).toBe(401);
    await app.close();
  });
});

describe('POST / on an account that signs in with its passkey only', () => {
  beforeEach(() => {
    state.passkeys[0].locksPassword = true;
  });

  // With the host the passkey works on: on another address (a LAN IP, plain http) there is no
  // passkey button, and "use your passkey" alone would leave the owner nowhere to go.
  it('answers the right password with passkey-only and the host of the passkey, and starts no session', async () => {
    const app = await buildApp();
    const res = await post(app, '/', { username: 'kim', password: 'right' });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ code: 'passkey-only', host: 'fredy.example.com' });
    expect(testSession.regenerate).not.toHaveBeenCalled();
    expect(testSession.currentUser).toBeUndefined();
    await app.close();
  });

  it('answers a wrong password exactly as on any other account', async () => {
    const app = await buildApp();
    const locked = await post(app, '/', { username: 'kim', password: 'wrong' });
    state.passkeys[0].locksPassword = false;
    const open = await post(app, '/', { username: 'kim', password: 'wrong' });
    expect(locked.statusCode).toBe(401);
    expect(locked.body).toBe(open.body);
    await app.close();
  });

  it('still signs in with the password once the lock is off', async () => {
    state.passkeys[0].locksPassword = false;
    const app = await buildApp();
    const res = await post(app, '/', { username: 'kim', password: 'right' });
    expect(res.statusCode).toBe(200);
    expect(testSession.currentUser).toBe('user-1');
    await app.close();
  });
});
