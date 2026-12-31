/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock external deps BEFORE importing the module under test.
vi.mock('node-fetch', () => ({ default: vi.fn() }));
vi.mock('../../lib/services/storage/jobStorage.js', () => ({
  getJob: (jobKey) => ({ id: jobKey, name: `Job ${jobKey}` }),
}));
vi.mock('../../lib/services/markdown.js', () => ({
  readAdapterReadme: () => '',
}));

const listing = (id) => ({
  id,
  title: `Flat ${id}`,
  link: `https://example.com/${id}`,
  address: 'Berlin',
  price: '800 €',
  size: '50 m²',
});

let mockNodeFetch;
let mattermost;

beforeEach(async () => {
  vi.resetModules();
  mockNodeFetch = (await import('node-fetch')).default;
  mockNodeFetch.mockReset();
  mockNodeFetch.mockResolvedValue({ ok: true });

  mattermost = await import('../../lib/notification/adapter/mattermost.js');
});

describe('mattermost send()', () => {
  it('writes one table row per listing, with nothing between the rows', async () => {
    await mattermost.send({
      serviceName: 'immoscout',
      newListings: [listing('1'), listing('2')],
      notificationConfig: [{ id: 'mattermost', fields: { webhook: 'https://mm.example.com/hook', channel: 'flats' } }],
      jobKey: 'J1',
    });

    const { text } = JSON.parse(mockNodeFetch.mock.calls[0][1].body);
    const rows = text.split('\n').filter((line) => line.includes('https://example.com/'));

    expect(rows).toEqual([
      '| [Flat 1](https://example.com/1) | Berlin | 50 m² | 800 € |',
      '| [Flat 2](https://example.com/2) | Berlin | 50 m² | 800 € |',
    ]);
  });

  it('leaves the size cell empty for a listing without a size', async () => {
    await mattermost.send({
      serviceName: 'schwarzesbrett',
      newListings: [{ ...listing('1'), size: null }, listing('2')],
      notificationConfig: [{ id: 'mattermost', fields: { webhook: 'https://mm.example.com/hook', channel: 'flats' } }],
      jobKey: 'J1',
    });

    const { text } = JSON.parse(mockNodeFetch.mock.calls[0][1].body);
    const rows = text.split('\n').filter((line) => line.includes('https://example.com/'));

    expect(rows).toEqual([
      '| [Flat 1](https://example.com/1) | Berlin |  | 800 € |',
      '| [Flat 2](https://example.com/2) | Berlin | 50 m² | 800 € |',
    ]);
  });
});
