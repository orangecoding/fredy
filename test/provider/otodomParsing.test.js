/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import {
  config,
  createConfig,
  fetchOtodomPage,
  metaInformation,
  parseDetailPage,
  parseSearchPage,
} from '../../lib/provider/otodom.js';

const URL = 'https://www.otodom.pl/pl/wyniki/sprzedaz/dom/malopolskie/krakow/krakow/krakow?ownerTypeSingleSelect=ALL';
const DETAIL_URL = 'https://www.otodom.pl/pl/oferta/dom-w-prusach-ID4ChDE';
const pageHtml = (items, page = 1, pages = 1) =>
  `<script id="__NEXT_DATA__">${JSON.stringify({
    props: { pageProps: { data: { searchAds: { items, pagination: { currentPage: page, totalPages: pages } } } } },
  })}</script>`;
const detailHtml = (ad) => `<script id="__NEXT_DATA__">${JSON.stringify({ props: { pageProps: { ad } } })}</script>`;
const advert = {
  id: 68229614,
  title: 'Dom w Prusach',
  slug: 'dom-w-prusach-ID4ChDE',
  transaction: 'SELL',
  totalPrice: { value: 1050000, currency: 'PLN' },
  areaInSquareMeters: 97.18,
  roomsNumber: 'FOUR',
  dateCreated: '2026-07-20T18:26:07Z',
  images: [{ url: 'https://ireland.apollo.olxcdn.com/v1/files/abc/image' }],
  location: {
    address: { street: { name: 'ul. Stary Gościniec', number: null }, city: null },
    reverseGeocoding: {
      locations: [
        { locationLevel: 'voivodeship', name: 'małopolskie' },
        { locationLevel: 'city_or_village', name: 'Prusy' },
      ],
    },
  },
};
const detailAd = {
  id: 68229614,
  title: 'Dom w Prusach',
  slug: 'dom-w-prusach-ID4ChDE',
  status: 'active',
  shouldShowExpiredAdPage: false,
  description: '<p>Przestronny dom z ogrodem.</p><p>Cicha okolica.</p>',
  createdAt: '2026-07-20T18:26:07Z',
  adCategory: { id: 101, name: 'HOUSE', type: 'SELL' },
  price: { type: 'VISIBLE' },
  characteristics: [
    { key: 'price', value: '1050000', currency: 'PLN' },
    { key: 'm', value: '97.18', currency: '' },
    { key: 'rooms_num', value: '4', currency: '' },
    { key: 'build_year', value: '2024', currency: '' },
  ],
  target: {
    Price: 1050000,
    Area: '97.18',
    Rooms_num: ['4'],
    Build_year: '2024',
    OfferType: 'sprzedaz',
    hidePrice: '0',
  },
  location: {
    coordinates: { latitude: 50.1234, longitude: 20.0567 },
    address: { street: { name: 'ul. Stary Gościniec', number: null }, city: null },
    reverseGeocoding: {
      locations: [
        { locationLevel: 'voivodeship', name: 'małopolskie' },
        { locationLevel: 'city_or_village', name: 'Prusy' },
      ],
    },
  },
  images: [
    { url: 'https://ireland.apollo.olxcdn.com/v1/files/photo1/image', isFloorPlan: false },
    { url: 'https://ireland.apollo.olxcdn.com/v1/files/plan1/image', isFloorPlan: true },
  ],
};
const response = (items, page = 1, pages = 1) => ({
  ok: true,
  status: 200,
  text: async () => pageHtml(items, page, pages),
});
const detailResponse = (ad) => ({ ok: true, status: 200, text: async () => detailHtml(ad) });
afterEach(() => vi.unstubAllGlobals());

