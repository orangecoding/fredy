/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { addUsers, createTestDb } from '../helpers/testDb.js';

let db;

vi.mock('../../lib/services/storage/jobStorage.js', () => ({
  getJob: (jobKey) => (jobKey === 'job-1' ? { id: 'job-1', name: 'Berlin flats' } : null),
}));
vi.mock('../../lib/services/markdown.js', () => ({ readAdapterReadme: () => '' }));

const { send, sendPriceChange, config } = await import('../../lib/notification/adapter/rss.js');
const feedStorage = await import('../../lib/services/storage/notificationFeedStorage.js');

const listing = {
  id: 'l1',
  title: 'Bright two rooms',
  link: 'https://portal.example/expose/1',
  address: 'Torstrasse 1, Berlin',
  price: '1.200 €',
  size: '60 m²',
  rooms: '2 rooms',
  image: 'https://cdn.example/1.jpg',
  commute: '20 min to Office',
};

/**
 * The adapter only ever sees the hydrated channel entry, `{ id, fields }`.
 * @param {string} token
 */
const configFor = (token) => [{ id: 'rss', fields: { token } }];

const seedChannel = async (id, token) =>
  await db.execute(
    `INSERT INTO configured_adapter (id, user_id, adapter_id, name, fields, visibility, created_at, updated_at)
       VALUES (?, 'u1', 'rss', ?, ?, 'private', 0, 0)`,
    [id, `Feed ${id}`, JSON.stringify({ token })],
  );

beforeEach(async () => {
  db = await createTestDb();
  await addUsers('u1');
  await seedChannel('c1', 'token-1');
  await seedChannel('c2', 'token-2');
});

describe('rss notification adapter', () => {
  it('marks its token as a generated secret, which is what keeps it out of the form and the wire', () => {
    expect(config.fields.token).toMatchObject({ secret: true, generated: true, urlPath: '/api/feed/' });
  });

  it('keeps new listings in the feed of the channel the token belongs to', async () => {
    await send({
      newListings: [listing],
      notificationConfig: configFor('token-1'),
      jobKey: 'job-1',
      baseUrl: 'https://fredy.example',
    });

    expect(await feedStorage.getFeedItems('c2')).toEqual([]);
    const [item] = await feedStorage.getFeedItems('c1');
    expect(item).toMatchObject({
      kind: 'listing',
      title: 'Berlin flats: Bright two rooms',
      link: 'https://portal.example/expose/1',
      imageUrl: 'https://cdn.example/1.jpg',
    });
    expect(item.description.split('\n')).toEqual([
      '1.200 € | 60 m² | 2 rooms',
      'Address: Torstrasse 1, Berlin',
      'Commute: 20 min to Office',
      'Open in Fredy: https://fredy.example/#/listings/listing/l1',
    ]);
  });

  it('falls back to the job key when the job is gone, as on a test call', async () => {
    await send({ newListings: [listing], notificationConfig: configFor('token-1'), jobKey: 'TestJob' });
    expect((await feedStorage.getFeedItems('c1'))[0].title).toBe('TestJob: Bright two rooms');
  });

  it('keeps a price change as an item of its own', async () => {
    await send({ newListings: [listing], notificationConfig: configFor('token-1'), jobKey: 'job-1' });
    await sendPriceChange({
      priceChanges: [
        {
          ...listing,
          changeHeadline: 'Price drop',
          oldPrice: '1.200 €',
          newPrice: '1.100 €',
          changePercent: '-8.3%',
        },
      ],
      notificationConfig: configFor('token-1'),
      jobKey: 'job-1',
    });

    const items = await feedStorage.getFeedItems('c1');
    expect(items.map((item) => item.kind)).toEqual(['priceChange', 'listing']);
    expect(items[0].title).toBe('Berlin flats: Price drop: 1.200 € -> 1.100 € (-8.3%)');
    expect(items[0].id).not.toBe(items[1].id);
  });

  it('refuses a token no channel owns, which is a draft that was never saved', async () => {
    await expect(send({ newListings: [listing], notificationConfig: configFor(''), jobKey: 'job-1' })).rejects.toThrow(
      /Save the channel first/,
    );
    await expect(
      send({ newListings: [listing], notificationConfig: configFor('nobody'), jobKey: 'job-1' }),
    ).rejects.toThrow(/Save the channel first/);
  });

  it('keeps only the newest items, in the order they were sent', async () => {
    const many = Array.from({ length: feedStorage.MAX_FEED_ITEMS + 5 }, (_, index) => ({
      ...listing,
      id: `l${index}`,
      title: `Flat ${index}`,
    }));
    await send({ newListings: many, notificationConfig: configFor('token-1'), jobKey: 'job-1' });

    const items = await feedStorage.getFeedItems('c1');
    expect(items).toHaveLength(feedStorage.MAX_FEED_ITEMS);
    expect(items[0].title).toBe(`Berlin flats: Flat ${feedStorage.MAX_FEED_ITEMS + 4}`);
    expect(items.at(-1).title).toBe('Berlin flats: Flat 5');
    expect((await db.get('SELECT COUNT(1) AS n FROM notification_feed_item')).n).toBe(feedStorage.MAX_FEED_ITEMS);
  });

  it('drops the feed together with its channel', async () => {
    await send({ newListings: [listing], notificationConfig: configFor('token-1'), jobKey: 'job-1' });
    await db.execute(`DELETE FROM configured_adapter WHERE id = 'c1'`);
    expect((await db.get('SELECT COUNT(1) AS n FROM notification_feed_item')).n).toBe(0);
  });

  it('only finds rss channels by token', async () => {
    await db.execute(`INSERT INTO configured_adapter (id, user_id, adapter_id, name, fields, visibility, created_at, updated_at)
       VALUES ('t1', 'u1', 'telegram', 'Chat', '{"token":"bot-token"}', 'private', 0, 0)`);
    expect(await feedStorage.getFeedChannel('bot-token')).toBeNull();
    expect((await feedStorage.getFeedChannel('token-2'))?.id).toBe('c2');
    expect(await feedStorage.getFeedChannel(undefined)).toBeNull();
  });
});
