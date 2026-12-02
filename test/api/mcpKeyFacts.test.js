/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

// The key fact filters of list_listings, which have to reach the query as the overview's do: the
// same names, the same place rule. What the query then matches is
// test/storage/queryListingsKeyFacts.test.js.
vi.mock('../../lib/services/storage/listingsStorage.js', () => ({
  queryListings: vi.fn(() => ({ totalNumber: 0, page: 1, result: [] })),
  getListingById: vi.fn(),
  setListingNotes: vi.fn(() => 1),
}));
vi.mock('../../lib/services/storage/watchListStorage.js', () => ({
  ensureWatch: vi.fn(() => ({ watched: true })),
  deleteWatch: vi.fn(() => ({ deleted: true })),
}));
vi.mock('../../lib/services/tracking/Tracker.js', () => ({ trackPoi: vi.fn() }));
vi.mock('../../lib/mcp/mcpAuthentication.js', () => ({
  authenticateToolCall: vi.fn(() => ({ user: { id: 'u1', isAdmin: false } })),
  authenticateWriteToolCall: vi.fn(async () => ({ user: { id: 'u1', isAdmin: false } })),
  checkJobAccess: vi.fn(() => true),
}));

import { queryListings } from '../../lib/services/storage/listingsStorage.js';
import { MixedCurrencyError } from '../../lib/errors.js';
import { normalizeListListings } from '../../lib/mcp/mcpNormalizer.js';
import { createMcpServer } from '../../lib/mcp/mcpAdapter.js';

async function callTool(name, args) {
  const server = createMcpServer();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    return await client.callTool({ name, arguments: args });
  } finally {
    await client.close();
  }
}

/** The filter object the tool handed the query on its last call. */
const lastQuery = () => queryListings.mock.calls.at(-1)[0];

beforeEach(() => {
  vi.clearAllMocks();
  queryListings.mockReturnValue({ totalNumber: 0, page: 1, result: [] });
});

describe('list_listings key facts', () => {
  it('passes every bound through under the name the query takes', async () => {
    await callTool('list_listings', {
      minPricePerSqm: 3000,
      maxPricePerSqm: 4500,
      minSize: 120,
      maxSize: 150,
      minRooms: 2.5,
      maxRooms: 4.5,
      currency: 'EUR',
    });

    expect(lastQuery()).toMatchObject({
      minPricePerSqm: 3000,
      maxPricePerSqm: 4500,
      minSize: 120,
      maxSize: 150,
      minRooms: 2.5,
      maxRooms: 4.5,
      currencyFilter: 'EUR',
    });
  });

  it('leaves an unset bound at null rather than undefined', async () => {
    await callTool('list_listings', {});

    expect(lastQuery()).toMatchObject({
      minPricePerSqm: null,
      maxPricePerSqm: null,
      minSize: null,
      maxSize: null,
      minRooms: null,
      maxRooms: null,
      places: null,
    });
  });

  it('cleans the places the way the overview does', async () => {
    await callTool('list_listings', { places: [' Kelkheim ', 'Hofheim', 'kelkheim', '  '] });
    expect(lastQuery().places).toEqual(['Kelkheim', 'Hofheim']);

    // An empty list is no place filter at all, not one that matches nothing.
    await callTool('list_listings', { places: [] });
    expect(lastQuery().places).toBeNull();
  });

  it('refuses a negative bound before it reaches the query', async () => {
    const outcome = await callTool('list_listings', { minSize: -1 }).catch((error) => ({ thrown: error }));

    expect(outcome.isError === true || outcome.thrown != null).toBe(true);
    expect(queryListings).not.toHaveBeenCalled();
  });

  it('refuses more places than a request may name', async () => {
    const places = Array.from({ length: 21 }, (_, index) => `Place ${index}`);
    const outcome = await callTool('list_listings', { places }).catch((error) => ({ thrown: error }));

    expect(outcome.isError === true || outcome.thrown != null).toBe(true);
    expect(queryListings).not.toHaveBeenCalled();
  });

  it('names the price per square metre bounds when it refuses mixed currencies', async () => {
    queryListings.mockImplementation(() => {
      throw new MixedCurrencyError();
    });

    const result = await callTool('list_listings', { maxPricePerSqm: 5000 });

    expect(result.isError).toBe(true);
    const text = result.content[0].text;
    expect(text).toContain('maxPricePerSqm');
    expect(text).toContain('Set currency');
  });
});

describe('list_listings output', () => {
  it('shows the room count, so a rooms filter can be checked against the result', () => {
    const text = normalizeListListings(
      { totalNumber: 1, page: 1, result: [{ id: 'l1', title: 'Haus', size: 126, rooms: 4.5, is_active: 1 }] },
      { page: 1, pageSize: 50 },
    ).content[0].text;

    const [header, , row] = text.split('\n').filter((line) => line.startsWith('|'));
    const columns = header.split('|').map((cell) => cell.trim());
    const cells = row.split('|').map((cell) => cell.trim());

    expect(cells[columns.indexOf('Size')]).toBe('126');
    expect(cells[columns.indexOf('Rooms')]).toBe('4.5');
  });
});
