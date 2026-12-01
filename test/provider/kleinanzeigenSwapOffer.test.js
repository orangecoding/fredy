/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFile } from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

vi.mock('../../lib/services/extractor/puppeteerExtractor.js', () => ({ default: vi.fn() }));
vi.mock('../../lib/services/logger.js', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import puppeteerExtractor from '../../lib/services/extractor/puppeteerExtractor.js';
import { config, createConfig } from '../../lib/provider/kleinanzeigen.js';

/**
 * Swap-only flats on Kleinanzeigen (https://github.com/orangecoding/fredy/issues/550). The ad page
 * carries a `Tauschangebot` attribute that the search result never shows, and for many swap ads it
 * is the only place that says so.
 */
const FIXTURES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../testFixtures');
const readFixture = async (name) => readFile(path.join(FIXTURES_DIR, name), 'utf-8');

const LINK = '/s-anzeige/biete-2-zimmer-gegen-3-zimmer/1234-203-3353';

/**
 * The checked-in ad page with a `Tauschangebot` entry added to its attribute list, in the markup the
 * live page uses.
 *
 * @param {string} value What the attribute says.
 * @returns {Promise<string>}
 */
async function adPageWithSwapOffer(value) {
  const html = await readFixture('kleinanzeigen_detail.html');
  const entry =
    `<li class="addetailslist--detail">\n    Tauschangebot<span class="addetailslist--detail--value" >\n` +
    `        ${value}</span>\n</li>`;
  const withEntry = html.replace('<li class="addetailslist--detail">', `${entry}\n<li class="addetailslist--detail">`);
  expect(withEntry).not.toBe(html);
  return withEntry;
}

/**
 * A listing as the detail fetch leaves it, with title and text that say nothing about a swap.
 *
 * @param {string|null} swapOffer
 */
const listing = (swapOffer) => ({
  id: 'a',
  title: 'Biete 2 Zi gegen 2,5 Zimmer',
  description: 'Helle Wohnung mit Balkon, gegen eine 2,5-3 Zimmer Wohnung.',
  link: `https://www.kleinanzeigen.de${LINK}`,
  swapOffer,
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('kleinanzeigen swap offers', () => {
  it('reads the Tauschangebot off the ad page', async () => {
    puppeteerExtractor.mockResolvedValue(await adPageWithSwapOffer('Nur Tausch'));

    const enriched = await config.fetchDetails({ id: 'a', link: LINK }, null);

    expect(enriched.swapOffer).toBe('Nur Tausch');
    // The attribute list around it is read as before.
    expect(enriched.buildYear).toBe(1968);
  });

  it('reports no Tauschangebot for an ad that leaves it out', async () => {
    puppeteerExtractor.mockResolvedValue(await readFixture('kleinanzeigen_detail.html'));

    const enriched = await config.fetchDetails({ id: 'a', link: LINK }, null);

    expect(enriched.swapOffer).toBeNull();
  });

  it('drops a swap-only ad by the attribute alone', () => {
    for (const term of ['nur tausch', 'Nur Tausch', 'tausch', '"tausch"', '"nur tausch"']) {
      expect(createConfig({ url: 'x' }, [term]).filter(listing('Nur Tausch')), term).toBe(false);
    }
  });

  it('keeps an ad whose Tauschangebot says Kein Tausch, whatever tausch term the job has', () => {
    // An ordinary rental. Showing "Kein Tausch" to the blacklist would drop exactly these.
    for (const term of ['tausch', '"tausch"', 'kein tausch']) {
      expect(createConfig({ url: 'x' }, [term]).filter(listing('Kein Tausch')), term).toBe(true);
    }
  });

  it('keeps a swap-only ad when the blacklist has no term for it', () => {
    expect(createConfig({ url: 'x' }, ['wbs']).filter(listing('Nur Tausch'))).toBe(true);
    expect(createConfig({ url: 'x' }, []).filter(listing('Nur Tausch'))).toBe(true);
  });

  it('leaves a listing without the attribute to title and text, as before', () => {
    const filter = createConfig({ url: 'x' }, ['nur tausch']).filter;

    expect(filter(listing(null))).toBe(true);
    expect(filter({ ...listing(null), description: 'Nur Tausch gegen 3 Zimmer.' })).toBe(false);
  });
});
