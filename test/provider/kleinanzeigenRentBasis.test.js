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
import { config } from '../../lib/provider/kleinanzeigen.js';

/**
 * How the rent of a Kleinanzeigen flat relates to its charges
 * (https://github.com/orangecoding/fredy/issues/563). The price is the ad form's Kaltmiete field;
 * the ad page lists Nebenkosten, Heizkosten and Warmmiete beside it, and some private advertisers
 * type the warm rent into the Kaltmiete field.
 */
const FIXTURES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../testFixtures');
const readFixture = async (name) => readFile(path.join(FIXTURES_DIR, name), 'utf-8');

const LINK = '/s-anzeige/helle-2-zimmer-wohnung/1234-203-2096';

/**
 * The checked-in ad page with rent entries added to its attribute list, in the markup the live page
 * uses (checked 2026-12-21).
 *
 * @param {Record<string, string>} entries Label to value, e.g. `{ Warmmiete: '1.050 €' }`.
 * @returns {Promise<string>}
 */
async function adPageWith(entries) {
  const html = await readFixture('kleinanzeigen_detail.html');
  const markup = Object.entries(entries)
    .map(
      ([label, value]) =>
        `<li class="addetailslist--detail">\n    ${label}<span class="addetailslist--detail--value" >\n` +
        `        ${value}</span>\n</li>`,
    )
    .join('\n');
  const withEntries = html.replace(
    '<li class="addetailslist--detail">',
    `${markup}\n<li class="addetailslist--detail">`,
  );
  expect(withEntries).not.toBe(html);
  return withEntries;
}

/**
 * Run the detail fetch over an ad page with these entries, for a listing at this price.
 *
 * @param {number|null} price
 * @param {Record<string, string>} entries
 */
async function basisOf(price, entries) {
  puppeteerExtractor.mockResolvedValue(await adPageWith(entries));
  const enriched = await config.fetchDetails({ id: 'a', link: LINK, price }, null);
  return { chargesIncluded: enriched.chargesIncluded, charges: enriched.charges };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe('kleinanzeigen rent basis', () => {
  it('reads a cold rent and the charges up to the Warmmiete', async () => {
    expect(await basisOf(890, { Nebenkosten: '110 €', Heizkosten: '50 €', Warmmiete: '1.050 €' })).toEqual({
      chargesIncluded: false,
      charges: 160,
    });
  });

  // An ad whose Nebenkosten and Heizkosten do not add up to its Warmmiete (seen live): the Warmmiete
  // is what the advertiser asks for each month.
  it('takes the Warmmiete over the charges where the two disagree', async () => {
    expect(await basisOf(600, { Nebenkosten: '300 €', Heizkosten: '150 €', Warmmiete: '1.150 €' })).toEqual({
      chargesIncluded: false,
      charges: 550,
    });
  });

  it('reads a Warmmiete alone', async () => {
    expect(await basisOf(1000, { Warmmiete: '1.450 €' })).toEqual({ chargesIncluded: false, charges: 450 });
  });

  it('adds up the charges where the ad states no Warmmiete', async () => {
    expect(await basisOf(3900, { Nebenkosten: '600 €' })).toEqual({ chargesIncluded: false, charges: 600 });
    expect(await basisOf(640, { Nebenkosten: '80 €', Heizkosten: '60 €' })).toEqual({
      chargesIncluded: false,
      charges: 140,
    });
  });

  // A private advertiser who typed the warm rent into the Kaltmiete field.
  it('reads a Warmmiete equal to the price as a rent with the charges in it', async () => {
    expect(await basisOf(1330, { Nebenkosten: '180 €', Heizkosten: '5 €', Warmmiete: '1.330 €' })).toEqual({
      chargesIncluded: true,
      charges: 185,
    });
    expect(await basisOf(1330, { Warmmiete: '1.330 €' })).toEqual({ chargesIncluded: true, charges: undefined });
  });

  it('says nothing for a Warmmiete below the price', async () => {
    expect(await basisOf(1000, { Nebenkosten: '200 €', Warmmiete: '800 €' })).toEqual({
      chargesIncluded: undefined,
      charges: undefined,
    });
  });

  it('reads stated charges of 0 as nothing stated', async () => {
    expect(await basisOf(900, { Nebenkosten: '0 €', Heizkosten: '0 €' })).toEqual({
      chargesIncluded: undefined,
      charges: undefined,
    });
  });

  it('says nothing for an ad without any of the three, a sale among them', async () => {
    puppeteerExtractor.mockResolvedValue(await readFixture('kleinanzeigen_detail.html'));
    const enriched = await config.fetchDetails({ id: 'a', link: LINK, price: 195000 }, null);
    expect(enriched).not.toHaveProperty('chargesIncluded');
    expect(enriched).not.toHaveProperty('charges');
    // The attribute list around it is read as before.
    expect(enriched.buildYear).toBe(1968);
  });

  it('says nothing for a listing without a price', async () => {
    expect(await basisOf(null, { Nebenkosten: '110 €', Warmmiete: '1.050 €' })).toEqual({
      chargesIncluded: undefined,
      charges: undefined,
    });
  });

  it('reads the basis for a listing added by its url as well', async () => {
    const html = (await adPageWith({ Nebenkosten: '110 €', Heizkosten: '50 €', Warmmiete: '1.050 €' }))
      // The fixture is a sale; the url check needs the canonical link to name the ad that was asked for.
      .replace(
        /<link rel="canonical" href="[^"]*">/,
        `<link rel="canonical" href="https://www.kleinanzeigen.de${LINK}">`,
      )
      .replace(/(id="viewad-price"[^>]*>)[\s\S]*?(<\/h2>)/, '$1\n 890 €\n$2');
    puppeteerExtractor.mockResolvedValue(html);

    const listing = await config.fetchListingByUrl(`https://www.kleinanzeigen.de${LINK}`, null);

    expect(listing.price).toBe(890);
    expect(listing.chargesIncluded).toBe(false);
    expect(listing.charges).toBe(160);
  });
});
