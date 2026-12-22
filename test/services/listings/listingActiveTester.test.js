/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';
import { PROBE_RATE_LIMITED } from '../../../lib/services/listings/activeProbeBackoff.js';

const root = (await import('node:path')).resolve('.');
const utilsPath = root + '/lib/utils.js';

/** Every wait the tester takes, so the tests can assert on pacing without spending the time. */
let waited;
let fetchMock;

/**
 * Load the shared alive-probe with its network and its waits replaced.
 * @returns {Promise<Function>} checkIfListingIsActive
 */
async function loadTester() {
  vi.resetModules();
  waited = [];
  fetchMock = vi.fn();

  vi.doMock('node-fetch', () => ({ default: fetchMock }));
  vi.doMock(utilsPath, async (importOriginal) => ({
    ...(await importOriginal()),
    sleep: async (ms) => {
      waited.push(ms);
    },
  }));

  return (await import(root + '/lib/services/listings/listingActiveTester.js')).default;
}

/**
 * @param {number} status
 * @param {object} [options]
 * @param {string} [options.retryAfter] Value of the `Retry-After` header.
 * @param {string} [options.body] Response body, for the `checkForText` path.
 * @param {string} [options.location] Value of the `Location` header, for the `readRedirect` path.
 */
const response = (status, { retryAfter = null, body = '', location = null } = {}) => ({
  status,
  headers: { get: (name) => ({ 'retry-after': retryAfter, location })[name.toLowerCase()] ?? null },
  text: async () => body,
});

const LINK = 'https://www.immowelt.de/expose/1';

/**
 * The probe behind every provider that does not bring its own. Its answer decides whether a listing
 * keeps its failure streak or starts a retention period, so the difference between "gone" and "the
 * portal would not talk to me" is the whole contract.
 */
