/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import Fastify from 'fastify';
import { facadeOver } from '../helpers/testDb.js';

let db;
const sent = [];
const settings = { demoMode: false };

vi.mock('../../lib/services/storage/settingsStorage.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getSettings: async () => settings,
}));

vi.mock('../../lib/utils.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getNotificationAdapters: async () => [
      {
        config: {
          id: 'telegram',
          name: 'Telegram',
          fields: {
            token: { type: 'text', label: 'Token', secret: true },
            chatId: { type: 'text', label: 'Chat Id', target: true },
          },
        },
        send: async (payload) => sent.push(payload),
      },
      {
        config: { id: 'sqlite', name: 'SQLite', fields: { dbPath: { type: 'text', label: 'Path', target: true } } },
        send: async (payload) => sent.push(payload),
      },
      {
        config: {
          id: 'rss',
          name: 'RSS feed',
          fields: { token: { type: 'text', label: 'Feed url', secret: true, generated: true } },
        },
        send: async (payload) => sent.push(payload),
      },
    ],
  };
});

const ALICE = { id: 'u1', username: 'alice', isAdmin: false };
const BOB = { id: 'u2', username: 'bob', isAdmin: false };
const ADMIN = { id: 'a1', username: 'root', isAdmin: true };

describe('notificationChannelRouter', () => {
  let app;
  let storage;
  let currentUser;

  const build = async () => {
    const plugin = (await import('../../lib/api/routes/notificationChannelRouter.js')).default;
    const draftPlugin = (await import('../../lib/api/routes/notificationAdapterRouter.js')).default;
    const instance = Fastify();
    instance.addHook('preHandler', async (request) => {
      request.currentUser = currentUser;
      request.session = { currentUser: currentUser.id };
    });
    await instance.register(plugin, { prefix: '/api/notificationChannels' });
    await instance.register(draftPlugin, { prefix: '/api/jobs/notificationAdapter' });
    return instance;
  };

  beforeEach(async () => {
    sent.length = 0;
    settings.demoMode = false;
    currentUser = ALICE;
    db = new Database(':memory:');
    await facadeOver(db);
    db.exec(`
      CREATE TABLE jobs (id TEXT PRIMARY KEY, user_id TEXT, name TEXT, notification_adapter TEXT);
      CREATE TABLE configured_adapter (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, adapter_id TEXT NOT NULL, name TEXT NOT NULL,
        fields TEXT NOT NULL DEFAULT '{}', visibility TEXT NOT NULL DEFAULT 'private',
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
    `);
    storage = await import('../../lib/services/storage/configuredAdapterStorage.js');
    app = await build();
  });

  afterEach(async () => {
    await app.close();
    db.close();
  });

  const seed = async (over = {}) =>
    await storage.upsertChannel({
      userId: 'u1',
      adapterId: 'telegram',
      name: 'Family',
      fields: { token: 'tok', chatId: '123' },
      visibility: 'private',
      ...over,
    });

  const get = (url) => app.inject({ method: 'GET', url });
  const post = (url, payload) => app.inject({ method: 'POST', url, payload });
  const del = (url) => app.inject({ method: 'DELETE', url });

  describe('GET /', () => {
    it('lists the channels the caller may use, with the destination', async () => {
      await seed();
      const body = (await get('/api/notificationChannels')).json();
      expect(body).toHaveLength(1);
      expect(body[0]).toMatchObject({
        adapterId: 'telegram',
        adapterName: 'Telegram',
        name: 'Family',
        destination: '123',
        visibility: 'private',
        usedByJobs: 0,
        canEdit: true,
        isOwner: true,
      });
    });

    it('never includes field values, not even for the owner', async () => {
      await seed();
      expect((await get('/api/notificationChannels')).json()[0].fields).toBeUndefined();
    });

    it('hides another user private channel', async () => {
      await seed();
      currentUser = BOB;
      expect((await get('/api/notificationChannels')).json()).toHaveLength(0);
    });

    it('shows an everyone channel to another user, but not as editable', async () => {
      await seed({ visibility: 'everyone' });
      currentUser = BOB;
      const body = (await get('/api/notificationChannels')).json();
      expect(body).toHaveLength(1);
      expect(body[0]).toMatchObject({ canEdit: false, isOwner: false });
    });

    it('counts the jobs using a channel', async () => {
      const id = await seed();
      db.prepare(`INSERT INTO jobs (id, user_id, name, notification_adapter) VALUES ('j1','u1','Job 1',?)`).run(
        JSON.stringify([{ configuredAdapterId: id }]),
      );
      expect((await get('/api/notificationChannels')).json()[0].usedByJobs).toBe(1);
    });
  });

  describe('GET /:id', () => {
    it('reveals secrets to the owner so the editor can prefill', async () => {
      const id = await seed();
      expect((await get(`/api/notificationChannels/${id}`)).json().fields).toEqual({ token: 'tok', chatId: '123' });
    });

    it('reveals secrets to an admin', async () => {
      const id = await seed();
      currentUser = ADMIN;
      expect((await get(`/api/notificationChannels/${id}`)).json().fields.token).toBe('tok');
    });

    it('blanks secrets for a non-owner who may only use the channel', async () => {
      const id = await seed({ visibility: 'everyone' });
      currentUser = BOB;
      expect((await get(`/api/notificationChannels/${id}`)).json().fields).toEqual({ token: '', chatId: '123' });
    });

    it('is 403 for a channel the caller cannot even use', async () => {
      const id = await seed();
      currentUser = BOB;
      expect((await get(`/api/notificationChannels/${id}`)).statusCode).toBe(403);
    });

    it('is 404 for an unknown id', async () => {
      expect((await get('/api/notificationChannels/nope')).statusCode).toBe(404);
    });
  });

  describe('POST /', () => {
    const payload = { adapterId: 'telegram', name: 'Work', fields: { token: 't', chatId: '9' } };

    it('creates a channel owned by the caller', async () => {
      const body = (await post('/api/notificationChannels', payload)).json();
      expect(await storage.getChannel(body.id)).toMatchObject({ userId: 'u1', adapterId: 'telegram', name: 'Work' });
    });

    it('forces a non-admin channel to private even when everyone is requested', async () => {
      const body = (await post('/api/notificationChannels', { ...payload, visibility: 'everyone' })).json();
      expect((await storage.getChannel(body.id)).visibility).toBe('private');
    });

    it('lets an admin set everyone', async () => {
      currentUser = ADMIN;
      const body = (await post('/api/notificationChannels', { ...payload, visibility: 'everyone' })).json();
      expect((await storage.getChannel(body.id)).visibility).toBe('everyone');
    });

    it('rejects a blank name', async () => {
      expect((await post('/api/notificationChannels', { ...payload, name: '  ' })).statusCode).toBe(400);
    });

    it('rejects an unknown adapter', async () => {
      expect((await post('/api/notificationChannels', { ...payload, adapterId: 'ghost' })).statusCode).toBe(400);
    });

    it('creates the feed token of an rss channel itself and keeps it on later saves', async () => {
      const created = (
        await post('/api/notificationChannels', { adapterId: 'rss', name: 'Feed', fields: { token: 'mine' } })
      ).json();
      const token = (await storage.getChannel(created.id)).fields.token;
      expect(token).not.toBe('mine');
      expect(token.length).toBeGreaterThan(40);

      await post('/api/notificationChannels', { id: created.id, name: 'Renamed', fields: { token: 'other' } });
      expect((await storage.getChannel(created.id)).fields.token).toBe(token);

      await post('/api/notificationChannels', { id: created.id, name: 'Renamed', fields: { token: '' } });
      expect((await storage.getChannel(created.id)).fields.token).not.toBe(token);
    });

    it('rejects a non-admin setting the sqlite dbPath', async () => {
      const response = await post('/api/notificationChannels', {
        adapterId: 'sqlite',
        name: 'Local',
        fields: { dbPath: '/etc/whatever.db' },
      });
      expect(response.statusCode).toBe(403);
      expect(response.json().error).toMatch(/dbPath/);
    });

    it('lets a non-admin save their own sqlite channel back unchanged', async () => {
      const id = await storage.upsertChannel({
        userId: 'u1',
        adapterId: 'sqlite',
        name: 'Local',
        fields: { dbPath: 'listings.db' },
      });
      const response = await post('/api/notificationChannels', {
        id,
        name: 'Local renamed',
        fields: { dbPath: 'listings.db' },
      });
      expect(response.statusCode).toBe(200);
    });

    it('refuses to edit a channel the caller does not own', async () => {
      const id = await seed({ visibility: 'everyone' });
      currentUser = BOB;
      expect((await post('/api/notificationChannels', { id, name: 'Hijacked', fields: {} })).statusCode).toBe(403);
    });

    it('keeps the adapter type when updating', async () => {
      const id = await seed();
      const response = await post('/api/notificationChannels', {
        id,
        adapterId: 'sqlite',
        name: 'Family',
        fields: { token: 'tok', chatId: '123' },
      });
      expect(response.statusCode).toBe(200);
      expect((await storage.getChannel(id)).adapterId).toBe('telegram');
    });

    it('preserves stored fields, secrets included, when the body omits the fields key', async () => {
      const id = await seed();
      const response = await post('/api/notificationChannels', { id, name: 'Renamed' });
      expect(response.statusCode).toBe(200);
      const saved = await storage.getChannel(id);
      expect(saved.name).toBe('Renamed');
      expect(saved.fields).toEqual({ token: 'tok', chatId: '123' });
    });

    it('replaces stored fields when the body carries the fields key', async () => {
      const id = await seed();
      await post('/api/notificationChannels', {
        id,
        name: 'Family',
        fields: { token: 'rotated', chatId: '123' },
      });
      expect((await storage.getChannel(id)).fields).toEqual({ token: 'rotated', chatId: '123' });
    });

    it('keeps an everyone channel everyone when an admin omits visibility', async () => {
      const id = await seed({ visibility: 'everyone' });
      currentUser = ADMIN;
      await post('/api/notificationChannels', {
        id,
        name: 'Family',
        fields: { token: 'tok', chatId: '123' },
      });
      expect((await storage.getChannel(id)).visibility).toBe('everyone');
    });

    it('lets an admin explicitly demote an everyone channel to private', async () => {
      const id = await seed({ visibility: 'everyone' });
      currentUser = ADMIN;
      await post('/api/notificationChannels', {
        id,
        name: 'Family',
        fields: { token: 'tok', chatId: '123' },
        visibility: 'private',
      });
      expect((await storage.getChannel(id)).visibility).toBe('private');
    });

    it('keeps a non-admin channel at whatever visibility it already had when the body omits visibility', async () => {
      const id = await seed({ visibility: 'everyone' });
      const response = await post('/api/notificationChannels', {
        id,
        name: 'Family',
        fields: { token: 'tok', chatId: '123' },
      });
      expect(response.statusCode).toBe(200);
      expect((await storage.getChannel(id)).visibility).toBe('everyone');
    });

    it('defaults a create with no visibility key to private', async () => {
      const body = (await post('/api/notificationChannels', { adapterId: 'rss', name: 'Bare' })).json();
      expect((await storage.getChannel(body.id)).visibility).toBe('private');
    });

    // The form checks this before it sends. The server checks it too, the same rule the MCP tools
    // are held to: a channel without its token saves cleanly and then notifies nobody.
    it('refuses a create that leaves a field the adapter cannot work without empty', async () => {
      const response = await post('/api/notificationChannels', {
        adapterId: 'telegram',
        name: 'Bare',
        fields: { token: 't', chatId: '  ' },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toMatch(/"chatId"/);
      expect(await storage.getAllChannels()).toHaveLength(0);
    });

    it('refuses a create with no fields at all for an adapter that needs some', async () => {
      const response = await post('/api/notificationChannels', { adapterId: 'telegram', name: 'Bare' });
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toMatch(/"token", "chatId"/);
    });

    it('still renames an older, incomplete channel when the body leaves the fields out', async () => {
      const id = await seed({ fields: { token: 'tok' } });
      const response = await post('/api/notificationChannels', { id, name: 'Renamed' });
      expect(response.statusCode).toBe(200);
      expect(await storage.getChannel(id)).toMatchObject({ name: 'Renamed', fields: { token: 'tok' } });
    });

    it('refuses a field name the adapter does not define', async () => {
      const id = await seed();
      const response = await post('/api/notificationChannels', {
        id,
        name: 'Family',
        fields: { token: 'tok', chatID: '999' },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toMatch(/no field "chatID"/);
      expect((await storage.getChannel(id)).fields).toEqual({ token: 'tok', chatId: '123' });
    });

    it('does not clear a stored privileged field when a non-admin omits the fields key', async () => {
      const id = await storage.upsertChannel({
        userId: 'u1',
        adapterId: 'sqlite',
        name: 'Local',
        fields: { dbPath: 'listings.db' },
      });
      const response = await post('/api/notificationChannels', { id, name: 'Local renamed' });
      expect(response.statusCode).toBe(200);
      expect((await storage.getChannel(id)).fields).toEqual({ dbPath: 'listings.db' });
    });
  });

  describe('DELETE /:id', () => {
    it('deletes an unused channel', async () => {
      const id = await seed();
      expect((await del(`/api/notificationChannels/${id}`)).statusCode).toBe(200);
      expect(await storage.getChannel(id)).toBeNull();
    });

    it('refuses while jobs still reference it, and names them', async () => {
      const id = await seed();
      db.prepare(`INSERT INTO jobs (id, user_id, name, notification_adapter) VALUES ('j1','u1','Job 1',?)`).run(
        JSON.stringify([{ configuredAdapterId: id }]),
      );
      const response = await del(`/api/notificationChannels/${id}`);
      expect(response.statusCode).toBe(409);
      expect(response.json().jobs).toEqual([{ id: 'j1', name: 'Job 1' }]);
      expect(await storage.getChannel(id)).not.toBeNull();
    });

    it('refuses for a non-owner', async () => {
      const id = await seed({ visibility: 'everyone' });
      currentUser = BOB;
      expect((await del(`/api/notificationChannels/${id}`)).statusCode).toBe(403);
    });
  });

  describe('POST /:id/try', () => {
    it('fires with the stored fields, which the client never saw', async () => {
      const id = await seed({ visibility: 'everyone' });
      currentUser = BOB;
      expect((await post(`/api/notificationChannels/${id}/try`, {})).statusCode).toBe(200);
      expect(sent[0].notificationConfig[0].fields).toEqual({ token: 'tok', chatId: '123' });
    });

    it('refuses for a channel the caller may not use', async () => {
      const id = await seed();
      currentUser = BOB;
      expect((await post(`/api/notificationChannels/${id}/try`, {})).statusCode).toBe(403);
    });
  });

  describe('POST /api/jobs/notificationAdapter/try', () => {
    const draft = { id: 'telegram', fields: { token: { value: 'tok' }, chatId: { value: '123' } } };

    it('fires a draft that is not stored', async () => {
      expect((await post('/api/jobs/notificationAdapter/try', draft)).statusCode).toBe(200);
      expect(sent[0].notificationConfig[0].fields).toEqual({ token: 'tok', chatId: '123' });
    });

    it('answers 404 for an adapter this Fredy does not have', async () => {
      expect((await post('/api/jobs/notificationAdapter/try', { id: 'nonesuch', fields: {} })).statusCode).toBe(404);
    });
  });

  describe('in demo mode', () => {
    beforeEach(() => {
      settings.demoMode = true;
    });

    it('refuses a non-admin every way of sending from the server', async () => {
      const id = await seed();
      const answers = [
        await post('/api/jobs/notificationAdapter/try', {
          id: 'telegram',
          fields: { token: { value: 'tok' }, chatId: { value: '123' } },
        }),
        await post(`/api/notificationChannels/${id}/try`, {}),
        await post('/api/notificationChannels', {
          adapterId: 'telegram',
          name: 'Work',
          fields: { token: 'tok', chatId: '9' },
        }),
      ];
      expect(answers.map((answer) => answer.statusCode)).toEqual([403, 403, 403]);
      expect(sent).toHaveLength(0);
    });

    it('lets an admin test', async () => {
      const id = await seed();
      currentUser = ADMIN;
      expect((await post(`/api/notificationChannels/${id}/try`, {})).statusCode).toBe(200);
    });
  });
});
