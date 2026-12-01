/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFile } from 'fs/promises';
import { mockFredy, providerConfig } from '../utils.js';
import * as mockStore from '../mocks/mockStore.js';
import * as provider from '../../lib/provider/pararius.js';

/**
 * Pararius, read from the cards of its server-rendered result page.
 *
 * The pipeline assertions are structural, because the same file runs against the recorded page
 * (`yarn test:offline`) and against the live site (`yarn test`).
 */
const TEST_TIMEOUT = 180_000;
const similarityCache = { checkAndAddEntry: () => false };

describe('#pararius provider testsuite()', () => {
  /** @type {any[]} */
  let listings;

  beforeAll(async () => {
    const Fredy = await mockFredy();
    const job = { id: 'pararius', notificationAdapter: null, spatialFilter: null, specFilter: null };
    const fredy = new Fredy(
      provider.createConfig(providerConfig.pararius, []),
      job,
      provider.metaInformation.id,
      similarityCache,
    );
    listings = await fredy.execute();
  }, TEST_TIMEOUT);

  it('finds Amsterdam rentals with absolute Pararius links', () => {
    expect(listings.length).toBeGreaterThan(10);
    expect(new Set(listings.map((listing) => listing.link)).size).toBe(listings.length);
    for (const listing of listings) {
      expect(listing.link).toMatch(/^https:\/\/www\.pararius\.nl\/[a-z-]+-te-huur\/[a-z-]+\/[0-9a-f]{8}\//);
      expect(listing.title).toBeTypeOf('string');
    }
  });

  it('reads the Dutch-formatted rent as euros, not as a decimal', () => {
    const priced = listings.filter((listing) => listing.price != null);
    expect(priced.length).toBeGreaterThan(10);
    for (const listing of priced) {
      expect(listing.price, listing.link).toBeGreaterThan(300);
      expect(listing.price, listing.link).toBeLessThan(50_000);
    }
  });

  it('reads living space, rooms and an address a geocoder can use', () => {
    expect(listings.some((listing) => listing.size > 0)).toBe(true);
    expect(listings.some((listing) => listing.rooms > 0)).toBe(true);
    for (const listing of listings) {
      expect(listing.address, listing.link).toMatch(/\d{4} [A-Z]{2} /);
      expect(listing.address, listing.link).not.toMatch(/\)$/);
    }
  });
});

describe('#pararius provider with detail enrichment', () => {
  /** @type {any[]} */
  let listings;

  beforeAll(async () => {
    mockStore.resetListings();
    mockStore.setUserSettings({ provider_details: [provider.metaInformation.id] });
    const Fredy = await mockFredy();
    const job = { id: 'pararius-details', notificationAdapter: null, spatialFilter: null, specFilter: null };
    // Every listing is enriched, without the polite pause between detail pages: which one the
    // pipeline would enrich first is the pipeline's business, not this test's. Offline every detail
    // url is answered with the one recorded detail page.
    const fredy = new Fredy(
      { ...provider.createConfig(providerConfig.pararius, []), detailFetchDelayMs: 0, detailFetchJitterMs: 0 },
      job,
      provider.metaInformation.id,
      similarityCache,
      undefined,
      { maxDetailFetches: null },
    );
    listings = await fredy.execute();
  }, TEST_TIMEOUT);

  afterAll(() => mockStore.setUserSettings(null));

  it('replaces the card’s postcode line with the advert’s full description', () => {
    // The harness enriches one listing; without the detail page the description is the postcode.
    const described = listings.filter(
      (listing) => typeof listing.description === 'string' && listing.description.length > 150,
    );
    expect(described.length).toBeGreaterThan(0);
    for (const listing of described) {
      expect(listing.description).not.toMatch(/\s{2,}|\n/);
      expect(listing.description).not.toMatch(/^Beschrijving /);
    }
  });

  it('waits between two detail pages', () => {
    expect(provider.config.detailFetchDelayMs).toBeGreaterThan(0);
  });
});

