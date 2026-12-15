/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify from 'fastify';
import { createPostgresDriver } from '../../lib/services/storage/drivers/postgresDriver.js';
import { databaseErrorHandler } from '../../lib/api/databaseErrorHandler.js';

const PASSWORD = 'pw-that-must-not-leak';
const away = createPostgresDriver(
  {
    client: 'postgres',
    host: '127.0.0.1',
    port: 1,
    name: 'fredy',
    user: 'fredy',
    password: PASSWORD,
    sslmode: 'disable',
  },
  { poolSize: 1 },
);
const here = process.env.TEST_PG_URL ? createPostgresDriver(readUrl(process.env.TEST_PG_URL), { poolSize: 1 }) : null;

function readUrl(url) {
  const u = new URL(url);
  return {
    client: 'postgres',
    host: u.hostname,
    port: Number(u.port),
    name: u.pathname.slice(1),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    sslmode: 'disable',
  };
}

let app;

beforeAll(async () => {
  app = Fastify();
  app.setErrorHandler(databaseErrorHandler);
  app.get('/away', async () => away.get('SELECT 1 AS one'));
  app.get('/broken-sql', async () => here.get('SELECT * FROM no_such_table'));
  app.get('/boom', async () => {
    throw new Error('boom');
  });
  app.post('/checked', { schema: { body: { type: 'object', required: ['name'] } } }, async () => ({ ok: true }));
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await away.close();
  await here?.close();
});

describe('a route whose database is away', () => {
  it('answers 503 "Database not reachable" and names no connection detail', async () => {
    const res = await app.inject({ method: 'GET', url: '/away' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'Database not reachable' });
    expect(res.body).not.toContain(PASSWORD);
  });

  it.skipIf(here == null)('still answers 500 for a query that fails on a reachable database', async () => {
    const res = await app.inject({ method: 'GET', url: '/broken-sql' });
    expect(res.statusCode).toBe(500);
  });

  it('leaves every other error to Fastify as before', async () => {
    expect((await app.inject({ method: 'GET', url: '/boom' })).statusCode).toBe(500);
    expect((await app.inject({ method: 'POST', url: '/checked', payload: {} })).statusCode).toBe(400);
  });
});
