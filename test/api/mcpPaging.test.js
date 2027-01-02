/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

vi.mock('../../lib/services/storage/listingsStorage.js', () => ({
  queryListings: vi.fn(),
  getListingById: vi.fn(),
  setListingNotes: vi.fn(() => 1),
}));
vi.mock('../../lib/services/storage/jobStorage.js', async (importOriginal) => ({
  ...(await importOriginal()),
  queryJobs: vi.fn(),
}));
vi.mock('../../lib/services/tracking/Tracker.js', () => ({ trackPoi: vi.fn() }));
vi.mock('../../lib/mcp/mcpAuthentication.js', () => ({
  authenticateToolCall: vi.fn(() => ({ user: { id: 'u1', isAdmin: false } })),
  authenticateWriteToolCall: vi.fn(async () => ({ user: { id: 'u1', isAdmin: false } })),
  checkJobAccess: vi.fn(() => true),
}));

import { queryListings } from '../../lib/services/storage/listingsStorage.js';
import { queryJobs } from '../../lib/services/storage/jobStorage.js';
import { sanitizePaging } from '../../lib/services/storage/paging.js';
import { createMcpServer } from '../../lib/mcp/mcpAdapter.js';

async function callTool(name, args) {
  const server = createMcpServer();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const result = await client.callTool({ name, arguments: args });
  await client.close();
  return result;
}

beforeEach(() => {
  vi.clearAllMocks();
  queryListings.mockReturnValue({ totalNumber: 1100, page: 1, result: [] });
  queryJobs.mockReturnValue({ totalNumber: 120, page: 1, result: [] });
});

describe('sanitizePaging', () => {
  it('keeps valid values and floors fractions', () => {
    expect(sanitizePaging({ page: 3, pageSize: 20 })).toEqual({ page: 3, pageSize: 20 });
    expect(sanitizePaging({ page: 2.9, pageSize: 10.7 })).toEqual({ page: 2, pageSize: 10 });
  });

  it('caps the page size at 1000', () => {
    expect(sanitizePaging({ pageSize: 1500 }).pageSize).toBe(1000);
  });

  it('falls back to page 1 and 50 rows for missing, zero, negative or non-finite values', () => {
    expect(sanitizePaging()).toEqual({ page: 1, pageSize: 50 });
    expect(sanitizePaging({ page: 0, pageSize: 0 })).toEqual({ page: 1, pageSize: 50 });
    expect(sanitizePaging({ page: -4, pageSize: -1 })).toEqual({ page: 1, pageSize: 50 });
    expect(sanitizePaging({ page: NaN, pageSize: Infinity })).toEqual({ page: 1, pageSize: 50 });
    // fractions below 1 must not floor to 0 (page 0 => negative offset, size 0 => Infinity pages)
    expect(sanitizePaging({ page: 0.5, pageSize: 0.5 })).toEqual({ page: 1, pageSize: 50 });
    expect(sanitizePaging({ page: 0.99, pageSize: 0.99 })).toEqual({ page: 1, pageSize: 50 });
    expect(sanitizePaging({ page: 1.5, pageSize: 1.5 })).toEqual({ page: 1, pageSize: 1 });
  });
});

// The tools must describe the page the query really returned. With 1100 listings, a raw pageSize of
// 1500 used to report "page 1 of 1" and "Has more: no" although the query had cut it to 1000 rows.
describe('MCP list tools report the paging the query used', () => {
  const text = (result) => result.content[0].text;

  it('list_listings: a page size above 1000 reports the second page', async () => {
    const out = text(await callTool('list_listings', { pageSize: 1500 }));
    expect(queryListings.mock.calls[0][0]).toMatchObject({ page: 1, pageSize: 1000 });
    expect(out).toContain('Showing page 1 of 2');
    expect(out).toContain('**Has more:** yes');
  });

  it('list_listings: a page size of 0 gives a finite page count', async () => {
    const out = text(await callTool('list_listings', { pageSize: 0 }));
    expect(out).not.toContain('Infinity');
    expect(out).toContain('page 1 of 22');
  });

  it('list_listings: page 0 continues with page=2, not page=1 again', async () => {
    const out = text(await callTool('list_listings', { page: 0, pageSize: 50 }));
    expect(out).toContain('Showing page 1 of 22');
    expect(out).toContain('use page=2 to continue');
  });

  it('list_jobs: the same clamping applies', async () => {
    const out = text(await callTool('list_jobs', { pageSize: 0, page: -3 }));
    expect(queryJobs.mock.calls[0][0]).toMatchObject({ page: 1, pageSize: 50 });
    expect(out).not.toContain('Infinity');
    expect(out).toContain('Showing page 1 of 3');
  });
});
