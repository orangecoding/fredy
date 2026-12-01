/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, vi } from 'vitest';
import { readFile } from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

vi.mock('../../lib/services/logger.js', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { parse } from '../../lib/services/extractor/parser/parser.js';
import { config, createConfig } from '../../lib/provider/kleinanzeigen.js';

/**
 * Ads by a business account, filtered by the seller's name
 * (https://github.com/orangecoding/fredy/issues/551). Mass advertisers such as prefab house
 * companies keep their name out of the ad text, but the search result shows it next to their logo.
 */
const FIXTURES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../testFixtures');
const html = await readFile(path.join(FIXTURES_DIR, 'kleinanzeigen.html'), 'utf-8');
const rows = parse(config.crawlContainer, config.crawlFields, html, 'kleinanzeigen.html') ?? [];

/** The company each result names in its logo's alt text, counted without the seller selector. */
const logoNames = [...html.matchAll(/alt="Logo des Unternehmens ([^"]+)"/g)].map((match) =>
  match[1].replaceAll('&amp;', '&'),
);

/**
 * A listing as the search result leaves it, with title and text that never name the seller.
 *
 * @param {string|null} seller
 */
const listing = (seller) => ({
  id: 'a',
  title: 'Lifetime 11 - Ihr Raumwunder für individuelle Wohnträume',
  description: 'Erleben Sie mit dem Lifetime 11 ein Zuhause, das auf 187 m² Wohnfläche viel Raum bietet.',
  link: 'https://www.kleinanzeigen.de/s-anzeige/lifetime-11/3587137737-208-3990',
  seller,
});

describe('kleinanzeigen seller', () => {
  it('reads the company name off every result by a business account, and none off the others', () => {
    expect(logoNames.length).toBeGreaterThan(5);
    expect(logoNames.length).toBeLessThan(rows.length);

    const sellers = rows.map((row) => row.seller).filter((seller) => seller != null);
    expect(sellers.sort()).toEqual([...logoNames].sort());
  });

  it('carries the name through normalize, and null for a private seller', () => {
    const normalized = rows.map((row) => config.normalize(row));

    expect(normalized.filter((item) => item.seller != null).length).toBe(logoNames.length);
    expect(normalized.every((item) => item.seller === null || typeof item.seller === 'string')).toBe(true);
  });

  it('drops an ad by the seller name alone', () => {
    for (const term of ['allkauf', 'Allkauf Haus', 'allkauf haus gmbh', '"allkauf"']) {
      expect(createConfig({ url: 'x' }, [term]).filter(listing('allkauf haus GmbH - Ost')), term).toBe(false);
    }
  });

  it('keeps an ad whose seller the blacklist does not name', () => {
    expect(createConfig({ url: 'x' }, ['allkauf']).filter(listing('Engel & Völkers Rheinland'))).toBe(true);
    expect(createConfig({ url: 'x' }, []).filter(listing('allkauf haus GmbH - Ost'))).toBe(true);
  });

  it('leaves an ad without a seller to title and text, as before', () => {
    const filter = createConfig({ url: 'x' }, ['allkauf']).filter;

    expect(filter(listing(null))).toBe(true);
    expect(filter({ ...listing(null), description: 'Mit allkauf Haus bauen Sie Ihr Traumhaus.' })).toBe(false);
  });
});