describe('services/listings/listingActiveTester', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('reports a listing the portal still serves as online', async () => {
    const checkIfListingIsActive = await loadTester();
    fetchMock.mockResolvedValue(response(200));

    await expect(checkIfListingIsActive(LINK)).resolves.toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports a listing as gone when the page carries the provider’s "not found" text', async () => {
    const checkIfListingIsActive = await loadTester();
    fetchMock.mockResolvedValue(response(200, { body: '<h1>Angebot nicht gefunden</h1>' }));

    await expect(checkIfListingIsActive(LINK, 'Angebot nicht gefunden')).resolves.toBe(0);
  });

  it('reports a listing as gone on 404 and 410 without retrying', async () => {
    const checkIfListingIsActive = await loadTester();
    fetchMock.mockResolvedValueOnce(response(404)).mockResolvedValueOnce(response(410));

    await expect(checkIfListingIsActive(LINK)).resolves.toBe(0);
    await expect(checkIfListingIsActive(LINK)).resolves.toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reports being blocked rather than gone on 401 and 403', async () => {
    const checkIfListingIsActive = await loadTester();
    fetchMock.mockResolvedValue(response(403));

    await expect(checkIfListingIsActive(LINK)).resolves.toBe(-1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  describe('rate limiting', () => {
    it('reports a 429 that outlasts the retries as a rate limit, never as "this listing is gone"', async () => {
      const checkIfListingIsActive = await loadTester();
      fetchMock.mockResolvedValue(response(429));

      // 429 used to fall into the catch-all branch and return 0, which deactivates a listing that
      // is very much still online. Then it was -1, which got there too, only ten runs later.
      await expect(checkIfListingIsActive(LINK)).resolves.toBe(PROBE_RATE_LIMITED);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('reports a plain failure when the last attempt was not rate-limited', async () => {
      const checkIfListingIsActive = await loadTester();
      fetchMock
        .mockResolvedValueOnce(response(429))
        .mockResolvedValueOnce(response(429))
        .mockResolvedValueOnce(response(503));

      await expect(checkIfListingIsActive(LINK)).resolves.toBe(-1);
    });

    it('waits as long as the portal asked before trying again', async () => {
      const checkIfListingIsActive = await loadTester();
      fetchMock.mockResolvedValueOnce(response(429, { retryAfter: '2' })).mockResolvedValueOnce(response(200));

      await expect(checkIfListingIsActive(LINK)).resolves.toBe(1);
      expect(waited).toContain(2000);
    });

    it('recovers when the portal lets the next attempt through', async () => {
      const checkIfListingIsActive = await loadTester();
      fetchMock.mockResolvedValueOnce(response(429)).mockResolvedValueOnce(response(200));

      await expect(checkIfListingIsActive(LINK)).resolves.toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  describe('permanent redirects', () => {
    it('gives no answer for a redirect the provider does not read', async () => {
      const checkIfListingIsActive = await loadTester();
      fetchMock.mockResolvedValue(response(301, { location: '/suche' }));

      await expect(checkIfListingIsActive(LINK)).resolves.toBe(-1);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('reports gone when the provider reads the target that way, and hands it the resolved target', async () => {
      const checkIfListingIsActive = await loadTester();
      const readRedirect = vi.fn().mockReturnValue(0);
      fetchMock.mockResolvedValue(response(301, { location: '/suche' }));

      await expect(checkIfListingIsActive(LINK, null, readRedirect)).resolves.toBe(0);
      expect(readRedirect.mock.calls[0].map(String)).toEqual(['https://www.immowelt.de/suche', LINK]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it.each([
      [200, 1],
      [410, 0],
    ])('asks the new address of a listing that moved, which answers %i', async (status, expected) => {
      const checkIfListingIsActive = await loadTester();
      fetchMock
        .mockResolvedValueOnce(response(308, { location: '/expose/neuer-titel-1' }))
        .mockResolvedValueOnce(response(status));

      await expect(checkIfListingIsActive(LINK, null, () => 1)).resolves.toBe(expected);
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([LINK, 'https://www.immowelt.de/expose/neuer-titel-1']);
    });

    it('gives up on a listing that redirects in circles', async () => {
      const checkIfListingIsActive = await loadTester();
      fetchMock.mockResolvedValue(response(301, { location: LINK }));

      await expect(checkIfListingIsActive(LINK, null, () => 1)).resolves.toBe(-1);
      expect(fetchMock.mock.calls.length).toBeLessThan(10);
    });

    it('stays without an answer when the provider cannot tell either, or there is no usable target', async () => {
      const checkIfListingIsActive = await loadTester();
      const readRedirect = vi.fn().mockReturnValue(-1);

      fetchMock.mockResolvedValue(response(301, { location: '/login' }));
      await expect(checkIfListingIsActive(LINK, null, readRedirect)).resolves.toBe(-1);

      readRedirect.mockClear();
      fetchMock.mockResolvedValue(response(301));
      await expect(checkIfListingIsActive(LINK, null, readRedirect)).resolves.toBe(-1);
      fetchMock.mockResolvedValue(response(301, { location: 'http://' }));
      await expect(checkIfListingIsActive(LINK, null, readRedirect)).resolves.toBe(-1);
      expect(readRedirect).not.toHaveBeenCalled();
    });

    it('reads a 308 like a 301', async () => {
      const checkIfListingIsActive = await loadTester();
      fetchMock.mockResolvedValue(response(308, { location: '/suche' }));

      await expect(checkIfListingIsActive(LINK, null, () => 0)).resolves.toBe(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('follows a temporary redirect, but never takes one for the end of a listing', async () => {
      const checkIfListingIsActive = await loadTester();
      fetchMock
        .mockResolvedValueOnce(response(302, { location: '/expose/schoene-wohnung-1' }))
        .mockResolvedValueOnce(response(200));
      await expect(checkIfListingIsActive(LINK, null, () => 1)).resolves.toBe(1);

      fetchMock.mockResolvedValue(response(302, { location: '/suche' }));
      await expect(checkIfListingIsActive(LINK, null, () => 0)).resolves.toBe(-1);
    });
  });

  describe('readAdRedirect()', () => {
    const SOURCE = new URL('https://www.portal.de/expose/1');

    /** @returns {Promise<(target: string) => number>} */
    async function loadReader() {
      vi.resetModules();
      const { readAdRedirect } = await import(root + '/lib/services/listings/listingActiveTester.js');
      const read = readAdRedirect({
        adId: (url) => /\/expose\/(?:.*-)?(\d+)$/.exec(url.pathname)?.[1],
        isGone: (url) => url.pathname === '/suche',
      });
      return (target) => read(new URL(target), SOURCE);
    }

    it('recognises the same ad under a new address, with or without www', async () => {
      const read = await loadReader();
      expect(read('https://www.portal.de/expose/schoene-wohnung-1')).toBe(1);
      expect(read('https://portal.de/expose/1')).toBe(1);
    });

    it('answers gone for the page the portal sends deleted ads to', async () => {
      expect((await loadReader())('https://www.portal.de/suche')).toBe(0);
    });

    it('gives no answer for another ad, an unknown page or another host', async () => {
      const read = await loadReader();
      expect(read('https://www.portal.de/expose/2')).toBe(-1);
      expect(read('https://www.portal.de/login')).toBe(-1);
      expect(read('https://www.example.org/suche')).toBe(-1);
    });
  });

  it('gives up on an unreadable status rather than guessing', async () => {
    const checkIfListingIsActive = await loadTester();
    fetchMock.mockResolvedValue(response(500));

    await expect(checkIfListingIsActive(LINK)).resolves.toBe(-1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('counts a network error as a failed probe, not as a gone listing', async () => {
    const checkIfListingIsActive = await loadTester();
    fetchMock.mockRejectedValue(new Error('ECONNRESET'));

    await expect(checkIfListingIsActive(LINK)).resolves.toBe(-1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
