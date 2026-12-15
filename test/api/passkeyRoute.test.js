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

/**
 * A user managing their own passkey under Settings > Sign-in, against a real database. The
 * WebAuthn library is replaced: it answers "valid" when the challenge is the one handed out and
 * the test says the browser's answer holds.
 */

let db;
let state;

vi.mock('../../lib/services/storage/settingsStorage.js', () => ({
  getSettings: vi.fn(async () => ({ demoMode: state.demoMode })),
}));
vi.mock('../../lib/services/tracking/Tracker.js', () => ({
  trackPoi: vi.fn(async (poi) => state.tracked.push(poi)),
}));
vi.mock('@simplewebauthn/server', () => ({
  generateRegistrationOptions: vi.fn(async () => ({ challenge: 'reg-ch' })),
  verifyRegistrationResponse: vi.fn(async ({ expectedChallenge }) =>
    expectedChallenge === 'reg-ch' && state.browserAnswerValid
      ? {
          verified: true,
          registrationInfo: {
            credential: { id: 'cred-1', publicKey: new Uint8Array([7]), counter: 0, transports: ['internal'] },
          },
        }
      : { verified: false },
  ),
  generateAuthenticationOptions: vi.fn(async () => ({ challenge: 'conf-ch' })),
  verifyAuthenticationResponse: vi.fn(async ({ expectedChallenge }) => ({
    verified: expectedChallenge === 'conf-ch' && state.browserAnswerValid,
    authenticationInfo: { newCounter: 1 },
  })),
}));

const passkeyStorage = await import('../../lib/services/storage/passkeyStorage.js');

const ORIGIN = 'https://fredy.example.com';

/**
 * @param {{admin?: boolean}} [options]
 * @returns {Promise<{app: import('fastify').FastifyInstance, session: Object}>}
 */
async function buildApp({ admin = false } = {}) {
  // Fresh per test: the limit on guessing the current password lives at module scope.
  vi.resetModules();
  // The reset modules hold a fresh database facade, which has to be pointed at this test's database.
  await (await import('../helpers/testDb.js')).facadeOver(db);
  const passkeyPlugin = (await import('../../lib/api/routes/passkeyRoute.js')).default;
  const session = { currentUser: 'alice', sessionId: 's-own' };
  const app = Fastify();
  app.addHook('preHandler', async (request) => {
    request.session = session;
    request.currentUser = { id: 'alice', isAdmin: admin };
  });
  await app.register(passkeyPlugin, { prefix: '/api/user/passkey' });
  await app.ready();
  return { app, session };
}

/**
 * @param {import('fastify').FastifyInstance} app
 * @param {string} method
 * @param {string} path
 * @param {Object} [payload]
 * @param {string} [origin]
 */
const call = (app, method, path, payload = {}, origin = ORIGIN) =>
  app.inject({ method, url: `/api/user/passkey${path}`, payload, headers: origin ? { origin } : {} });

const sessionIds = () =>
  db
    .prepare(`SELECT sid FROM sessions ORDER BY sid`)
    .all()
    .map((row) => row.sid);

const storedHash = () => db.prepare(`SELECT password FROM users WHERE id = 'alice'`).get().password;

/** Give alice a passkey created on `rpId`, optionally with password sign-in locked. */
const givePasskey = async ({ rpId = 'fredy.example.com', locked = false } = {}) => {
  await passkeyStorage.savePasskey('alice', {
    credentialId: 'cred-1',
    publicKey: new Uint8Array([7]),
    counter: 0,
    transports: ['internal'],
    rpId,
  });
  if (locked) await passkeyStorage.setPasswordLock('alice', true);
};

/** Ask for a confirmation challenge and answer it, then call the action with that answer. */
const confirmed = async (app, method, path, payload = {}) => {
  await call(app, 'POST', '/confirmation/options');
  return call(app, method, path, { ...payload, response: { id: 'cred-1' } });
};

