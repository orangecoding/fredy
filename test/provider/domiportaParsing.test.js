/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import {
  config,
  createConfig,
  fetchDomiportaPage,
  metaInformation,
  parseDetailPage,
  parseSearchPage,
} from '../../lib/provider/domiporta.js';

const URL = 'https://www.domiporta.pl/dom/sprzedam/malopolskie/krakow';
const advert = {
  '@type': ['Product', 'RealEstateListing'],
  name: 'Przestronny dom 280 m² z garażem i ogrodem w Nowej Hucie: Kraków Nowa Huta: ul. Stare Wiślisko',
  description: 'Dom szeregowy narożny w stanie deweloperskim, 5 sypialni.',
  image: 'https://galeria.domiporta.pl/pictures/big/14/e3/74/dom.jpg',
  datePosted: '2025-05-14',
  url: 'https://www.domiporta.pl/nieruchomosci/sprzedam-dom-krakow-nowa-huta-ul-stare-wislisko-280m2/155818899',
  offers: {
    '@type': 'Offer',
    price: 2175000,
    priceCurrency: 'PLN',
    itemOffered: {
      '@type': 'Accommodation',
      numberOfRooms: 6,
      floorSize: { '@type': 'QuantitativeValue', value: 280 },
      address: {
        '@type': 'PostalAddress',
        addressLocality: 'Kraków',
        addressRegion: 'małopolskie',
        streetAddress: 'ul. Stare Wiślisko',
        addressCountry: 'PL',
      },
    },
  },
};
const withUnit = (id, overrides = {}) => ({
  ...advert,
  name: 'Nowe mieszkanie dwupokojowe: Kraków Bronowice: Gabrieli Zapolskiej 21',
  url: `https://www.domiporta.pl/nowe/ogloszenie/tertio_zapolskiej_krakow-bronowice_${id}`,
  ...overrides,
});
const withId = (id, overrides = {}) => ({
  ...advert,
  url: `https://www.domiporta.pl/nieruchomosci/sprzedam-dom-krakow/${id}`,
  ...overrides,
});
const pageHtml = (items, nextPage = null) => {
  const list = items.length
    ? `<script type="application/ld+json">${JSON.stringify({
        '@context': 'https://schema.org',
        '@graph': [
          { '@type': 'WebPage' },
          { '@type': 'ItemList', itemListElement: items.map((item, index) => ({ position: index + 1, item })) },
        ],
      })}</script>`
    : '';
  const link = nextPage ? `<a href="/dom/sprzedam/malopolskie/krakow?PageNumber=${nextPage}">${nextPage}</a>` : '';
  return `<body class="listing-page">${list}<div class="listing__container">${link}</div></body>`;
};
const response = (items, nextPage = null) => ({ ok: true, text: async () => pageHtml(items, nextPage) });
afterEach(() => vi.unstubAllGlobals());