describe('Otodom search payload', () => {
  it('reads real recorded pages and distinguishes a valid empty result', async () => {
    for (const file of ['otodom.html', 'otodom_page2.html']) {
      const parsed = parseSearchPage(
        await readFile(new globalThis.URL(`../testFixtures/${file}`, import.meta.url), 'utf8'),
      );
      expect(parsed.items.length).toBeGreaterThan(0);
      expect(parsed.pagination.totalPages).toBe(2);
      for (const item of parsed.items) {
        const listing = config.normalize(item);
        expect(listing.link).toMatch(/^https:\/\/www.otodom.pl\/pl\/oferta\//);
        expect(listing.currency).toBe('PLN');
      }
      expect(parsed.items.some((item) => config.normalize(item).image != null)).toBe(true);
    }
    expect(parseSearchPage(pageHtml([])).items).toEqual([]);
  });

  it.each(['', '<html>403 ERROR</html>', '<script id="__NEXT_DATA__">{</script>', pageHtml(null)])(
    'rejects a missing or changed payload: %s',
    (html) => expect(() => parseSearchPage(html)).toThrow(/valid search payload/),
  );

  it('keeps numeric values, Polish addresses, images, dates, and canonical links', () => {
    const listing = config.normalize(advert);
    expect(listing).toMatchObject({
      price: 1050000,
      currency: 'PLN',
      size: 97.18,
      rooms: 4,
      address: 'Stary Gościniec, Prusy, małopolskie',
      link: DETAIL_URL,
      publishedAt: Date.parse(advert.dateCreated),
      image: 'https://ireland.apollo.olxcdn.com/v1/files/abc/image',
      images: [{ url: 'https://ireland.apollo.olxcdn.com/v1/files/abc/image' }],
    });
    expect(config.normalize(advert).id).toBe(listing.id);
    // Price is part of the hash so _splitOffPriceChanges detects scrape-time drops.
    expect(config.normalize({ ...advert, totalPrice: { value: 1000000, currency: 'PLN' } }).id).not.toBe(listing.id);
    expect(config.normalize({ ...advert, hidePrice: true }).price).toBeNull();
    expect(config.normalize({ ...advert, roomsNumber: 'MORE' }).rooms).toBe(11);
    expect(config.normalize({ ...advert, location: null }).address).toBeNull();
    expect(config.normalize({ ...advert, slug: '//evil.example' }).link).toBeNull();
  });

  it('supports legacy image sizes, keeps al./os./pl. prefixes, and falls back to district when street is missing', () => {
    const legacy = config.normalize({
      ...advert,
      images: [{ large: 'https://cdn.example/large.jpg' }, { medium: 'https://cdn.example/med.jpg' }],
      location: {
        address: { street: { name: 'al. Pokoju', number: '12' }, city: { name: 'Kraków' } },
        reverseGeocoding: { locations: [{ locationLevel: 'voivodeship', name: 'małopolskie' }] },
      },
    });
    expect(legacy.image).toBe('https://cdn.example/large.jpg');
    expect(legacy.images).toHaveLength(2);
    expect(legacy.address).toBe('al. Pokoju 12, Kraków, małopolskie');

    const districtFallback = config.normalize({
      ...advert,
      location: {
        address: { street: null, city: { name: 'Kraków' } },
        reverseGeocoding: {
          locations: [
            { locationLevel: 'voivodeship', name: 'małopolskie' },
            { locationLevel: 'city_or_village', name: 'Kraków' },
            { locationLevel: 'district', name: 'Krowodrza' },
          ],
        },
      },
    });
    expect(districtFallback.address).toBe('Krowodrza, Kraków, małopolskie');
  });

  it('extracts monthly administrative charges on rentals only', () => {
    const rent = config.normalize({
      ...advert,
      transaction: 'RENT',
      totalPrice: { value: 3000, currency: 'PLN' },
      rentPrice: { value: 650, currency: 'PLN' },
    });
    expect(rent.charges).toBe(650);
    expect(rent.chargesIncluded).toBe(false);

    const saleWithFee = config.normalize({
      ...advert,
      transaction: 'SELL',
      rentPrice: { value: 650, currency: 'PLN' },
    });
    expect(saleWithFee.charges).toBeUndefined();
    expect(saleWithFee.chargesIncluded).toBeUndefined();

    const euroRentFee = config.normalize({
      ...advert,
      transaction: 'RENT',
      rentPrice: { value: 150, currency: 'EUR' },
    });
    expect(euroRentFee.charges).toBeUndefined();
  });

  it('keeps URLs and blacklists isolated between simultaneous configurations', () => {
    const first = createConfig({ url: URL }, ['prusy']);
    const second = createConfig({ url: `${URL}&priceMax=2000000` }, []);
    expect(first).not.toBe(second);
    expect(first.url).toBe(URL);
    expect(first.filter({ title: 'Dom Prusy' })).toBe(false);
    expect(second.filter({ title: 'Dom Prusy' })).toBe(true);
    expect(config.url).toBeNull();
    expect(config.filter).toBeUndefined();
    expect(metaInformation).toMatchObject({ id: 'otodom', countries: ['pl'], currency: 'PLN' });
  });
});

describe('Otodom retrieval', () => {
  it('reads page one first, preserving filters and sorts, deduplicating, and omitting development ranges', async () => {
    const development = { ...advert, id: 2, slug: 'investment-ID2', totalPrice: null, investmentUnitsNumber: 5 };
    const onRequest = { ...advert, id: 3, slug: 'on-request-ID3', totalPrice: null };
    const fetch = vi.fn().mockResolvedValueOnce(response([advert, development, advert, onRequest], 1, 2));
    vi.stubGlobal('fetch', fetch);
    const items = await config.getListings(config.pageUrl(`${URL}&page=9&by=PRICE&priceMax=2000000`, 1));
    expect(items.map((item) => item.id)).toEqual([advert.id, 3]);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [input, options] = fetch.mock.calls[0];
    const url = new globalThis.URL(input);
    expect(url.searchParams.get('page')).toBe('1');
    expect(url.searchParams.get('ownerTypeSingleSelect')).toBe('ALL');
    expect(url.searchParams.get('priceMax')).toBe('2000000');
    expect(url.searchParams.get('by')).toBe('LATEST');
    expect(url.searchParams.get('direction')).toBe('DESC');
    expect(options.redirect).toBe('manual');
    expect(options.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    'https://www.otodom.pl/pl/wyniki/sprzedaz/mieszkanie/malopolskie/krakow',
    'https://www.otodom.pl/pl/wyniki/wynajem/mieszkanie/malopolskie/krakow',
    'https://www.otodom.pl/pl/wyniki/wynajem/dom/malopolskie/krakow',
    'https://www.otodom.pl/pl/wyniki/sprzedaz/dzialka/malopolskie/krakow',
    'https://www.otodom.pl/pl/wyniki/wynajem/pokoj/malopolskie/krakow',
    'https://www.otodom.pl/pl/wyniki/sprzedaz/mieszkanie,rynek-pierwotny/malopolskie/krakow',
  ])('accepts Polish buy and rent categories: %s', async (searchUrl) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([advert])));
    expect(await config.getListings(searchUrl)).toHaveLength(1);
  });

  it('skips adverts priced in another currency instead of failing the run', async () => {
    const euro = { ...advert, id: 4, slug: 'dom-w-euro-ID4', totalPrice: { value: 250000, currency: 'EUR' } };
    const hidden = { ...advert, id: 5, slug: 'dom-ukryty-ID5', hidePrice: true, totalPrice: null };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([advert, euro, hidden])));
    expect((await config.getListings(URL)).map((item) => item.id)).toEqual([advert.id, hidden.id]);
  });

  it('follows safe same-host HTTPS redirects and refuses cross-host redirects', async () => {
    const moved = { ok: false, status: 308, headers: new Headers({ location: '/pl/wyniki/sprzedaz/dom/cala-polska' }) };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(moved)
      .mockResolvedValueOnce(response([advert]));
    vi.stubGlobal('fetch', fetch);
    expect(await config.getListings(URL)).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(2);

    const evil = { ok: false, status: 302, headers: new Headers({ location: 'https://evil.example/pl/wyniki' }) };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(evil));
    await expect(fetchOtodomPage(URL)).rejects.toThrow(/unsupported URL/);
  });

  it('reads the page pageUrl names and treats out-of-range later pages as empty', async () => {
    const fetch = vi.fn().mockResolvedValue(response([{ ...advert, id: 7, slug: 'dom-ID7' }], 3, 5));
    vi.stubGlobal('fetch', fetch);
    expect((await config.getListings(config.pageUrl(URL, 3))).map((item) => item.id)).toEqual([7]);
    expect(new globalThis.URL(fetch.mock.calls[0][0]).searchParams.get('page')).toBe('3');

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([advert], 2, 2)));
    expect(await config.getListings(config.pageUrl(URL, 3))).toEqual([]);
  });

  it('fails on a later-page HTTP failure and rejects mismatched page 1 pagination', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 403, statusText: 'Forbidden' }));
    await expect(config.getListings(config.pageUrl(URL, 2))).rejects.toThrow('Otodom search failed: 403 Forbidden');

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([advert], 3, 5)));
    await expect(config.getListings(URL)).rejects.toThrow('Otodom returned page 3 instead of 1.');
  });

  it.each([
    'https://evil.example/pl/wyniki/sprzedaz/dom/krakow',
    'http://www.otodom.pl/pl/wyniki/sprzedaz/dom/krakow',
    'https://www.otodom.pl/pl/oferta/dom-w-prusach-ID4ChDE',
  ])('refuses unsupported URLs: %s', async (url) => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(config.getListings(url)).rejects.toThrow(/buy and rent searches/);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('Otodom details, manual URL import, and price tracking', () => {
  it('parses the recorded detail fixture', async () => {
    const html = await readFile(new globalThis.URL('../testFixtures/otodom_detail.html', import.meta.url), 'utf8');
    const ad = parseDetailPage(html);
    expect(ad).not.toBeNull();
    expect(ad.id).toBeTruthy();
  });

  it('enriches a listing with description, floor-plan-first gallery, coordinates, and build year', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(detailResponse(detailAd)));
    const base = config.normalize(advert);
    const enriched = await config.fetchDetails(base);
    expect(enriched.description).toBe('Przestronny dom z ogrodem.\nCicha okolica.');
    expect(enriched.images).toEqual([
      { url: 'https://ireland.apollo.olxcdn.com/v1/files/plan1/image', floorPlan: true },
      { url: 'https://ireland.apollo.olxcdn.com/v1/files/photo1/image' },
    ]);
    expect(enriched.latitude).toBe(50.1234);
    expect(enriched.longitude).toBe(20.0567);
    expect(enriched.buildYear).toBe(2024);
  });

  it('falls back to the original listing when detail fetch fails or advert is expired', async () => {
    const base = config.normalize(advert);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    expect(await config.fetchDetails(base)).toBe(base);

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(detailResponse({ ...detailAd, shouldShowExpiredAdPage: true })));
    expect(await config.fetchDetails(base)).toBe(base);
  });

  it('detects new-build development project URLs', () => {
    expect(config.isProjectUrl('https://www.otodom.pl/pl/inwestycja/nowe-osiedle-ID123')).toBe(true);
    expect(config.isProjectUrl('https://otodom.pl/pl/inwestycja/nowe-osiedle-ID123')).toBe(true);
    expect(config.isProjectUrl(DETAIL_URL)).toBe(false);
    expect(config.isProjectUrl('not-a-url')).toBe(false);
  });

  it('imports a single advert by URL matching the search-card id and link', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(detailResponse(detailAd)));
    const imported = await config.fetchListingByUrl(DETAIL_URL);
    const fromSearch = config.normalize(advert);
    expect(imported).not.toBeNull();
    expect(imported.id).toBe(fromSearch.id);
    expect(imported.link).toBe(fromSearch.link);
    expect(imported.price).toBe(1050000);
    expect(imported.size).toBe(97.18);
    expect(imported.rooms).toBe(4);
    expect(imported.buildYear).toBe(2024);
    expect(imported.latitude).toBe(50.1234);
    expect(imported.description).toContain('Przestronny dom');

    expect(await config.fetchListingByUrl('https://www.otodom.pl/pl/inwestycja/projekt-ID1')).toBeNull();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(detailResponse({ ...detailAd, status: 'outdated' })));
    expect(await config.fetchListingByUrl(DETAIL_URL)).toBeNull();
  });

  it('probes the asking price without a browser and returns null for hidden, foreign-currency, or archived ads', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(detailResponse(detailAd)));
    expect(await config.priceTracking.probe({ link: DETAIL_URL })).toBe(1050000);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(detailResponse({ ...detailAd, target: { ...detailAd.target, hidePrice: '1' } })),
    );
    expect(await config.priceTracking.probe({ link: DETAIL_URL })).toBeNull();

    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          detailResponse({ ...detailAd, characteristics: [{ key: 'price', value: '250000', currency: 'EUR' }] }),
        ),
    );
    expect(await config.priceTracking.probe({ link: DETAIL_URL })).toBeNull();

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 410, text: async () => '' }));
    expect(await config.priceTracking.probe({ link: DETAIL_URL })).toBeNull();
  });
});