describe('pararius detail page', () => {
  const advert = `
    <script type="application/ld+json">{"@type":"BreadcrumbList"}</script>
    <script type="application/ld+json">{"@type":["RealEstateListing","Apartment"],"description":"**Licht** appartement\\n\\nMet tuin"}</script>
    <div class="listing-detail-description">
      <div class="listing-detail-description__content">
        <div class="listing-detail-description__additional listing-detail-description__additional--collapsed">
          <h2 class="listing-detail-description__title">Beschrijving</h2>
          <p><strong>Licht appartement</strong></p><p>Met tuin<br>en   terras</p>
        </div>
      </div>
    </div>
    <dl><dd class="listing-features__description listing-features__description--energy-label-a "><span>A+</span></dd></dl>`;

  it('reads the full description and the energy label off the recorded detail page', async () => {
    const html = await readFile(new URL('../testFixtures/pararius_detail.html', import.meta.url), 'utf-8');
    const { description, energyClass } = provider.readDetailPage(html);
    expect(description?.length).toBeGreaterThan(150);
    expect(description).not.toMatch(/\s{2,}|\n/);
    expect(energyClass).toMatch(/^[A-G]\+*$/);
  });

  it('reads the description block without its heading, keeping paragraphs apart', () => {
    expect(provider.readDetailPage(advert)).toEqual({
      description: 'Licht appartement Met tuin en terras',
      energyClass: 'A+',
    });
  });

  it('falls back to the advert’s JSON-LD, without its Markdown', () => {
    const html = advert.replace(/listing-detail-description__additional/g, 'renamed');
    expect(provider.readDetailPage(html).description).toBe('Licht appartement Met tuin');
  });

  it('finds nothing on a wall, a result page or no page at all', () => {
    const empty = { description: null, energyClass: null };
    expect(provider.readDetailPage('<html><body>Access denied</body></html>')).toEqual(empty);
    expect(provider.readDetailPage('<div class="search-list-header"></div><ul class="search-list"></ul>')).toEqual(
      empty,
    );
    expect(provider.readDetailPage(null)).toEqual(empty);
  });

  it('keeps the listing as it was when the page cannot be read', async () => {
    const listing = {
      id: 'x',
      title: 'Appartement Solitudolaan',
      link: 'https://www.pararius.nl/appartement-te-huur/amsterdam/f43ce589/solitudolaan',
      description: '1096 DS Amsterdam (Omval/Overamstel)',
    };
    const brokenBrowser = {
      newPage: async () => {
        throw new Error('browser gone');
      },
    };
    expect(await provider.config.fetchDetails({ ...listing, link: null }, brokenBrowser)).toEqual({
      ...listing,
      link: null,
    });
    if (process.env.TEST_MODE !== 'offline') {
      // Offline the extractor is mocked and serves the recorded page whatever the browser is.
      expect(await provider.config.fetchDetails(listing, brokenBrowser)).toEqual(listing);
    }
  });
});

describe('pararius card parsing', () => {
  const card = (price, href = '/appartement-te-huur/amsterdam/f43ce589/solitudolaan') => `
    <div class="search-list-header"></div>
    <ul class="search-list">
      <li class="search-list__item search-list__item--listing">
        <wc-listing-search-item data-id="f43ce589-3c53-5da2-a475-3ea0892713d8">
          <img class="picture__image" src="https://casco-media-prod.global.ssl.fastly.net/listings/x.jpg">
          <h3 class="listing-search-item__title">
            <a class="listing-search-item__link listing-search-item__link--title" href="${href}"> Appartement Solitudolaan </a>
          </h3>
          <div class="listing-search-item__sub-title"> 1096 DS Amsterdam (Omval/Overamstel) </div>
          <div class="listing-search-item__price"><span class="listing-search-item__price-main"> ${price} </span></div>
          <ul>
            <li class="illustrated-features__item illustrated-features__item--surface-area"> 120 m² </li>
            <li class="illustrated-features__item illustrated-features__item--number-of-rooms"> 4 kamers </li>
          </ul>
        </wc-listing-search-item>
      </li>
    </ul>`;

  // Pararius declares no price tracking, so a new rent must not read as a new advert.
  it('keeps the hash of an advert whose rent changes', () => {
    const [before] = provider.parseSearchPage(card('€&nbsp;4.650 per maand'));
    const [after] = provider.parseSearchPage(card('€&nbsp;4.400 per maand'));
    expect(provider.normalize(after).id).toBe(provider.normalize(before).id);
  });

  it('reads a card into a listing', () => {
    const [raw] = provider.parseSearchPage(card('€&nbsp;4.650 per maand'));
    expect(provider.normalize(raw)).toMatchObject({
      title: 'Appartement Solitudolaan',
      link: 'https://www.pararius.nl/appartement-te-huur/amsterdam/f43ce589/solitudolaan',
      price: 4650,
      size: 120,
      rooms: 4,
      address: 'Solitudolaan, 1096 DS Amsterdam',
      image: 'https://casco-media-prod.global.ssl.fastly.net/listings/x.jpg',
    });
  });

  it('reads the English site’s rent the same way', () => {
    const [raw] = provider.parseSearchPage(card('€1,650 per month'));
    expect(provider.normalize(raw).price).toBe(1650);
  });

  it('reads a rent on request as unknown rather than as free', () => {
    const [raw] = provider.parseSearchPage(card('Prijs op aanvraag'));
    expect(provider.normalize(raw).price).toBeNull();
  });

  it('tells an empty result page from a page that is no result page at all', () => {
    expect(provider.parseSearchPage('<div class="search-list-header"></div><ul class="search-list"></ul>')).toEqual([]);
    expect(provider.parseSearchPage('<html><body>Access denied</body></html>')).toBeNull();
    expect(provider.parseSearchPage(null)).toBeNull();
  });
});

describe('pararius url handling', () => {
  it('reads the price range off the path', () => {
    expect(provider.parsePriceRange('https://www.pararius.nl/huurwoningen/amsterdam/1000-2000/2-slaapkamers')).toEqual({
      min: '1000',
      max: '2000',
    });
    expect(provider.parsePriceRange('https://www.pararius.nl/huurwoningen/amsterdam/1500-')).toEqual({
      min: '1500',
      max: null,
    });
    expect(provider.parsePriceRange('https://www.pararius.nl/huurwoningen/amsterdam')).toEqual({
      min: null,
      max: null,
    });
  });

  it('serves the English site as the same provider', () => {
    expect(provider.metaInformation.hosts).toEqual(['pararius.nl', 'pararius.com']);
    expect(provider.pageUrl('https://www.pararius.com/apartments/amsterdam', 2)).toBe(
      'https://www.pararius.com/apartments/amsterdam/page-2',
    );
  });
});