describe('Domiporta search page', () => {
  it('reads real recorded pages and distinguishes a valid empty result', async () => {
    for (const file of ['domiporta.html', 'domiporta_page2.html']) {
      const parsed = parseSearchPage(
        await readFile(new globalThis.URL(`../testFixtures/${file}`, import.meta.url), 'utf8'),
      );
      expect(parsed.items.length).toBeGreaterThan(0);
      expect(parsed.linkedPages.includes(2)).toBe(file === 'domiporta.html');
      for (const item of parsed.items) {
        const listing = config.normalize(item);
        expect(listing.link).toMatch(
          /^https:\/\/www.domiporta.pl\/(?:nieruchomosci\/[\w-]+\/\d+|nowe\/ogloszenie\/[\w-]+_\d+)$/,
        );
        expect(listing.currency).toBe('PLN');
        expect(listing.publishedAt).toBeTypeOf('number');
      }
    }
    expect(parseSearchPage(pageHtml([])).items).toEqual([]);
  });

  it.each([
    '',
    '<html>403 ERROR</html>',
    `<script type="application/ld+json">${JSON.stringify({ '@type': 'ItemList', itemListElement: 'none' })}</script>`,
    // A list whose entries are no Domiporta adverts is a changed page, not a search with nothing new.
    `<script type="application/ld+json">${JSON.stringify({
      '@type': 'ItemList',
      itemListElement: [{ item: { url: 'https://elsewhere.example/oferta/1' } }],
    })}</script>`,
  ])('rejects a missing or changed page: %s', (html) =>
    expect(() => parseSearchPage(html)).toThrow(/valid search page/),
  );

  it("reads the advert off the page's schema.org listing", () => {
    const listing = config.normalize(advert);
    expect(listing).toMatchObject({
      // Domiporta appends the place to the headline; the district in it belongs to the address.
      title: 'Przestronny dom 280 m² z garażem i ogrodem w Nowej Hucie',
      link: 'https://www.domiporta.pl/nieruchomosci/sprzedam-dom-krakow-nowa-huta-ul-stare-wislisko-280m2/155818899',
      price: 2175000,
      currency: 'PLN',
      size: 280,
      rooms: 6,
      address: 'Stare Wiślisko, Nowa Huta, Kraków, małopolskie',
      description: 'Dom szeregowy narożny w stanie deweloperskim, 5 sypialni.',
      // Midnight in Poland, which is summer time in May.
      publishedAt: Date.UTC(2025, 4, 13, 22),
      image: 'https://galeria.domiporta.pl/pictures/big/14/e3/74/dom.jpg',
    });
    // Price is part of the hash so _splitOffPriceChanges tracks scrape-time price drops.
    expect(config.normalize({ ...advert, offers: { ...advert.offers, price: 1990000 } }).id).not.toBe(listing.id);
    expect(config.normalize({ ...advert, name: 'Dom: z ogrodem' }).title).toBe('Dom: z ogrodem');
    expect(config.normalize({ ...advert, offers: { ...advert.offers, price: null } }).price).toBeNull();
    expect(config.normalize({ ...advert, offers: { price: 1 } })).toMatchObject({
      size: null,
      rooms: null,
      address: null,
    });
    expect(config.normalize({ ...advert, datePosted: '2025-02-30' }).publishedAt).toBeUndefined();
    expect(config.normalize({ ...advert, description: 'Dom&nbsp;z ogrodem &amp;\n garażem' }).description).toBe(
      'Dom z ogrodem & garażem',
    );
    expect(config.normalize({ ...advert, url: 'https://evil.example/nieruchomosci/x/1' }).link).toBeNull();
    expect(config.normalize({ ...advert, image: 'http://plain.example/a.jpg' }).image).toBeNull();
  });

  it('moves the place out of the title and into the address, with or without a street', () => {
    const withoutStreet = (name) =>
      config.normalize({
        ...advert,
        name,
        offers: {
          ...advert.offers,
          itemOffered: {
            ...advert.offers.itemOffered,
            address: { addressLocality: 'Kraków', addressRegion: 'małopolskie' },
          },
        },
      });
    expect(withoutStreet('Dom na sprzedaż: Kraków Zwierzyniec Wola Justowska')).toMatchObject({
      title: 'Dom na sprzedaż, Zwierzyniec Wola Justowska, Kraków',
      address: 'Zwierzyniec Wola Justowska, Kraków, małopolskie',
    });
    // A colon in the headline itself stays.
    expect(withoutStreet('Dom: 5 pokoi: Kraków Podgórze')).toMatchObject({
      title: 'Dom: 5 pokoi',
      address: 'Podgórze, Kraków, małopolskie',
    });
    expect(withoutStreet('Mieszkanie: Kraków Podgórze Duchackie Podgórze Duchackie').address).toBe(
      'Podgórze Duchackie, Kraków, małopolskie',
    );
    expect(withoutStreet('Dom na sprzedaż: Kraków Dębniki, Dębniki')).toMatchObject({
      title: 'Dom na sprzedaż, Dębniki, Kraków',
      address: 'Dębniki, Kraków, małopolskie',
    });
  });

  it("keeps a development's flats, numbered apart from the adverts", () => {
    const unit = withUnit(668256);
    const listing = config.normalize(unit);
    expect(listing.link).toBe('https://www.domiporta.pl/nowe/ogloszenie/tertio_zapolskiej_krakow-bronowice_668256');
    expect(listing.id).not.toBe(config.normalize(withId(668256)).id);
    expect(config.normalize({ ...unit, url: 'https://www.domiporta.pl/nowe/inwestycje/x' }).link).toBeNull();
  });

  it('keeps URLs and blacklists isolated between simultaneous configurations', () => {
    const first = createConfig({ url: URL }, ['garaż']);
    const second = createConfig({ url: `${URL}?Price.To=2000000` }, []);
    expect(first).not.toBe(second);
    expect(first.url).toBe(URL);
    expect(first.filter({ title: 'Dom garaż' })).toBe(false);
    expect(second.filter({ title: 'Dom garaż' })).toBe(true);
    expect(config.url).toBeNull();
    expect(config.filter).toBeUndefined();
    expect(metaInformation).toMatchObject({ id: 'domiporta', countries: ['pl'], currency: 'PLN' });
  });
});