beforeEach(async () => {
  state = { demoMode: false, browserAnswerValid: true, tracked: [] };
  db = new Database(':memory:');
  await facadeOver(db);
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL, password TEXT NOT NULL,
      last_login INTEGER, is_admin INTEGER NOT NULL DEFAULT 0, mcp_token TEXT
    );
    CREATE TABLE jobs (id TEXT PRIMARY KEY, user_id TEXT);
    CREATE TABLE sessions (sid TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', user_id TEXT);
    INSERT INTO sessions (sid, user_id) VALUES ('s-own', 'alice'), ('s-phone', 'alice'), ('s-bob', 'bob');
  `);
  db.prepare(`INSERT INTO users (id, username, password) VALUES ('alice', 'alice', ?), ('bob', 'bob', ?)`).run(
    await hasher.hash('right'),
    await hasher.hash('bobs'),
  );
  createPasskeyTable(db);
});

afterEach(() => db.close());

describe('GET /', () => {
  it('reports no passkey and an open password sign-in', async () => {
    const { app } = await buildApp();
    const res = await call(app, 'GET', '/');
    expect(res.json()).toEqual({
      passkey: null,
      passwordLocked: false,
      userHandle: Buffer.from('alice').toString('base64url'),
    });
    await app.close();
  });

  it('reports the host the passkey works on and its id, without its key', async () => {
    await givePasskey({ locked: true });
    const { app } = await buildApp();
    const body = (await call(app, 'GET', '/')).json();
    expect(body.passwordLocked).toBe(true);
    expect(body.passkey).toEqual({
      rpId: 'fredy.example.com',
      credentialId: 'cred-1',
      createdAt: expect.any(Number),
      lastUsedAt: null,
    });
    await app.close();
  });

  // The page tells the password manager which passkeys of this account still count, by the user
  // handle the passkey was created with.
  it('names the user handle the passkey was created with', async () => {
    const { app } = await buildApp();
    expect((await call(app, 'GET', '/')).json().userHandle).toBe(Buffer.from('alice').toString('base64url'));
    await app.close();
  });
});

describe('creating the passkey', () => {
  it('needs the current password', async () => {
    const { app, session } = await buildApp();
    const wrong = await call(app, 'POST', '/registration/options', { password: 'wrong' });
    expect(wrong.statusCode).toBe(403);
    expect(wrong.json()).toEqual({ code: 'wrong-password' });
    expect(session.passkeyChallenge ?? null).toBeNull();

    const right = await call(app, 'POST', '/registration/options', { password: 'right' });
    expect(right.statusCode).toBe(200);
    expect(right.json().challenge).toBe('reg-ch');
    expect(session.passkeyChallenge).toMatchObject({ purpose: 'register' });
    await app.close();
  });

  it('limits guessing the current password', async () => {
    const { app } = await buildApp();
    for (let attempt = 0; attempt < 5; attempt++) {
      expect((await call(app, 'POST', '/registration/options', { password: 'wrong' })).statusCode).toBe(403);
    }
    expect((await call(app, 'POST', '/registration/options', { password: 'right' })).statusCode).toBe(429);
    await app.close();
  });

  it('stores it with its host and ends the other sessions', async () => {
    const { app } = await buildApp();
    await call(app, 'POST', '/registration/options', { password: 'right' });
    const res = await call(app, 'POST', '/registration', { response: { id: 'cred-1' } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ passkey: { rpId: 'fredy.example.com' }, passwordLocked: false });
    expect((await passkeyStorage.getPasskeyOfUser('alice')).credentialId).toBe('cred-1');
    expect(sessionIds()).toEqual(['s-bob', 's-own']);
    await app.close();
  });

  it('refuses an answer without the password step before it', async () => {
    const { app } = await buildApp();
    const res = await call(app, 'POST', '/registration', { response: { id: 'cred-1' } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ code: 'passkey-failed' });
    expect(await passkeyStorage.getPasskeyOfUser('alice')).toBeNull();
    await app.close();
  });

  it('refuses an answer the library does not accept', async () => {
    const { app } = await buildApp();
    await call(app, 'POST', '/registration/options', { password: 'right' });
    state.browserAnswerValid = false;
    const res = await call(app, 'POST', '/registration', { response: { id: 'cred-1' } });
    expect(res.json()).toEqual({ code: 'passkey-failed' });
    expect(sessionIds()).toContain('s-phone');
    await app.close();
  });

  it('refuses a second passkey', async () => {
    await givePasskey();
    const { app } = await buildApp();
    const res = await call(app, 'POST', '/registration/options', { password: 'right' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ code: 'passkey-exists' });
    await app.close();
  });

  it('refuses plain http', async () => {
    const { app } = await buildApp();
    const res = await call(app, 'POST', '/registration/options', { password: 'right' }, 'http://192.168.1.5:9998');
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ code: 'insecure-origin' });
    await app.close();
  });
});

// 403, never 401, for a refused confirmation: the app reads any 401 as "your session is gone" and
// signs the user out, which a cancelled passkey prompt must not do.
describe('locking password sign-in', () => {
  it('needs a passkey confirmation', async () => {
    await givePasskey();
    const { app } = await buildApp();
    const unconfirmed = await call(app, 'POST', '/lock', { locked: true, response: { id: 'cred-1' } });
    expect(unconfirmed.statusCode).toBe(403);
    expect(unconfirmed.json()).toEqual({ code: 'passkey-failed' });

    state.browserAnswerValid = false;
    expect((await confirmed(app, 'POST', '/lock', { locked: true })).statusCode).toBe(403);
    expect(await passkeyStorage.isPasswordLocked('alice')).toBe(false);

    state.browserAnswerValid = true;
    const res = await confirmed(app, 'POST', '/lock', { locked: true });
    expect(res.statusCode).toBe(200);
    expect(res.json().passwordLocked).toBe(true);
    expect(await passkeyStorage.isPasswordLocked('alice')).toBe(true);
    await app.close();
  });

  it('unlocks the same way', async () => {
    await givePasskey({ locked: true });
    const { app } = await buildApp();
    const res = await confirmed(app, 'POST', '/lock', { locked: false });
    expect(res.json().passwordLocked).toBe(false);
    await app.close();
  });

  it('names the host when the passkey belongs to another one', async () => {
    await givePasskey({ rpId: 'fredy.home.example.com' });
    const { app } = await buildApp();
    const res = await confirmed(app, 'POST', '/lock', { locked: true });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ code: 'passkey-wrong-host', host: 'fredy.home.example.com' });
    expect(await passkeyStorage.isPasswordLocked('alice')).toBe(false);
    await app.close();
  });

  it('has nothing to confirm without a passkey', async () => {
    const { app } = await buildApp();
    const res = await call(app, 'POST', '/confirmation/options');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ code: 'no-passkey' });
    await app.close();
  });

  it('wants to know which way', async () => {
    await givePasskey();
    const { app } = await buildApp();
    const res = await confirmed(app, 'POST', '/lock', { locked: 'yes' });
    expect(res.statusCode).toBe(400);
    await app.close();
  });
});

describe('removing the passkey', () => {
  it('needs a passkey confirmation, and no password while sign-in with it is open', async () => {
    await givePasskey();
    const hashBefore = storedHash();
    const { app } = await buildApp();
    expect((await call(app, 'DELETE', '/', { response: { id: 'cred-1' } })).statusCode).toBe(403);

    const res = await confirmed(app, 'DELETE', '/');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      passkey: null,
      passwordLocked: false,
      userHandle: Buffer.from('alice').toString('base64url'),
    });
    expect(storedHash()).toBe(hashBefore);
    await app.close();
  });

  // A passkey is removed because its device is gone. Whoever has the device may have signed in
  // with it, and must be out with it, as when an administrator removes the passkey.
  it('ends the other sessions, also while sign-in with the password is open', async () => {
    await givePasskey();
    const { app } = await buildApp();
    expect((await confirmed(app, 'DELETE', '/')).statusCode).toBe(200);
    expect(sessionIds()).toEqual(['s-bob', 's-own']);
    await app.close();
  });

  it('needs a new password while password sign-in is locked', async () => {
    await givePasskey({ locked: true });
    const { app } = await buildApp();

    const missing = await confirmed(app, 'DELETE', '/');
    expect(missing.statusCode).toBe(400);
    expect(missing.json()).toEqual({ code: 'password-required' });

    const mismatch = await confirmed(app, 'DELETE', '/', { password: 'n3w', password2: 'n3w!' });
    expect(mismatch.statusCode).toBe(400);
    expect(mismatch.json()).toEqual({ code: 'password-mismatch' });
    expect(await passkeyStorage.getPasskeyOfUser('alice')).not.toBeNull();

    const res = await confirmed(app, 'DELETE', '/', { password: 'n3w', password2: 'n3w' });
    expect(res.statusCode).toBe(200);
    expect(await passkeyStorage.getPasskeyOfUser('alice')).toBeNull();
    expect(await hasher.verify('n3w', storedHash())).toBe(true);
    expect(sessionIds()).toEqual(['s-bob', 's-own']);
    await app.close();
  });
});

// What the maintainer wants to learn: how many set up a passkey, how many then trust it enough to
// switch the password off, and how many go back to the password.
describe('tracking', () => {
  it('counts a created passkey, and not a refused one', async () => {
    const { app } = await buildApp();
    state.browserAnswerValid = false;
    await call(app, 'POST', '/registration/options', { password: 'right' });
    await call(app, 'POST', '/registration', { response: { id: 'cred-1' } });
    expect(state.tracked).toEqual([]);

    state.browserAnswerValid = true;
    await call(app, 'POST', '/registration/options', { password: 'right' });
    await call(app, 'POST', '/registration', { response: { id: 'cred-1' } });
    expect(state.tracked).toEqual(['PASSKEY_CREATED']);
    await app.close();
  });

  it('counts password sign-in switched off and on again, on the change only', async () => {
    await givePasskey();
    const { app } = await buildApp();
    await confirmed(app, 'POST', '/lock', { locked: false });
    expect(state.tracked).toEqual([]);

    await confirmed(app, 'POST', '/lock', { locked: true });
    await confirmed(app, 'POST', '/lock', { locked: true });
    expect(state.tracked).toEqual(['PASSWORD_SIGN_IN_DISABLED']);

    await confirmed(app, 'POST', '/lock', { locked: false });
    expect(state.tracked).toEqual(['PASSWORD_SIGN_IN_DISABLED', 'PASSWORD_SIGN_IN_ENABLED']);
    await app.close();
  });

  it('counts removing the passkey of an account without password sign-in as going back to it', async () => {
    await givePasskey({ locked: true });
    const { app } = await buildApp();
    await confirmed(app, 'DELETE', '/', { password: 'n3w', password2: 'n3w' });
    expect(state.tracked).toEqual(['PASSWORD_SIGN_IN_ENABLED']);
    await app.close();
  });

  it('does not count removing a passkey while the password still worked', async () => {
    await givePasskey();
    const { app } = await buildApp();
    await confirmed(app, 'DELETE', '/');
    expect(state.tracked).toEqual([]);
    await app.close();
  });
});

describe('demo mode', () => {
  it('keeps passkeys away from the shared demo account', async () => {
    state.demoMode = true;
    const { app } = await buildApp();
    expect((await call(app, 'GET', '/')).statusCode).toBe(403);
    await app.close();
  });

  it('leaves them to the admin', async () => {
    state.demoMode = true;
    const { app } = await buildApp({ admin: true });
    expect((await call(app, 'GET', '/')).statusCode).toBe(200);
    await app.close();
  });
});
