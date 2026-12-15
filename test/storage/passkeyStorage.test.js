/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { up } from '../../lib/services/storage/migrations/sql/63.user-passkey.js';

let db;

vi.mock('../../lib/services/storage/SqliteConnection.js', () => ({
  default: {
    query: (sql, params = {}) => db.prepare(sql).all(params),
    execute: (sql, params = {}) => db.prepare(sql).run(params),
    withTransaction: (cb) => db.transaction(() => cb(db))(),
  },
}));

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

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      password TEXT NOT NULL DEFAULT '',
      last_login INTEGER,
      is_admin INTEGER NOT NULL DEFAULT 0,
      mcp_token TEXT
    );
    CREATE TABLE jobs (id TEXT PRIMARY KEY, user_id TEXT);
    CREATE TABLE sessions (sid TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', user_id TEXT);
    INSERT INTO users (id, username) VALUES ('u1', 'kim'), ('u2', 'lea'), ('u3', 'max');
  `);
  up(db);
});

afterEach(() => db.close());

describe('migration 63 - user passkey', () => {
  it('can run twice', () => {
    expect(() => up(db)).not.toThrow();
  });
});

describe('passkeyStorage', () => {
  it('saves one passkey per user', () => {
    expect(savePasskey('u1', passkey('cred-1'))).toBe(true);
    expect(savePasskey('u1', passkey('cred-2'))).toBe(false);
    expect(getPasskeyOfUser('u1').credentialId).toBe('cred-1');
    expect(getPasskeyOfUser('u2')).toBeNull();
  });

  // With attestation "none" the browser names the credential id, so a crafted request could name
  // somebody else's. That has to be a refusal, not a database error.
  it('refuses a credential id another user already has', () => {
    savePasskey('u1', passkey('cred-1'));
    expect(savePasskey('u2', passkey('cred-1'))).toBe(false);
    expect(getPasskeyOfUser('u2')).toBeNull();
  });

  it('round-trips the public key bytes and the transports', () => {
    savePasskey('u1', passkey());
    const stored = getPasskeyByCredentialId('cred-1');
    expect(Array.from(stored.publicKey)).toEqual(Array.from(KEY));
    expect(stored.transports).toEqual(['internal', 'hybrid']);
    expect(stored.rpId).toBe('fredy.example.com');
    expect(stored.userId).toBe('u1');
    expect(stored.locksPassword).toBe(false);
    expect(stored.lastUsedAt).toBeNull();
    expect(typeof stored.createdAt).toBe('number');
  });

  it('finds nobody for an unknown credential', () => {
    expect(getPasskeyByCredentialId('nope')).toBeNull();
  });

  it('locks password sign-in only while a passkey exists', () => {
    expect(setPasswordLock('u2', true)).toBe(false);
    expect(isPasswordLocked('u2')).toBe(false);
    savePasskey('u1', passkey());
    expect(setPasswordLock('u1', true)).toBe(true);
    expect(isPasswordLocked('u1')).toBe(true);
    expect(setPasswordLock('u1', false)).toBe(true);
    expect(isPasswordLocked('u1')).toBe(false);
  });

  it('removing the passkey removes the lock', () => {
    savePasskey('u1', passkey());
    setPasswordLock('u1', true);
    expect(removePasskey('u1')).toBe(true);
    expect(isPasswordLocked('u1')).toBe(false);
    expect(getPasskeyOfUser('u1')).toBeNull();
    expect(removePasskey('u1')).toBe(false);
  });

  it('deleting the user deletes the passkey', () => {
    savePasskey('u1', passkey());
    db.prepare(`DELETE FROM users WHERE id = 'u1'`).run();
    expect(db.prepare(`SELECT COUNT(1) AS n FROM user_passkey`).get().n).toBe(0);
  });

  it('markPasskeyUsed stores the counter and the time', () => {
    savePasskey('u1', passkey());
    markPasskeyUsed('cred-1', 7);
    const stored = getPasskeyOfUser('u1');
    expect(stored.counter).toBe(7);
    expect(typeof stored.lastUsedAt).toBe('number');
  });
});

describe('userStorage sign-in state', () => {
  it('reports how each user signs in', () => {
    savePasskey('u1', passkey('cred-1'));
    savePasskey('u2', passkey('cred-2'));
    setPasswordLock('u2', true);
    const signIn = Object.fromEntries(getUsers().map((user) => [user.id, user.signIn]));
    expect(signIn).toEqual({ u1: 'both', u2: 'passkey', u3: 'password' });
    expect(getUser('u2').signIn).toBe('passkey');
    expect(getUser('u3').signIn).toBe('password');
  });

  it('endSessionsOfUser keeps only the given session', () => {
    db.exec(`INSERT INTO sessions (sid, user_id) VALUES ('s1', 'u1'), ('s2', 'u1'), ('s3', 'u2')`);
    endSessionsOfUser({ userId: 'u1', keepSessionId: 's1' });
    expect(db.prepare(`SELECT sid FROM sessions ORDER BY sid`).all()).toEqual([{ sid: 's1' }, { sid: 's3' }]);
    endSessionsOfUser({ userId: 'u1' });
    expect(db.prepare(`SELECT sid FROM sessions ORDER BY sid`).all()).toEqual([{ sid: 's3' }]);
  });
});
