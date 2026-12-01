/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFile } from 'fs/promises';
import { mockFredy, providerConfig } from '../utils.js';
import * as mockStore from '../mocks/mockStore.js';
import * as provider from '../../lib/provider/funda.js';

/**
 * Funda, read from the Nuxt payload of its result page.
 *
 * The pipeline assertions are structural, because the same file runs against the recorded page
 * (`yarn test:offline`) and against the live site (`yarn test`). The normalisation cases below build
 * their listings by hand, in the shape the payload carries, so they pin the rules rather than the
 * day the fixture was recorded.
 */
const TEST_TIMEOUT = 180_000;
const similarityCache = { checkAndAddEntry: () => false };

describe('#funda provider testsuite()', () => {
  /** @type {any[]} */
  let listings;

  beforeAll(async () => {
    const Fredy = await mockFredy();
    const job = { id: 'funda', notificationAdapter: null, spatialFilter: null, specFilter: null };
    const fredy = new Fredy(
      provider.createConfig(providerConfig.funda, []),
      job,
      provider.metaInformation.id,
      similarityCache,
    );
    listings = await fredy.execute();
  }, TEST_TIMEOUT);

  it('finds Amsterdam rentals with canonical Funda links', () => {
    expect(listings.length).toBeGreaterThan(0);
    expect(new Set(listings.map((listing) => listing.link)).size).toBe(listings.length);
    for (const listing of listings) {
      // `koophuur` is an advert offered both for sale and for rent.
      expect(listing.link).toMatch(/^https:\/\/www\.funda\.nl\/detail\/(huur|koophuur)\//);
      expect(listing.title).toBeTypeOf('string');
      expect(listing.address, `address of ${listing.link}`).toMatch(/Amsterdam|Amstelveen|Diemen/);
    }
  });

  it('reads rents, floor areas and pictures off the payload', () => {
    const priced = listings.filter((listing) => listing.price != null);
    expect(priced.length).toBeGreaterThan(0);
    for (const listing of priced) {
      expect(listing.price).toBeGreaterThan(100);
      expect(listing.price).toBeLessThan(50_000);
    }
    expect(listings.some((listing) => listing.size > 0)).toBe(true);
    expect(listings.some((listing) => String(listing.image).startsWith('https://cloud.funda.nl/'))).toBe(true);
  });

  it('stores every listing in euros', () => {
    expect(provider.metaInformation.countries).toEqual(['nl']);
    expect(provider.metaInformation.currency).toBeUndefined();
  });
});

describe('#funda provider with detail enrichment', () => {
  /** @type {any[]} */
  let listings;

  beforeAll(async () => {
    mockStore.resetListings();
    mockStore.setUserSettings({ provider_details: [provider.metaInformation.id] });
    const Fredy = await mockFredy();
    const job = { id: 'funda-details', notificationAdapter: null, spatialFilter: null, specFilter: null };
    // Every listing is enriched, without the polite pause between detail pages: which one the
    // pipeline would enrich first is the pipeline's business, not this test's. Offline every detail
    // url is answered with the one recorded detail page.
    const fredy = new Fredy(
      { ...provider.createConfig(providerConfig.funda, []), detailFetchDelayMs: 0, detailFetchJitterMs: 0 },
      job,
      provider.metaInformation.id,
      similarityCache,
      undefined,
      { maxDetailFetches: null },
    );
    listings = await fredy.execute();
  }, TEST_TIMEOUT);

  afterAll(() => mockStore.setUserSettings(null));

  it('replaces the card’s promo line with the advert’s full description', () => {
    // The harness enriches one listing; the promo line a card carries is one short sentence.
    expect(
      listings.some((listing) => typeof listing.description === 'string' && listing.description.length > 150),
    ).toBe(true);
    for (const listing of listings) {
      if (listing.description != null) expect(listing.description).not.toMatch(/\s{2,}|\n/);
    }
  });

  it('waits between two detail pages', () => {
    expect(provider.config.detailFetchDelayMs).toBeGreaterThan(0);
  });
});

describe('funda detail page', () => {
  const link = 'https://www.funda.nl/detail/huur/amsterdam/appartement-waverstraat-68-2/44691355/';
  const page = (key, content) =>
    `<html><body><script type="application/json" id="__NUXT_DATA__">${JSON.stringify([
      { data: 1 },
      { [key]: 2 },
      { description: 3 },
      { title: 4, content: 5 },
      'Omschrijving',
      content,
    ])}</script></body></html>`;

  it('reads the full description off the recorded detail page', async () => {
    const detail = await readFile(new URL('../testFixtures/funda_detail.html', import.meta.url), 'utf-8');
    // The recording names the advert it was recorded from.
    const recordedFrom = detail.match(/Recorded from (\S+);/)?.[1];
    const description = provider.readDetailDescription(detail, recordedFrom);
    expect(description?.length).toBeGreaterThan(150);
    expect(description).not.toMatch(/\s{2,}|\n/);
  });

  it('collapses the whitespace of the advert text', () => {
    expect(provider.readDetailDescription(page('cachedListingData_nl_44691355', 'Ruim\n\n  licht'), link)).toBe(
      'Ruim licht',
    );
  });

  it('reads only the advert the link names', () => {
    expect(provider.readDetailDescription(page('cachedListingData_nl_99999999', 'Ander huis'), link)).toBeNull();
  });

  it('answers null for the bot wall, an empty page or no page at all', () => {
    const wall = '<title>Je bent bijna op de pagina die je zoekt [funda]</title>';
    expect(provider.readDetailDescription(wall, link)).toBeNull();
    expect(provider.readDetailDescription(page('cachedListingData_nl_44691355', '  '), link)).toBeNull();
    expect(provider.readDetailDescription(null, link)).toBeNull();
  });

  it('keeps the listing as it was when the page names another advert or cannot be loaded', async () => {
    const listing = {
      id: 'x',
      title: 'Appartement',
      link: 'https://www.funda.nl/detail/huur/amsterdam/appartement-nergensstraat-1/1/',
      description: 'Heerlijk appartement',
    };
    // Offline the extractor is mocked and answers with the recorded page of another advert; live
    // the broken browser makes the page load fail. Either way nothing is added and nothing rejects.
    const brokenBrowser = {
      newPage: async () => {
        throw new Error('browser gone');
      },
    };
    expect(await provider.config.fetchDetails(listing, brokenBrowser)).toEqual(listing);
    expect(await provider.config.fetchDetails({ ...listing, link: null }, brokenBrowser)).toEqual({
      ...listing,
      link: null,
    });
  });
});

describe('funda search state', () => {
  it('names the page it answered for, so a page past the end is not read twice', async () => {
    const html = await readFile(new URL('../testFixtures/funda.html', import.meta.url), 'utf-8');
    const state = provider.readSearchState(html);
    expect(state?.page).toBe(1);
    expect(state?.listings.length).toBeGreaterThan(0);
  });

  it('answers null for a page without the payload, which is what the bot wall looks like', () => {
    expect(provider.readSearchState('<title>Je bent bijna op de pagina die je zoekt [funda]</title>')).toBeNull();
    expect(provider.readSearchState(null)).toBeNull();
  });
});

describe('funda normalize', () => {
  const base = {
    id: 8246992,
    object_type: 'apartment',
    object_detail_page_relative_url: '/detail/huur/amsterdam/appartement-waverstraat-68-2/44691355/',
    address: {
      street_name: 'Waverstraat',
      house_number: '68',
      house_number_suffix: '2',
      postal_code: '1079VN',
      city: 'Amsterdam',
    },
    floor_area: [68],
    number_of_rooms: 3,
    energy_label: 'A',
    promo_text: 'Heerlijk appartement',
    photo_image_id: ['tiara-media/a/b', 'tiara-media/a/c'],
    publish_date: '2026-11-29T16:23:22.5384638+01:00',
  };

  it('reads a rental the way Funda writes it', () => {
    const listing = provider.normalize({ ...base, price: { rent_price: [2500], rent_price_condition: 'per_month' } });
    expect(listing).toMatchObject({
      title: 'Appartement Waverstraat 68-2',
      link: 'https://www.funda.nl/detail/huur/amsterdam/appartement-waverstraat-68-2/44691355/',
      price: 2500,
      size: 68,
      rooms: 3,
      address: 'Waverstraat 68-2, 1079 VN Amsterdam',
      description: 'Heerlijk appartement',
      energyClass: 'A',
      image: 'https://cloud.funda.nl/tiara-media/a/b?options=width=720',
    });
    expect(listing.images.map((image) => image.url)).toContain(
      'https://cloud.funda.nl/tiara-media/a/c?options=width=720',
    );
    expect(listing.publishedAt).toBe(Date.parse('2026-11-29T16:23:22.538+01:00'));
  });

  it('reads the asking price of a home for sale', () => {
    const listing = provider.normalize({
      ...base,
      price: { selling_price: [475000], selling_price_condition: 'kosten_koper' },
    });
    expect(listing.price).toBe(475000);
  });

  it('reads the lower bound of a new-build project, which is what its card leads with', () => {
    const listing = provider.normalize({
      ...base,
      floor_area: undefined,
      floor_area_range: { gte: 55, lte: 120 },
      price: { selling_price_range: { gte: 350000, lte: 600000 } },
    });
    expect(listing.price).toBe(350000);
    expect(listing.size).toBe(55);
  });

  it('keeps a listing without price or floor area, with both unknown rather than zero', () => {
    const listing = provider.normalize({ ...base, object_type: 'parking', floor_area: undefined, price: {} });
    expect(listing.price).toBeNull();
    expect(listing.size).toBeNull();
    expect(listing.title).toBe('Parkeerplaats Waverstraat 68-2');
  });

  // Funda declares no price tracking, so a new price must not read as a new advert: it would be
  // stored a second time and announced again.
  it('keeps its hash when the price changes', () => {
    const one = provider.normalize({ ...base, price: { rent_price: [2500] } });
    const cheaper = provider.normalize({ ...base, price: { rent_price: [2400] } });
    const other = provider.normalize({ ...base, id: 1, price: { rent_price: [2500] } });
    expect(cheaper.id).toBe(one.id);
    expect(other.id).not.toBe(one.id);
  });
});

describe('funda url handling', () => {
  it('reads the price filter with and without the quotes Funda writes it in', () => {
    expect(provider.parsePriceRange('https://www.funda.nl/zoeken/koop?price=%22300000-500000%22')).toEqual({
      min: '300000',
      max: '500000',
    });
    expect(provider.parsePriceRange('https://www.funda.nl/zoeken/huur?price=1000-')).toEqual({
      min: '1000',
      max: null,
    });
    expect(provider.parsePriceRange('https://www.funda.nl/zoeken/huur?selected_area=amsterdam')).toEqual({
      min: null,
      max: null,
    });
  });

  it('forces newest first', () => {
    expect(provider.config.sortByDateParam).toBe('sort=publish_date_sort_order_desc');
  });
});
