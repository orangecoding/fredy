/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { mockFredy, providerConfig } from '../utils.js';
import * as provider from '../../lib/provider/kamernet.js';

/**
 * Kamernet, read from the Next.js data of its result page over plain HTTP.
 *
 * The pipeline assertions are structural, because the same file runs against the recorded page
 * (`yarn test:offline`) and against the live site (`yarn test`).
 */
const TEST_TIMEOUT = 120_000;
const similarityCache = { checkAndAddEntry: () => false };

describe('#kamernet provider testsuite()', () => {
  /** @type {any[]} */
  let listings;

  beforeAll(async () => {
    const Fredy = await mockFredy();
    const job = { id: 'kamernet', notificationAdapter: null, spatialFilter: null, specFilter: null };
    const fredy = new Fredy(
      provider.createConfig(providerConfig.kamernet, []),
      job,
      provider.metaInformation.id,
      similarityCache,
    );
    listings = await fredy.execute();
  }, TEST_TIMEOUT);

  it('finds rentals with the links Kamernet gives them', () => {
    expect(listings.length).toBeGreaterThan(0);
    expect(new Set(listings.map((listing) => listing.link)).size).toBe(listings.length);
    for (const listing of listings) {
      expect(listing.link).toMatch(/^https:\/\/kamernet\.nl\/huren\/[a-z-]+\/[^/]+\/[a-z-]+-\d+$/);
      expect(listing.title).toBeTypeOf('string');
      expect(listing.price, listing.link).toBeGreaterThan(0);
      expect(listing.address, listing.link).toContain(', ');
    }
  });

  it('starts no browser for it', () => {
    expect(provider.config.needsBrowser).toBe(false);
  });
});

describe('kamernet normalize', () => {
  const room = {
    listingId: 2421924,
    listingType: 1,
    street: 'Singel',
    streetSlug: 'singel',
    city: 'Amsterdam',
    citySlug: 'amsterdam',
    surfaceArea: 13,
    totalRentalPrice: 1400,
    utilitiesIncluded: true,
    availabilityStartDate: '2026-11-29T00:00:00',
    resizedFullPreviewImageUrl: 'https://resources.kamernet.nl/image/x/resize/422-225',
  };

  // Kamernet declares no price tracking, so a new rent must not read as a new advert.
  it('keeps the hash of an advert whose rent changes', () => {
    expect(provider.normalize({ ...room, totalRentalPrice: 1300 }).id).toBe(provider.normalize(room).id);
    expect(provider.normalize({ ...room, listingId: 1 }).id).not.toBe(provider.normalize(room).id);
  });

  it('reads a room', () => {
    expect(provider.normalize(room)).toMatchObject({
      title: 'Kamer Singel, Amsterdam',
      link: 'https://kamernet.nl/huren/kamer-amsterdam/singel/kamer-2421924',
      price: 1400,
      chargesIncluded: true,
      size: 13,
      rooms: 1,
      address: 'Singel, Amsterdam',
      description: 'Beschikbaar vanaf 2026-11-29',
      image: 'https://resources.kamernet.nl/image/x/resize/422-225',
    });
  });

  it('leaves the rooms of a flat unknown, since the card does not say', () => {
    const flat = provider.normalize({ ...room, listingType: 2, utilitiesIncluded: false });
    expect(flat.rooms).toBeNull();
    expect(flat.chargesIncluded).toBe(false);
    expect(flat.link).toBe('https://kamernet.nl/huren/appartement-amsterdam/singel/appartement-2421924');
  });

  it('prefers the link the page gave an advert, so an unknown kind still gets the right one', () => {
    const unknown = provider.normalize({
      ...room,
      listingType: 99,
      href: '/huren/woonboot-amsterdam/singel/woonboot-2421924',
    });
    expect(unknown.link).toBe('https://kamernet.nl/huren/woonboot-amsterdam/singel/woonboot-2421924');
    expect(provider.normalize({ ...room, listingType: 99 }).link).toBeNull();
  });
});

describe('kamernet result page', () => {
  it('pairs each advert with its link on the page and leaves out the promoted top ads', () => {
    const data = {
      props: {
        pageProps: {
          targetPageProps: {
            findListingsResponse: {
              listings: [{ listingId: 1 }],
              topAdListings: [{ listingId: 2 }],
            },
          },
        },
      },
    };
    const html = `<a href="/huren/kamer-delft/markt/kamer-1">x</a><a href="/huren/kamer-delft/markt/kamer-2">y</a><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`;
    expect(provider.parseSearchPage(html)).toEqual([{ listingId: 1, href: '/huren/kamer-delft/markt/kamer-1' }]);
  });

  it('answers null for a page without the search result', () => {
    expect(provider.parseSearchPage('<html></html>')).toBeNull();
    expect(provider.parseSearchPage(null)).toBeNull();
  });
});
