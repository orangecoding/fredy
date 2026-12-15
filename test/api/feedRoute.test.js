/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Fastify from 'fastify';
import { addUsers, createTestDb } from '../helpers/testDb.js';

let db;

vi.mock('../../lib/services/storage/settingsStorage.js', () => ({
  getSettings: vi.fn(async () => ({ baseUrl: 'https://fredy.example' })),
}));

const feedPlugin = (await import('../../lib/api/routes/feedRouter.js')).default;
const { addFeedItems } = await import('../../lib/services/storage/notificationFeedStorage.js');

/**
 * The route as `api.js` mounts it: outside the authenticated group, so no session is set up here.
 */
async function buildApp() {
  const app = Fastify();
  await app.register(feedPlugin, { prefix: '/api/feed' });
  await app.ready();
  return app;
}

let app;

beforeEach(async () => {
  db = await createTestDb();
  await addUsers('u1');
  await db.execute(`INSERT INTO configured_adapter (id, user_id, adapter_id, name, fields, visibility, created_at, updated_at)
     VALUES ('c1', 'u1', 'rss', 'Berlin', '{"token":"secret-token"}', 'private', 0, 0)`);
  app = await buildApp();
});

afterEach(async () => {
  await app.close();
});

describe('GET /api/feed/:token', () => {
  it('serves the channel feed as RSS without a session', async () => {
    await addFeedItems('c1', [
      { kind: 'listing', title: 'Berlin flats: Bright two rooms', link: 'https://portal.example/1' },
    ]);

    const response = await app.inject({ method: 'GET', url: '/api/feed/secret-token' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('application/rss+xml; charset=utf-8');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toContain('<title>Fredy: Berlin</title><link>https://fredy.example</link>');
    expect(response.body).toContain('<title>Berlin flats: Bright two rooms</title>');
  });

  it('serves an empty feed before the first notification', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/feed/secret-token' });
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain('<item>');
  });

  it('answers an unknown token like any path that does not exist', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/feed/guessed' });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: 'Not found' });
  });
});
