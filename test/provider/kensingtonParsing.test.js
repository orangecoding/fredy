/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import * as cheerio from 'cheerio';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/services/logger.js', () => ({
  default: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));
vi.mock('../../lib/services/extractor/puppeteerExtractor.js', () => ({ default: vi.fn() }));

import puppeteerExtractor from '../../lib/services/extractor/puppeteerExtractor.js';
import sortByDate from '../../lib/services/queryStringMutator.js';
import * as provider from '../../lib/provider/kensington.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'testFixtures');

/** @param {string} name @returns {string} */
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

const SEARCH =
  'https://kensington-international.com/de/en/property-search?loc=Berlin%2C+Germany&searchText=Berlin&marketingType=buy&objectType=haus&minArea=130&maxPrice=850000&page=1';

/**
 * What the real extractor hands back: with a selector only that element's inner html, without one the
 * whole page. The offline fixture mock ignores the selector, which hid a details fetch that never saw
 * the exposé's <head>.
 *
 * @param {string} html the page the browser would load
 * @returns {(url: string, selector: string|null) => Promise<string>}
 */
const servesLikeTheBrowser = (html) => async (_url, selector) =>
  selector == null ? html : (cheerio.load(html)(selector).html() ?? '');

/**
 * A stand-in for the alive checker's browser that answers one page load.
 *
 * @param {number} status the http status of the exposé
 * @param {string} finalUrl where the page ends up
 */
const browserAnswering = (status, finalUrl) => {
  const page = {
    goto: vi.fn(async () => ({ status: () => status })),
    url: () => finalUrl,
    title: async () => 'KENSINGTON',
    close: vi.fn(async () => {}),
  };
  return { browser: { newPage: async () => page }, page };
};

const EXPOSE =
  'https://kensington-international.com/de/en/expose/platz-zum-leben-raum-zum-wachsen-familienhaus-in-grossziethen-KBBS26960';

/** The listings of the recorded search page, normalized as a job run normalizes them. */
const normalized = () =>
  provider.parseListings(fixture('kensington.html')).map((raw) => provider.config.normalize(raw));

beforeEach(() => {
  vi.mocked(puppeteerExtractor).mockReset();
});

describe('#kensington search page', () => {
  it('reads every card of the recorded page', () => {
    expect(provider.parseListings(fixture('kensington.html')).map((raw) => raw.id)).toEqual([
      'KBBS26960',
      'KHVL_246',
      'KBP_753',
      'KBSW23022',
      'KBP_600_D',
    ]);
  });

  it('normalizes a card into a complete listing', () => {
    const [listing] = normalized();

    expect(listing).toMatchObject({
      link: 'https://kensington-international.com/de/en/expose/platz-zum-leben-raum-zum-wachsen-familienhaus-in-grossziethen-KBBS26960',
      title: 'Platz zum Leben, Raum zum Wachsen! Familienhaus in Großziethen',
      price: 645000,
      size: 134,
      rooms: 5,
      // the postal code comes from the image's alt text, which geocodes better than "Germany, Schönefeld"
      address: '12529 Schönefeld',
      description: null,
    });
    expect(listing.id).toBeTypeOf('string');
    expect(listing.image).toBe(
      'https://images.kensington-international.com/object-images/KBBS26960_6569299-GF3ywuMyRDLZgNDUx6fTAibY-Aussen_Neu_-2/KBBS26960_6569299-GF3ywuMyRDLZgNDUx6fTAibY-Aussen_Neu_-2.w1200.webp',
    );
    expect(listing.images).toHaveLength(6);
  });

  it('builds the same picture url the exposé links in its JSON-LD', () => {
    const [listing] = normalized();
    expect(fixture('kensington_detail.html')).toContain(listing.image.replaceAll('/', '\\/'));
  });

  it('reads a price with decimals in the German notation the site uses', () => {
    expect(normalized().find((listing) => listing.link.endsWith('KBP_753')).price).toBe(2800);
  });

  it('copes with a card that lists no bathrooms and a lowercased exposé slug', () => {
    const listing = normalized().find((listing) => listing.link.endsWith('/kbsw23022'));
    expect(listing).toMatchObject({ rooms: 4, size: 145, address: '14109 Berlin / Wannsee', price: 729000 });
  });

  it('hashes the same card the same way on every run, and a new price differently', () => {
    const [first] = normalized();
    const [again] = normalized();
    expect(again.id).toBe(first.id);

    const [raw] = provider.parseListings(fixture('kensington.html'));
    expect(provider.config.normalize({ ...raw, price: '625.000 EUR' }).id).not.toBe(first.id);
  });

  it('falls back to the visible location when the alt text names no postal code', () => {
    const [raw] = provider.parseListings(fixture('kensington.html'));
    expect(provider.config.normalize({ ...raw, imageAlt: null }).address).toBe('Schönefeld');
  });

  it('reads a German card, rooms and all', () => {
    const html = `<div x-data="sortingDropdown"></div>
      <div data-property-id="KBP_1" data-card-image-alt="Immobilie zur Miete in 12159 Berlin" data-card-gallery-paths="[]">
        <div><span>Mietobjekt</span><img src="https://images.kensington-international.com/object-images/a/a.w425.webp"></div>
        <a href="/de/de/expose/wohnung-KBP_1"><span>Altbau  mit Balkon</span></a>
        <p>Deutschland, Berlin</p><p data-property-card-price="1">1.450,00 EUR</p>
        <span>3,5 Zimmer</span><span>1 Bad</span><span data-property-card-area="1">96 m²</span>
        <a href="/de/de/expose/wohnung-KBP_1">Alle Details</a>
      </div>`;
    const [listing] = provider.parseListings(html).map((raw) => provider.config.normalize(raw));
    expect(listing).toMatchObject({
      title: 'Altbau mit Balkon',
      link: 'https://kensington-international.com/de/de/expose/wohnung-KBP_1',
      price: 1450,
      rooms: 3.5,
      size: 96,
      address: '12159 Berlin',
      image: 'https://images.kensington-international.com/object-images/a/a.w425.webp',
    });
  });

  it('answers a page past the last one with no listings', () => {
    const empty = '<main><div x-data="searchFilter"></div><p>No Properties Found</p></main>';
    expect(provider.parseListings(empty)).toEqual([]);
  });

  it('reads a search on the German site in either language', async () => {
    vi.mocked(puppeteerExtractor).mockResolvedValue(fixture('kensington.html'));
    await expect(provider.config.getListings(SEARCH, null)).resolves.toHaveLength(5);
    await expect(
      provider.config.getListings('https://kensington-international.com/de/de/suche?searchText=Berlin&page=1', null),
    ).resolves.toHaveLength(5);
  });

  it.each([
    ['ch', 'https://kensington-international.com/ch/en/property-search?searchText=Zurich&page=1'],
    ['uk', 'https://kensington-international.com/uk/en/property-search?searchText=London&page=1'],
    ['es', 'https://kensington-international.com/es/es/buscar?page=1'],
  ])('refuses a search on the %s site, whose prices are not in euro', async (site, url) => {
    await expect(provider.config.getListings(url, null)).rejects.toThrow(
      new RegExp(`only searches on the German site.*this one is on /${site}/`),
    );
    expect(puppeteerExtractor).not.toHaveBeenCalled();
  });

  it('does not mistake a page that is no search result page for an empty one', async () => {
    vi.mocked(puppeteerExtractor).mockResolvedValue('<html><body>Just a moment...</body></html>');
    expect(provider.parseListings('<html><body>Just a moment...</body></html>')).toBeNull();
    await expect(provider.config.getListings(SEARCH, null)).rejects.toThrow(/search results/);
  });
});

