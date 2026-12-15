/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { up } from '../../lib/services/storage/migrations/sql/62.push-subscriptions.js';

let db;

const {
  dropPushSubscription,
  getPushSubscriptions,
  listPushDevices,
  markPushError,
  markPushSuccess,
  removePushSubscription,
  upsertPushSubscription,
} = await import('../../lib/services/storage/pushSubscriptionStorage.js');

const subscription = (n, extra = {}) => ({
  endpoint: `https://push.example/${n}`,
  p256dh: `p256dh-${n}`,
  auth: `auth-${n}`,
  ...extra,
});

beforeEach(async () => {
  const { addUsers, createTestDb } = await import('../helpers/testDb.js');
  db = await createTestDb();
  await addUsers('u1', 'u2');
});

describe('migration 62 - push subscriptions', () => {
  // The migration runs on SQLite only: PostgreSQL starts from the baseline schema.
  it.skipIf(process.env.TEST_PG_URL)('can run twice', async () => {
    expect(() => up(db.raw())).not.toThrow();
  });

  it('removes a user’s devices with the user', async () => {
    await upsertPushSubscription('u1', subscription(1));
    await db.execute(`DELETE FROM users WHERE id = 'u1'`);
    expect((await db.get(`SELECT COUNT(*) AS n FROM push_subscription`)).n).toBe(0);
  });
});

describe('push subscription storage', () => {
  it('keeps one row per endpoint and refreshes its keys', async () => {
    await upsertPushSubscription('u1', subscription(1), 1000);
    await upsertPushSubscription('u1', subscription(1, { p256dh: 'rotated', userAgent: 'Firefox' }), 2000);

    const rows = await getPushSubscriptions('u1');
    expect(rows).toHaveLength(1);
    expect(rows[0].p256dh).toBe('rotated');
    // Re-subscribing the same device is not a new device.
    expect((await listPushDevices('u1'))[0]).toMatchObject({ createdAt: 1000, userAgent: 'Firefox' });
  });

  it('moves an endpoint to the user who subscribed it last', async () => {
    await upsertPushSubscription('u1', subscription(1), 1000);
    await markPushSuccess((await getPushSubscriptions('u1'))[0].id, 1500);
    await upsertPushSubscription('u2', subscription(1), 2000);

    expect(await getPushSubscriptions('u1')).toHaveLength(0);
    expect(await getPushSubscriptions('u2')).toHaveLength(1);
    // The other user's history does not travel with the browser.
    expect((await listPushDevices('u2'))[0]).toMatchObject({ createdAt: 2000, lastSuccessAt: null });
  });

  it('removes only the calling user’s rows', async () => {
    await upsertPushSubscription('u1', subscription(1));
    await upsertPushSubscription('u2', subscription(2));
    const foreignId = (await getPushSubscriptions('u2'))[0].id;

    expect(await removePushSubscription('u1', { endpoint: 'https://push.example/2' })).toBe(false);
    expect(await removePushSubscription('u1', { id: foreignId })).toBe(false);
    expect(await getPushSubscriptions('u2')).toHaveLength(1);

    expect(await removePushSubscription('u1', { endpoint: 'https://push.example/1' })).toBe(true);
    expect(await getPushSubscriptions('u1')).toHaveLength(0);
  });

  it('records success and errors, and drops a gone subscription', async () => {
    await upsertPushSubscription('u1', subscription(1));
    const { id } = (await getPushSubscriptions('u1'))[0];

    await markPushError(id, '500 Internal Server Error');
    expect((await listPushDevices('u1'))[0]).toMatchObject({ lastError: '500 Internal Server Error' });

    await markPushSuccess(id, 5000);
    expect((await listPushDevices('u1'))[0]).toMatchObject({ lastSuccessAt: 5000, lastError: null });

    await dropPushSubscription(id);
    expect(await listPushDevices('u1')).toEqual([]);
  });
});
