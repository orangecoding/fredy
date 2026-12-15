/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { up } from '../../lib/services/storage/migrations/sql/63.user-passkey.js';
import { createTestDb } from '../helpers/testDb.js';

let db;

const {
  getPasskeyByCredentialId,
  getPasskeyOfUser,
  isPasswordLocked,
  markPasskeyUsed,
  removePasskey,
  savePasskey,
  setPasswordLock,
} = await import('../../lib/services/storage/passkeyStorage.js');
const { endSessionsOfUser, getUser, getUsers } = await import('../../lib/services/storage/userStorage.js');

const KEY = new Uint8Array([1, 2, 3, 250, 255]);

/**
 * @param {string} credentialId
 * @returns {{credentialId: string, publicKey: Uint8Array, counter: number, transports: string[], rpId: string}}
 */
const passkey = (credentialId = 'cred-1') => ({
  credentialId,
  publicKey: KEY,
  counter: 0,
  transports: ['internal', 'hybrid'],
  rpId: 'fredy.example.com',
});

beforeEach(async () => {
  db = await createTestDb();
  await db.execute(
    `INSERT INTO users (id, username, password) VALUES ('u1', 'kim', ''), ('u2', 'lea', ''), ('u3', 'max', '')`,
  );
});

describe('migration 63 - user passkey', () => {
  it.skipIf(process.env.TEST_PG_URL)('can run twice', () => {
    expect(() => up(db.raw())).not.toThrow();
  });
});

describe('passkeyStorage', () => {
  it('saves one passkey per user', async () => {
    expect(await savePasskey('u1', passkey('cred-1'))).toBe(true);
    expect(await savePasskey('u1', passkey('cred-2'))).toBe(false);
    expect((await getPasskeyOfUser('u1')).credentialId).toBe('cred-1');
    expect(await getPasskeyOfUser('u2')).toBeNull();
  });

  // With attestation "none" the browser names the credential id, so a crafted request could name
  // somebody else's. That has to be a refusal, not a database error.
  it('refuses a credential id another user already has', async () => {
    await savePasskey('u1', passkey('cred-1'));
    expect(await savePasskey('u2', passkey('cred-1'))).toBe(false);
    expect(await getPasskeyOfUser('u2')).toBeNull();
  });

  it('round-trips the public key bytes and the transports', async () => {
    await savePasskey('u1', passkey());
    const stored = await getPasskeyByCredentialId('cred-1');
    expect(Array.from(stored.publicKey)).toEqual(Array.from(KEY));
    expect(stored.transports).toEqual(['internal', 'hybrid']);
    expect(stored.rpId).toBe('fredy.example.com');
    expect(stored.userId).toBe('u1');
    expect(stored.locksPassword).toBe(false);
    expect(stored.lastUsedAt).toBeNull();
    expect(typeof stored.createdAt).toBe('number');
  });

  it('finds nobody for an unknown credential', async () => {
    expect(await getPasskeyByCredentialId('nope')).toBeNull();
  });

  it('locks password sign-in only while a passkey exists', async () => {
    expect(await setPasswordLock('u2', true)).toBe(false);
    expect(await isPasswordLocked('u2')).toBe(false);
    await savePasskey('u1', passkey());
    expect(await setPasswordLock('u1', true)).toBe(true);
    expect(await isPasswordLocked('u1')).toBe(true);
    expect(await setPasswordLock('u1', false)).toBe(true);
    expect(await isPasswordLocked('u1')).toBe(false);
  });

  it('removing the passkey removes the lock', async () => {
    await savePasskey('u1', passkey());
    await setPasswordLock('u1', true);
    expect(await removePasskey('u1')).toBe(true);
    expect(await isPasswordLocked('u1')).toBe(false);
    expect(await getPasskeyOfUser('u1')).toBeNull();
    expect(await removePasskey('u1')).toBe(false);
  });

  it('deleting the user deletes the passkey', async () => {
    await savePasskey('u1', passkey());
    await db.execute(`DELETE FROM users WHERE id = 'u1'`);
    expect((await db.get(`SELECT COUNT(1) AS n FROM user_passkey`)).n).toBe(0);
  });

  it('markPasskeyUsed stores the counter and the time', async () => {
    await savePasskey('u1', passkey());
    await markPasskeyUsed('cred-1', 7);
    const stored = await getPasskeyOfUser('u1');
    expect(stored.counter).toBe(7);
    expect(typeof stored.lastUsedAt).toBe('number');
  });
});

describe('userStorage sign-in state', () => {
  it('reports how each user signs in', async () => {
    await savePasskey('u1', passkey('cred-1'));
    await savePasskey('u2', passkey('cred-2'));
    await setPasswordLock('u2', true);
    const signIn = Object.fromEntries((await getUsers()).map((user) => [user.id, user.signIn]));
    expect(signIn).toEqual({ u1: 'both', u2: 'passkey', u3: 'password' });
    expect((await getUser('u2')).signIn).toBe('passkey');
    expect((await getUser('u3')).signIn).toBe('password');
  });

  it('endSessionsOfUser keeps only the given session', async () => {
    await db.execute(
      `INSERT INTO sessions (sid, data, expires_at, user_id) VALUES ('s1', '{}', 1, 'u1'), ('s2', '{}', 1, 'u1'), ('s3', '{}', 1, 'u2')`,
    );
    await endSessionsOfUser({ userId: 'u1', keepSessionId: 's1' });
    expect(await db.query(`SELECT sid FROM sessions ORDER BY sid`)).toEqual([{ sid: 's1' }, { sid: 's3' }]);
    await endSessionsOfUser({ userId: 'u1' });
    expect(await db.query(`SELECT sid FROM sessions ORDER BY sid`)).toEqual([{ sid: 's3' }]);
  });
});