describe('Domiporta retrieval', () => {
  it('reads page one first, keeps filters, sorts newest first, deduplicates and skips other currencies', async () => {
    const euro = withId(4, { offers: { ...advert.offers, priceCurrency: 'EUR' } });
    const fetch = vi.fn().mockResolvedValueOnce(response([advert, withId(2), advert, euro, withId(3)], 2));
    vi.stubGlobal('fetch', fetch);
    // A page number copied into the saved URL does not decide where a run starts.
    const items = await config.getListings(
      config.pageUrl(
        'https://domiporta.pl/dom/sprzedam/malopolskie/krakow?PageNumber=7&SortingOrderDirection=PriceAscending&Price.To=2500000',
        1,
      ),
    );
    expect(items.map((item) => item.url)).toEqual([advert.url, withId(2).url, withId(3).url]);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [input, options] = fetch.mock.calls[0];
    const url = new globalThis.URL(input);
    expect(url.hostname).toBe('www.domiporta.pl');
    expect(url.searchParams.get('PageNumber')).toBe('1');
    expect(url.searchParams.get('SortingOrderDirection')).toBe('InsertionDateDescending');
    expect(url.searchParams.get('Price.To')).toBe('2500000');
    expect(options.redirect).toBe('manual');
    expect(options.signal).toBeInstanceOf(AbortSignal);
  });

  it('keeps a page of development flats', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(response([withUnit(2), withUnit(3)], 3));
    vi.stubGlobal('fetch', fetch);
    expect(await config.getListings(config.pageUrl(URL, 2))).toHaveLength(2);
    expect(new globalThis.URL(fetch.mock.calls[0][0]).searchParams.get('PageNumber')).toBe('2');
  });

  it('reads a later page that redirects to the last one, in Domiporta’s real format, as empty', async () => {
    const filteredUrl = `${URL}?Price.From=1000000&Price.To=1500000`;
    const moved = {
      ok: false,
      status: 301,
      statusText: 'Moved',
      headers: new Headers({
        location: `${URL}?Price.From=1000000&Price.To=1500000&PageNumber=2&SortingOrder=InsertionDate`,
      }),
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(moved));
    expect(await config.getListings(config.pageUrl(filteredUrl, 3))).toEqual([]);
  });

  it.each([
    'https://www.domiporta.pl/login',
    'https://www.domiporta.pl/dom/sprzedam/inny-miasto?PageNumber=1&SortingOrder=InsertionDate',
    `${URL}?Price.To=999999&PageNumber=1&SortingOrder=InsertionDate`,
  ])('reads a later page that redirects elsewhere as empty: %s', async (location) => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce({ ok: false, status: 302, statusText: 'Found', headers: new Headers({ location }) }),
    );
    expect(await config.getListings(config.pageUrl(URL, 2))).toEqual([]);
  });

  it('follows safe same-host redirects on page 1 and rejects cross-host redirects', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 301,
        statusText: 'Moved',
        headers: new Headers({ location: `${URL}?PageNumber=1` }),
      })
      .mockResolvedValueOnce(response([advert]));
    vi.stubGlobal('fetch', fetch);
    expect(await config.getListings('https://www.domiporta.pl/dom/sprzedam/krakow')).toEqual([advert]);
    expect(fetch).toHaveBeenCalledTimes(2);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 302,
        statusText: 'Found',
        headers: new Headers({ location: 'https://evil.example/dom/sprzedam/krakow' }),
      }),
    );
    await expect(fetchDomiportaPage(URL)).rejects.toThrow(/unsupported URL/);
  });

  it('reads an empty page as empty', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([])));
    expect(await config.getListings(URL)).toEqual([]);
  });

  it('fails on a later-page HTTP failure, which the pipeline turns into the end of the walk', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 403, statusText: 'Forbidden' }));
    await expect(config.getListings(config.pageUrl(URL, 2))).rejects.toThrow('Domiporta search failed: 403 Forbidden');
  });

  it.each([
    'https://www.domiporta.pl/dom/sprzedam/malopolskie/krakow',
    'https://www.domiporta.pl/dom/wynajme/malopolskie/krakow',
    'https://www.domiporta.pl/mieszkanie/sprzedam/malopolskie/krakow',
    'https://www.domiporta.pl/mieszkanie/wynajme/malopolskie/krakow',
    'https://www.domiporta.pl/dzialka/sprzedam/malopolskie/krakow',
    'https://www.domiporta.pl/pokoj/wynajme/malopolskie/krakow',
    'https://www.domiporta.pl/lokal/sprzedam/malopolskie/krakow',
  ])('accepts a supported search URL: %s', async (url) => {
    const fetch = vi.fn().mockResolvedValue(response([advert]));
    vi.stubGlobal('fetch', fetch);
    expect(await config.getListings(url)).toEqual([advert]);
    expect(new globalThis.URL(fetch.mock.calls[0][0]).pathname).toBe(new globalThis.URL(url).pathname);
  });

  it.each([
    'https://evil.example/dom/sprzedam/malopolskie/krakow',
    'http://www.domiporta.pl/dom/sprzedam/malopolskie/krakow',
    'https://www.domiporta.pl/nowe/inwestycje?CategoryName=mieszkania',
  ])('refuses unsupported URLs: %s', async (url) => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(config.getListings(url)).rejects.toThrow(/real estate searches/);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('Domiporta details, manual URL import, and price tracking', () => {
  const DETAIL_URL = advert.url;
  const detailLd = {
    '@context': 'https://schema.org',
    '@type': 'RealEstateListing',
    name: advert.name,
    description: advert.description,
    datePosted: advert.datePosted,
    url: DETAIL_URL,
    image: [
      'https://galeria.domiporta.pl/pictures/big/14/e3/74/dom.jpg',
      'https://galeria.domiporta.pl/pictures/big/14/e3/74/dom2.jpg',
    ],
    address: advert.offers.itemOffered.address,
    offers: { '@type': 'Offer', price: '2175000', priceCurrency: 'PLN' },
    itemOffered: {
      '@type': 'House',
      yearBuilt: 2021,
      floorSize: { '@type': 'QuantitativeValue', value: 280 },
      geo: { '@type': 'GeoCoordinates', latitude: 50.0712, longitude: 20.0345 },
    },
  };
  const detailHtml = (ld = detailLd, extra = '') =>
    `<html><script type="application/ld+json">${JSON.stringify(ld)}</script><div class="description__panel">Pełny opis nieruchomości z ogrodem.</div><ul><li>Liczba pokoi 6</li>${extra}</ul></html>`;

  it('parses the recorded detail fixture', async () => {
    const html = await readFile(new globalThis.URL('../testFixtures/domiporta_detail.html', import.meta.url), 'utf8');
    const detail = parseDetailPage(html);
    expect(detail).not.toBeNull();
    expect(detail.listing).not.toBeNull();
    expect(detail.images.length).toBeGreaterThan(0);
  });

  it('enriches a listing with full description, gallery, coordinates, build year, and rental charges', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => detailHtml() }));
    const base = config.normalize(advert);
    const enriched = await config.fetchDetails(base);
    expect(enriched.description).toBe('Pełny opis nieruchomości z ogrodem.');
    expect(enriched.images).toHaveLength(2);
    expect(enriched.latitude).toBe(50.0712);
    expect(enriched.longitude).toBe(20.0345);
    expect(enriched.buildYear).toBe(2021);

    const rentLd = {
      ...detailLd,
      name: 'Mieszkanie na wynajem: Kraków',
      url: 'https://www.domiporta.pl/nieruchomosci/wynajme-mieszkanie/123',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: async () => detailHtml(rentLd, '<li>Czynsz administracyjny 720 zł</li>'),
      }),
    );
    const rentEnriched = await config.fetchDetails({ ...base, link: rentLd.url });
    expect(rentEnriched.charges).toBe(720);
    expect(rentEnriched.chargesIncluded).toBe(false);
  });

  it('falls back to the original listing on archived pages or network errors', async () => {
    const base = config.normalize(advert);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: async () => '<div>To ogłoszenie jest już nieaktualne</div>',
      }),
    );
    expect(await config.fetchDetails(base)).toBe(base);

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network')));
    expect(await config.fetchDetails(base)).toBe(base);
  });

  it('imports a single advert by URL matching search-card id and link', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => detailHtml() }));
    const imported = await config.fetchListingByUrl(DETAIL_URL);
    const fromSearch = config.normalize(advert);
    expect(imported).not.toBeNull();
    expect(imported.id).toBe(fromSearch.id);
    expect(imported.link).toBe(fromSearch.link);
    expect(imported.price).toBe(2175000);
    expect(imported.rooms).toBe(6);
    expect(imported.buildYear).toBe(2021);
    expect(imported.latitude).toBe(50.0712);
    expect(imported.images).toHaveLength(2);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 301,
        headers: new Headers({ location: 'https://www.domiporta.pl/nieruchomosci' }),
      }),
    );
    expect(await config.fetchListingByUrl(DETAIL_URL)).toBeNull();
  });

  it('probes the current asking price without a browser', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => detailHtml() }));
    expect(await config.priceTracking.probe({ link: DETAIL_URL })).toBe(2175000);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: async () => detailHtml({ ...detailLd, offers: { price: '500', priceCurrency: 'EUR' } }),
      }),
    );
    expect(await config.priceTracking.probe({ link: DETAIL_URL })).toBeNull();

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404, text: async () => '' }));
    expect(await config.priceTracking.probe({ link: DETAIL_URL })).toBeNull();
  });
});
