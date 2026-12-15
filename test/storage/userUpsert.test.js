/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

/**
 * The storage half of the edit-user flow, against a real database.
 *
 * The route test replaces `userStorage` with a stub, so the one behaviour the relaxed password rule
 * rests on - an edit with an empty password keeps the stored hash - was only ever asserted by
 * matching a comment in the source, which cannot fail.
 */
describe('userStorage.upsertUser', () => {
  let db;
  let userStorage;
  let hasher;

  beforeEach(async () => {
    vi.resetModules();
    const { createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();

    userStorage = await import('../../lib/services/storage/userStorage.js');
    hasher = await import('../../lib/services/security/hash.js');
  });

  const row = async (id) => await db.get('SELECT * FROM users WHERE id = ?', [id]);
  const idOf = async (username) => (await db.get('SELECT id FROM users WHERE username = ?', [username])).id;

  it('keeps the stored password when an edit leaves it empty', async () => {
    await userStorage.upsertUser({ username: 'kim', password: 'secret', isAdmin: false });
    const id = await idOf('kim');
    const before = (await row(id)).password;

    await userStorage.upsertUser({ userId: id, username: 'kim-renamed', password: '', isAdmin: true });

    const after = await row(id);
    expect(after.password).toBe(before);
    expect(after.username).toBe('kim-renamed');
    expect(after.is_admin).toBe(1);
    expect(await hasher.verify('secret', after.password)).toBe(true);
  });

  it('replaces the stored password when an edit gives a new one', async () => {
    await userStorage.upsertUser({ username: 'kim', password: 'secret', isAdmin: false });
    const id = await idOf('kim');

    await userStorage.upsertUser({ userId: id, username: 'kim', password: 'another', isAdmin: false });

    expect(await hasher.verify('another', (await row(id)).password)).toBe(true);
    expect(await hasher.verify('secret', (await row(id)).password)).toBe(false);
  });

  describe('sessions', () => {
    const sessionsLeft = async () => (await db.query('SELECT sid FROM sessions ORDER BY sid')).map((r) => r.sid);
    const signIn = async (sid, userId) =>
      await db.execute(`INSERT INTO sessions (sid, data, expires_at, user_id) VALUES (?, '{}', 1, ?)`, [sid, userId]);

    let id;
    beforeEach(async () => {
      await userStorage.upsertUser({ username: 'kim', password: 'secret', isAdmin: false });
      id = await idOf('kim');
      await signIn('kim-laptop', id);
      await signIn('kim-phone', id);
      await signIn('admin-laptop', 'admin');
    });

    it('ends every session of the user when an admin gives them a new password', async () => {
      // The compromised-account case: whoever holds the old session must be out with the old password.
      await userStorage.upsertUser({ userId: id, username: 'kim', password: 'new', isAdmin: false });
      expect(await sessionsLeft()).toEqual(['admin-laptop']);
    });

    it('keeps the session the change was made from', async () => {
      await userStorage.upsertUser({
        userId: id,
        username: 'kim',
        password: 'new',
        isAdmin: false,
        keepSessionId: 'kim-laptop',
      });
      expect(await sessionsLeft()).toEqual(['admin-laptop', 'kim-laptop']);
    });

    // A sign-in regenerates the session: @fastify/session keeps the row's sid and gives the session a
    // new id, which it records as the row's generation. `request.session.sessionId` is that new id,
    // never the sid, so a session that signed in normally has to be found by its generation.
    it('keeps the session the change was made from after that session signed in', async () => {
      await db.execute(`UPDATE sessions SET data = ? WHERE sid = 'kim-laptop'`, [
        JSON.stringify({ __fastifySessionMetadata: { generation: 'kim-laptop-signed-in' } }),
      ]);
      await userStorage.upsertUser({
        userId: id,
        username: 'kim',
        password: 'new',
        isAdmin: false,
        keepSessionId: 'kim-laptop-signed-in',
      });
      expect(await sessionsLeft()).toEqual(['admin-laptop', 'kim-laptop']);
    });

    it('leaves the sessions alone when the password stays', async () => {
      await userStorage.upsertUser({ userId: id, username: 'kim', password: '', isAdmin: true });
      expect(await sessionsLeft()).toEqual(['admin-laptop', 'kim-laptop', 'kim-phone']);
    });
  });
});