describe('#kensington search url', () => {
  it('asks for "Newest first" in place of the sort a pasted search carries', () => {
    const url = new URL(
      provider.config.pageUrl(
        sortByDate(`${SEARCH}&sortField=preis&sortOrder=asc`, provider.config.sortByDateParam),
        2,
      ),
    );
    expect(url.searchParams.getAll('sortField')).toEqual(['verwaltung.techn.standVom']);
    expect(url.searchParams.getAll('sortOrder')).toEqual(['desc']);
    expect(url.searchParams.get('maxPrice')).toBe('850000');
    expect(url.searchParams.get('page')).toBe('2');
  });
});

describe('#kensington exposé', () => {
  it('adds the description, the postal address and the construction year', async () => {
    vi.mocked(puppeteerExtractor).mockImplementation(servesLikeTheBrowser(fixture('kensington_detail.html')));
    const [listing] = normalized();

    const enriched = await provider.config.fetchDetails({ ...listing, address: null }, null);

    expect(enriched.description).toMatch(/^Ein Zuhause für die ganze Familie/);
    expect(enriched.description).not.toContain('**');
    expect(enriched.address).toBe('12529 Schönefeld');
    expect(enriched.buildYear).toBe(2004);
    expect(enriched.link).toBe(listing.link);
    // the JSON-LD sits in the <head>, which a selector would cut off
    expect(puppeteerExtractor).toHaveBeenCalledWith(listing.link, null, expect.anything());
  });

  it('keeps the listing as it was when the exposé cannot be read', async () => {
    vi.mocked(puppeteerExtractor).mockImplementation(async () => {
      throw new Error('timeout');
    });
    const [listing] = normalized();
    expect(await provider.config.fetchDetails(listing, null)).toBe(listing);
  });

  it('reads the price the search card shows', () => {
    expect(provider.config.priceTracking.extract(fixture('kensington_detail.html'))).toBe(645000);
  });
});

describe('#kensington alive check', () => {
  it('runs in the browser, since Cloudflare challenges every plain request', () => {
    expect(provider.config.browserActivityProbe).toBeTypeOf('function');
    expect(provider.config.activityProbe).toBeUndefined();
  });

  it('reports an exposé that still loads as online', async () => {
    const { browser, page } = browserAnswering(200, EXPOSE);
    expect(await provider.config.browserActivityProbe(EXPOSE, browser)).toBe(1);
    expect(page.close).toHaveBeenCalled();
  });

  it('reports an exposé that answers "Property Not Found" (404) as removed', async () => {
    const { browser } = browserAnswering(404, EXPOSE);
    expect(await provider.config.browserActivityProbe(EXPOSE, browser)).toBe(0);
  });

  it('reports an exposé that now lands on another page as removed', async () => {
    const { browser } = browserAnswering(200, 'https://kensington-international.com/de/en/property-search');
    expect(await provider.config.browserActivityProbe(EXPOSE, browser)).toBe(0);
  });

  it('does not decide anything when the page is walled off', async () => {
    const { browser } = browserAnswering(403, EXPOSE);
    expect(await provider.config.browserActivityProbe(EXPOSE, browser)).toBe(-1);
  });
});
