/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import Fastify from 'fastify';
import * as hasher from '../../lib/services/security/hash.js';
import { up as createPasskeyTable } from '../../lib/services/storage/migrations/sql/63.user-passkey.js';
import { facadeOver } from '../helpers/testDb.js';

let db;
let state;

vi.mock('../../lib/services/storage/settingsStorage.js', () => ({
  getSettings: vi.fn(async () => ({ demoMode: false })),
}));
vi.mock('../../lib/services/tracking/Tracker.js', () => ({ trackPoi: vi.fn(async () => {}) }));
vi.mock('@simplewebauthn/server', () => ({
  generateAuthenticationOptions: vi.fn(async () => ({ challenge: 'conf-ch' })),
  verifyAuthenticationResponse: vi.fn(async ({ expectedChallenge }) => ({
    verified: expectedChallenge === 'conf-ch' && state.browserAnswerValid,
    authenticationInfo: { newCounter: 1 },
  })),
}));

const ORIGIN = 'https://fredy.example.com';

/** A route that does nothing but ask who is there, next to the passkey routes that hand out challenges. */
async function buildApp() {
  // Fresh per test: the limit on guessing the current password lives at module scope.
  vi.resetModules();
  await (await import('../helpers/testDb.js')).facadeOver(db);
  const { confirmIdentity } = await import('../../lib/services/security/confirmIdentity.js');
  const passkeyPlugin = (await import('../../lib/api/routes/passkeyRoute.js')).default;
  const session = { currentUser: 'alice', sessionId: 's-own' };
  const app = Fastify();
  app.addHook('preHandler', async (request) => {
    request.session = session;
    request.currentUser = { id: 'alice', isAdmin: true };
  });
  await app.register(passkeyPlugin, { prefix: '/api/user/passkey' });
  app.post('/confirm', async (request, reply) => {
    if (!(await confirmIdentity(request, reply))) return reply;
    return { confirmed: true };
  });
  await app.ready();
  return app;
}

const confirm = (app, payload) => app.inject({ method: 'POST', url: '/confirm', payload, headers: { origin: ORIGIN } });

const givePasskey = async ({ locked }) => {
  const passkeyStorage = await import('../../lib/services/storage/passkeyStorage.js');
  await passkeyStorage.savePasskey('alice', {
    credentialId: 'cred-1',
    publicKey: new Uint8Array([7]),
    counter: 0,
    transports: ['internal'],
    rpId: 'fredy.example.com',
  });
  if (locked) await passkeyStorage.setPasswordLock('alice', true);
};

beforeEach(async () => {
  state = { browserAnswerValid: true };
  db = new Database(':memory:');
  await facadeOver(db);
  db.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL, password TEXT NOT NULL,
      last_login INTEGER, is_admin INTEGER NOT NULL DEFAULT 0, mcp_token TEXT
    );
    CREATE TABLE jobs (id TEXT PRIMARY KEY, user_id TEXT);
  `);
  db.prepare(`INSERT INTO users (id, username, password, is_admin) VALUES ('alice', 'alice', ?, 1)`).run(
    await hasher.hash('right'),
  );
  createPasskeyTable(db);
});

afterEach(() => db.close());

describe('confirmIdentity', () => {
  it('takes the current password', async () => {
    const app = await buildApp();

    expect((await confirm(app, { password: 'right' })).json()).toEqual({ confirmed: true });
    const wrong = await confirm(app, { password: 'wrong' });
    expect(wrong.statusCode).toBe(403);
    expect(wrong.json()).toEqual({ code: 'wrong-password' });
    await app.close();
  });

  it('stops guessing after five wrong passwords, the right one included', async () => {
    const app = await buildApp();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await confirm(app, { password: 'wrong' })).statusCode).toBe(403);
    }

    expect((await confirm(app, { password: 'right' })).statusCode).toBe(429);
    await app.close();
  });

  it('shares that limit with creating a passkey', async () => {
    const app = await buildApp();
    for (let attempt = 0; attempt < 5; attempt += 1) await confirm(app, { password: 'wrong' });

    const creating = await app.inject({
      method: 'POST',
      url: '/api/user/passkey/registration/options',
      payload: { password: 'right' },
      headers: { origin: ORIGIN },
    });

    expect(creating.statusCode).toBe(429);
    await app.close();
  });

  it('asks for the passkey once password sign-in is off, and takes it', async () => {
    const app = await buildApp();
    await givePasskey({ locked: true });

    const byPassword = await confirm(app, { password: 'right' });
    await app.inject({ method: 'POST', url: '/api/user/passkey/confirmation/options', headers: { origin: ORIGIN } });
    const byPasskey = await confirm(app, { passkeyResponse: { id: 'cred-1' } });

    expect(byPassword.statusCode).toBe(403);
    expect(byPassword.json()).toEqual({ code: 'passkey-required' });
    expect(byPasskey.json()).toEqual({ confirmed: true });
    await app.close();
  });

  it('refuses a passkey answer without a challenge handed out for it', async () => {
    const app = await buildApp();
    await givePasskey({ locked: false });

    const response = await confirm(app, { passkeyResponse: { id: 'cred-1' } });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ code: 'passkey-failed' });
    await app.close();
  });
});
