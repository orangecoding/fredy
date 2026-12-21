/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildHash } from '../../lib/utils.js';
import { mockFredy, providerConfig } from '../utils.js';
import * as provider from '../../lib/provider/versteigerungspool.js';

/**
 * Versteigerungspool (`versteigerungspool.de` and its 14 German regional state portals), read
 * from the Inertia.js `data-page` JSON over plain HTTP.
 *
 * The pipeline assertions are structural, so the same file runs against the recorded fixture
 * (`pnpm test:offline`) and against the live portal (`pnpm test`).
 */
const TEST_TIMEOUT = 120_000;
const similarityCache = { checkAndAddEntry: () => false };

/**
 * Build a minimal Inertia.js HTML page for unit tests.
 *
 * @param {any} props
 * @returns {string}
 */
function inertiaHtml(props) {
  const payload = JSON.stringify({ component: 'Test', props }).replace(/"/g, '&quot;');
  return `<!DOCTYPE html><html><body><div id="app" data-page="${payload}"></div></body></html>`;
}

describe('#versteigerungspool provider testsuite()', () => {
  /** @type {any[]} */
  let listings;

  beforeAll(async () => {
    const Fredy = await mockFredy();
    const job = { id: 'versteigerungspool', notificationAdapter: null, spatialFilter: null, specFilter: null };
    const fredy = new Fredy(
      provider.createConfig(providerConfig.versteigerungspool, []),
      job,
      provider.metaInformation.id,
      similarityCache,
    );
    listings = await fredy.execute();
  }, TEST_TIMEOUT);

  it('finds auctions with canonical links, titles, addresses and prices', () => {
    expect(listings.length).toBeGreaterThan(0);
    expect(new Set(listings.map((listing) => listing.link)).size).toBe(listings.length);
    for (const listing of listings) {
      expect(listing.link).toMatch(/^https:\/\/versteigerungspool\.de\/zwangsversteigerungen\/.+\.\d+$/);
      expect(listing.title).toBeTypeOf('string');
      expect(listing.address, listing.link).toBeTruthy();
      if (listing.price != null) expect(listing.price).toBeGreaterThan(1);
    }
  });

  it('starts no browser for it', () => {
    expect(provider.config.needsBrowser).toBe(false);
  });
});

describe('#versteigerungspool parseSearchPage()', () => {
  const active = { id: 1397896, title: 'Sechs-Zimmer-Wohnung', cancelled: false };
  const cancelled = { id: 1400000, title: 'Aufgehobene Wohnung', cancelled: true };

  it('reads court pages (props.auctions.data) and skips cancelled auctions', () => {
    const html = inertiaHtml({ auctions: { data: [active, cancelled] } });
    expect(provider.parseSearchPage(html)).toEqual([active]);
  });

  it('reads search pages (props.res.data) and skips cancelled auctions', () => {
    const html = inertiaHtml({ res: { data: [active, cancelled] } });
    expect(provider.parseSearchPage(html)).toEqual([active]);
  });

  it('returns null for missing or broken Inertia markup', () => {
    expect(provider.parseSearchPage('<html></html>')).toBeNull();
    expect(provider.parseSearchPage('<div id="app" data-page="{broken"></div>')).toBeNull();
    expect(provider.parseSearchPage(null)).toBeNull();
  });
});

describe('#versteigerungspool normalize()', () => {
  const card = {
    id: 1397896,
    title: 'Sechs-Zimmer-Wohnung mit Balkon und Dachterrasse',
    slug: 'sechs-zimmer-wohnung-mit-balkon-und-dachterrasse',
    link: '/zwangsversteigerungen/sechs-zimmer-wohnung-mit-balkon-und-dachterrasse.1397896',
    address: 'Jacobistraße 47, 79104 Freiburg im Breisgau',
    city: '79104 Freiburg im Breisgau',
    price: '780.000,00 €',
    timestamp: '2026-10-08T09:40:00.000000Z',
    firstImage: { url: 'https://upload.immobilienpool.de/immobilien/00/01/39/78/96/1.jpg' },
    cancelled: false,
    auctionDate: '13.01.2027, 09:00 Uhr',
    facts: [{ key: 'Amtsgericht Freiburg:', value: '791 K 15/26' }],
  };

  it('keeps the hash stable across price and auctionDate changes', () => {
    const first = provider.normalize(
      card,
      'https://versteigerungspool.de/amtsgerichte/freiburg.4387/zwangsversteigerungen',
    );
    const changed = provider.normalize(
      { ...card, price: '810.000,00 €', auctionDate: '20.02.2027, 10:00 Uhr' },
      'https://versteigerungspool.de/amtsgerichte/freiburg.4387/zwangsversteigerungen',
    );
    expect(changed.id).toBe(first.id);
    expect(changed.id).toBe(buildHash('1397896'));
    expect(provider.normalize({ ...card, id: 1446030 }).id).not.toBe(first.id);
  });

  it('ignores the 1 EUR placeholder Verkehrswert', () => {
    const listing = provider.normalize({ ...card, price: '1,00 €' });
    expect(listing.price).toBeNull();
    expect(listing.description).not.toContain('Verkehrswert');
  });

  it('preserves the regional host origin from the search URL', () => {
    const bw = provider.normalize(card, 'https://zvg-bw.de/amtsgerichte/freiburg.4387/zwangsversteigerungen');
    const bln = provider.normalize(card, 'https://zvbln.de/suche/zwangsversteigerungen.0/Berlin');
    expect(bw.link).toBe(
      'https://zvg-bw.de/zwangsversteigerungen/sechs-zimmer-wohnung-mit-balkon-und-dachterrasse.1397896',
    );
    expect(bln.link).toBe(
      'https://zvbln.de/zwangsversteigerungen/sechs-zimmer-wohnung-mit-balkon-und-dachterrasse.1397896',
    );
  });

  it('parses German numeric and word room counts from titles', () => {
    expect(provider.parseRoomsFromText('4-Zimmerwohnung')).toBe(4);
    expect(provider.parseRoomsFromText('3,5-Zimmer-Wohnung in Mitte')).toBe(3.5);
    expect(provider.parseRoomsFromText('2.5 Zi.-Wohnung')).toBe(2.5);
    expect(provider.parseRoomsFromText('Sechs-Zimmer-Wohnung mit Balkon')).toBe(6);
    expect(provider.parseRoomsFromText('Fünfzimmerwohnung und mehr')).toBe(5);
    expect(provider.parseRoomsFromText('Tiefgaragenstellplatz')).toBeNull();
  });

  it('normalizes card metadata and publishedAt timestamp', () => {
    const listing = provider.normalize(card, 'https://zvg-bw.de/amtsgerichte/freiburg.4387/zwangsversteigerungen');
    expect(listing).toMatchObject({
      price: 780000,
      rooms: 6,
      size: null,
      address: 'Jacobistraße 47, 79104 Freiburg im Breisgau',
      image: 'https://upload.immobilienpool.de/immobilien/00/01/39/78/96/1.jpg',
      publishedAt: Date.parse('2026-10-08T09:40:00.000000Z'),
    });
    expect(listing.description).toContain('Amtsgericht Freiburg: 791 K 15/26');
    expect(listing.description).toContain('Termin 13.01.2027, 09:00 Uhr');
    expect(listing.description).toContain('Preis ist der Verkehrswert');
  });
});

describe('#versteigerungspool details, URL lookup and activity probe', () => {
  afterEach(() => vi.restoreAllMocks());

  const auction = {
    id: 1397896,
    title: 'Sechs-Zimmer-Wohnung mit Balkon und Dachterrasse',
    slug: 'sechs-zimmer-wohnung-mit-balkon-und-dachterrasse',
    address: 'Jacobistraße 47, 79104 Freiburg im Breisgau',
    city: '79104 Freiburg im Breisgau',
    price: '780.000,00 €',
    fileNumber: '791 K 15/26',
    court: { title: 'Amtsgericht Freiburg' },
    header: {
      facts: [{ key: 'Versteigerungstermin', value: '13.01.2027, 09:00 Uhr' }],
    },
    cancelled: false,
    summary: '<p>6-Zimmer-Wohnung im Dachgeschoss.</p>',
    teaser: 'Zum Zwecke der Aufhebung der Gemeinschaft.',
    description: '<p>Energieeffizienzklasse C. Gepflegter Zustand.</p>',
    location: { content: '<p>Stadtteil Herdern.</p>' },
    features: {
      facts: [
        { key: 'Objekttyp', value: 'Fünfzimmerwohnung und mehr' },
        { key: 'Wohnfläche', value: '130 m²' },
        { key: 'Baujahr', value: 'ca. 1910' },
      ],
    },
    latlng: [48.0048576, 7.8626602],
    firstImage: { url: 'https://upload.immobilienpool.de/1.jpg', caption: '1' },
    images: [
      { url: 'https://upload.immobilienpool.de/1.jpg', caption: '1' },
      { url: 'https://upload.immobilienpool.de/2.jpg', caption: '2' },
    ],
  };

  it('enriches size, buildYear, energyClass, coordinates, images and description idempotently', () => {
    const base = provider.normalize(auction, 'https://zvg-bw.de/amtsgerichte/freiburg.4387/zwangsversteigerungen');
    const once = provider.withAuctionDetails(base, auction);
    const twice = provider.withAuctionDetails(once, auction);

    expect(once.size).toBe(130);
    expect(once.rooms).toBe(6);
    expect(once.buildYear).toBe(1910);
    expect(once.energyClass).toBe('C');
    expect(once.latitude).toBe(48.0048576);
    expect(once.longitude).toBe(7.8626602);
    expect(once.images).toHaveLength(2);
    expect(once.description).toContain('6-Zimmer-Wohnung im Dachgeschoss.');
    expect(once.description).toContain('Stadtteil Herdern.');
    expect(once.description).not.toContain('<p>');
    expect(twice.description).toBe(once.description);
  });

  it('falls back to Grundstücksfläche when Wohnfläche is absent', () => {
    const plot = {
      ...auction,
      features: { facts: [{ key: 'Grundstücksfläche', value: '642,5 m²' }] },
    };
    const enriched = provider.withAuctionDetails({ id: 'x', size: null, rooms: null }, plot);
    expect(enriched.size).toBe(642.5);
  });

  it('fetchDetails enriches a listing and keeps it unchanged on failure', async () => {
    const base = provider.normalize(auction, 'https://zvg-bw.de/amtsgerichte/freiburg.4387/zwangsversteigerungen');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(inertiaHtml({ auction })));
    const enriched = await provider.config.fetchDetails(base);
    expect(enriched.size).toBe(130);

    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('timeout'));
    expect(await provider.config.fetchDetails(base)).toEqual(base);
  });

  it('fetchListingByUrl returns an enriched listing and null for 404 or cancelled auctions', async () => {
    const url = 'https://zvg-bw.de/zwangsversteigerungen/sechs-zimmer-wohnung-mit-balkon-und-dachterrasse.1397896';
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(inertiaHtml({ auction })));
    const found = await provider.config.fetchListingByUrl(url);
    expect(found).toMatchObject({
      id: buildHash('1397896'),
      link: url,
      price: 780000,
      size: 130,
      rooms: 6,
      buildYear: 1910,
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('not found', { status: 404 }));
    expect(await provider.config.fetchListingByUrl(url)).toBeNull();

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(inertiaHtml({ auction: { ...auction, cancelled: true } })),
    );
    expect(await provider.config.fetchListingByUrl(url)).toBeNull();
  });

  it('activityProbe distinguishes active, gone/cancelled and transient errors', async () => {
    const url = 'https://zvg-bw.de/zwangsversteigerungen/sechs-zimmer-wohnung-mit-balkon-und-dachterrasse.1397896';
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(inertiaHtml({ auction })));
    expect(await provider.config.activityProbe(url)).toBe(1);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('gone', { status: 404 }));
    expect(await provider.config.activityProbe(url)).toBe(0);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('gone', { status: 410 }));
    expect(await provider.config.activityProbe(url)).toBe(0);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(inertiaHtml({ auction: { ...auction, cancelled: true } })),
    );
    expect(await provider.config.activityProbe(url)).toBe(0);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('<html>Maintenance</html>', { status: 200 }));
    expect(await provider.config.activityProbe(url)).toBe(-1);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('error', { status: 503 }));
    expect(await provider.config.activityProbe(url)).toBe(-1);

    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('network down'));
    expect(await provider.config.activityProbe(url)).toBe(-1);
  });

  it('getListings throws on page 1 errors and returns [] on later search pages', async () => {
    const page1 = 'https://versteigerungspool.de/suche/zwangsversteigerungen.0/Freiburg';
    const page2 = 'https://versteigerungspool.de/suche/zwangsversteigerungen.0/Freiburg?page=2';

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('error', { status: 500 }));
    await expect(provider.config.getListings(page1)).rejects.toThrow();

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('<html>broken</html>'));
    await expect(provider.config.getListings(page1)).rejects.toThrow();

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('error', { status: 500 }));
    await expect(provider.config.getListings(page2)).resolves.toEqual([]);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('<html>broken</html>'));
    await expect(provider.config.getListings(page2)).resolves.toEqual([]);
  });

  it('walks all pages of a court listing automatically and deduplicates repeated ids', async () => {
    const url = 'https://zvg-bw.de/amtsgerichte/freiburg.4387/zwangsversteigerungen';
    const a1 = { id: 1, title: 'Wohnung 1', cancelled: false };
    const a2 = { id: 2, title: 'Wohnung 2', cancelled: false };
    const a3 = { id: 3, title: 'Wohnung 3', cancelled: false };

    const spy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(inertiaHtml({ auctions: { data: [a1, a2], meta: { last_page: 2 } } })))
      .mockResolvedValueOnce(new Response(inertiaHtml({ auctions: { data: [a2, a3], meta: { last_page: 2 } } })));

    const items = await provider.config.getListings(url);
    expect(items.map((i) => i.id)).toEqual([1, 2, 3]);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls[1][0]).toBe(`${url}?page=2`);
  });

  it('keeps page 1 results when a later court page fails and skips ?page=2 on court URLs', async () => {
    const url = 'https://zvg-bw.de/amtsgerichte/freiburg.4387/zwangsversteigerungen';
    const a1 = { id: 1, title: 'Wohnung 1', cancelled: false };

    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(inertiaHtml({ auctions: { data: [a1], meta: { last_page: 2 } } })))
      .mockRejectedValueOnce(new Error('timeout'));
    expect((await provider.config.getListings(url)).map((i) => i.id)).toEqual([1]);

    const spy = vi.spyOn(globalThis, 'fetch');
    spy.mockClear();
    expect(await provider.config.getListings(`${url}?page=2`)).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });
});
