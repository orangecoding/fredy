/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect } from 'vitest';

const root = (await import('node:path')).resolve('.');
const utilsPath = root + '/lib/utils.js';

let fetchMock;

/**
 * Load the Kleinanzeigen provider with its network and its waits replaced.
 * @returns {Promise<Function>} The provider's `activityProbe`.
 */
async function loadProbe() {
  vi.resetModules();
  fetchMock = vi.fn();
  vi.doMock('node-fetch', () => ({ default: fetchMock }));
  vi.doMock(utilsPath, async (importOriginal) => ({ ...(await importOriginal()), sleep: async () => {} }));
  return (await import(root + '/lib/provider/kleinanzeigen.js')).config.activityProbe;
}

const redirect = (location, status = 301) => ({
  status,
  headers: { get: (name) => (name.toLowerCase() === 'location' ? location : null) },
});

const LINK = 'https://www.kleinanzeigen.de/s-anzeige/schoene-wohnung/2500000000-196-2068';

/**
 * Kleinanzeigen never answers 404 for a deleted ad, it redirects to a search for the ad's category.
 * The locations below are what the portal sent on 2026-12-22.
 */
describe('#kleinanzeigen activityProbe()', () => {
  it.each([
    '/s-wohnung-kaufen/nordrhein-westfalen/c196l928',
    '/s-haus-kaufen/bayern/c208l5510',
    '/s-wohnung-mieten/c203',
    'https://www.kleinanzeigen.de/s-auf-zeit-wg/c199',
  ])('reports an ad redirected to the search %s as gone on the first request', async (location) => {
    const activityProbe = await loadProbe();
    fetchMock.mockResolvedValue(redirect(location));

    await expect(activityProbe(LINK)).resolves.toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('follows an ad to its own new address', async () => {
    const activityProbe = await loadProbe();
    fetchMock
      .mockResolvedValueOnce(redirect('/s-anzeige/schoene-wohnung/2500000000-203-3331'))
      .mockResolvedValueOnce(redirect(null, 200));

    await expect(activityProbe(LINK)).resolves.toBe(1);
  });

  it.each([
    '/s-anzeige/andere-wohnung/2600000000-196-2068',
    '/m-einloggen.html?targetUrl=/s-anzeige/schoene-wohnung/2500000000-196-2068',
    '/',
    'https://www.example.org/s-wohnung-mieten/c203',
  ])('gives no answer for a redirect to %s', async (location) => {
    const activityProbe = await loadProbe();
    fetchMock.mockResolvedValue(redirect(location));

    await expect(activityProbe(LINK)).resolves.toBe(-1);
  });

  it('still reads the plain answers', async () => {
    const activityProbe = await loadProbe();
    fetchMock.mockResolvedValueOnce(redirect(null, 200)).mockResolvedValueOnce(redirect(null, 404));

    await expect(activityProbe(LINK)).resolves.toBe(1);
    await expect(activityProbe(LINK)).resolves.toBe(0);
  });
});
