/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, beforeAll } from 'vitest';
import * as similarityCache from '../../lib/services/similarity-check/similarityCache.js';
import { mockFredy, providerConfig } from '../utils.js';
import * as provider from '../../lib/provider/willhaben.js';

/**
 * willhaben, Austria's largest property portal and the first provider Fredy ships that is not
 * German.
 *
 * The results are read out of the page's `__NEXT_DATA__` rather than its markup, so what these
 * tests pin is the shape of that payload: willhaben changing a class name is harmless, willhaben
 * renaming an attribute is not.
 *
 * Assertions are structural rather than literal, because the same file runs against the fixture
 * (`pnpm test:offline`) and against the live portal (`pnpm test`), where every listing differs.
 */
const TEST_TIMEOUT = 120_000;

describe('#willhaben provider testsuite()', () => {
  /** @type {any[]} */
  let listings;

  beforeAll(async () => {
    const Fredy = await mockFredy();
    const runConfig = provider.createConfig(providerConfig.willhaben, [], []);
    const job = { id: 'willhaben', notificationAdapter: null, spatialFilter: null, specFilter: null };

    const fredy = new Fredy(runConfig, job, provider.metaInformation.id, similarityCache, undefined);
    listings = await fredy.execute();
  }, TEST_TIMEOUT);

  it('finds listings', () => {
    expect(listings).toBeInstanceOf(Array);
    expect(listings.length).toBeGreaterThan(0);
  });

  it('reads the headline figures as numbers', () => {
    for (const listing of listings) {
      // An advertiser may leave the price and the living area out altogether, and the provider
      // reads a missing figure as unknown. So, as for the rooms below, the assertion is on the
      // figure being sane when there is one.
      if (listing.price != null) {
        expect(typeof listing.price, `price of ${listing.id}`).toBe('number');
        expect(listing.price, `price of ${listing.id}`).toBeGreaterThan(0);
      }
      if (listing.size != null) {
        expect(listing.size, `size of ${listing.id}`).toBeGreaterThan(0);
      }
      // willhaben writes a room count of 0 for adverts whose advertiser left the field empty, and
      // leaves the "Zimmer" teaser off its own cards for them. The provider reads that as unknown,
      // so the assertion is on the figure being sane when there is one.
      if (listing.rooms != null) {
        expect(listing.rooms, `rooms of ${listing.id}`).toBeGreaterThan(0);
        // A flat with more rooms than this is a decimal separator read the wrong way round, which
        // is exactly how a "2.0" turns into twenty.
        expect(listing.rooms, `rooms of ${listing.id}`).toBeLessThan(30);
      }
    }
    // A run where nothing at all carries a figure is the parsing breaking, not the advertisers all
    // going quiet on the same day.
    expect(listings.some((listing) => listing.price != null)).toBe(true);
    expect(listings.some((listing) => listing.size != null)).toBe(true);
    expect(listings.some((listing) => listing.rooms != null)).toBe(true);
  });

  it('reads a figure the advertiser left out as unknown rather than as zero', () => {
    const { normalize } = provider.createConfig(providerConfig.willhaben, []);
    const listing = normalize({
      id: '1',
      title: 'Moderne Wohnungen',
      link: 'https://www.willhaben.at/iad/immobilien/d/mietwohnungen/wien/1/',
      postcode: '1210',
      location: 'Wien, 21. Bezirk, Floridsdorf',
      rooms: '0',
    });

    expect(listing.price).toBeNull();
    expect(listing.size).toBeNull();
    expect(listing.rooms).toBeNull();
  });

  /**
   * A Neubauprojekt is a development's landing page that willhaben mixes into the result list. It
   * has no living area, no room count and a price that belongs to its cheapest unit, and each of
   * those units is in the same list as an advert of its own - so the project is noise with a link
   * that leads to nothing rentable.
   */
  it('leaves the Neubauprojekt landing pages out', () => {
    for (const listing of listings) {
      expect(listing.link, `link of ${listing.id}`).not.toContain('/neubauprojekt/');
    }
  });

  it('links to the exposé rather than to a relative path', () => {
    for (const listing of listings) {
      expect(listing.link, `link of ${listing.id}`).toMatch(/^https:\/\/www\.willhaben\.at\/iad\//);
    }
  });

  it('points every image at the CDN exactly once', () => {
    for (const listing of listings.filter((l) => l.image != null)) {
      expect(listing.image, `image of ${listing.id}`).toMatch(/^https:\/\/cache\.willhaben\.at\/mmo\//);
      expect(listing.image.match(/https?:\/\//g), `image of ${listing.id}`).toHaveLength(1);
    }
  });

  /**
   * willhaben used to write `MMO` relative to its CDN and now writes the whole URL (issue 568). The
   * fixture still holds the old form and the live portal the new one, so both are pinned here.
   */
  it('reads MMO both as a path under the CDN and as a whole URL', () => {
    const { normalize } = provider.createConfig(providerConfig.willhaben, []);
    const expected = 'https://cache.willhaben.at/mmo/6/212/764/6836_102303313_hoved.jpg';

    expect(normalize({ id: '1', image: '6/212/764/6836_102303313_hoved.jpg' }).image).toBe(expected);
    expect(normalize({ id: '1', image: expected }).image).toBe(expected);
    expect(normalize({ id: '1', image: undefined }).image).toBeNull();
  });

  /**
   * The reason {@link provider} filters the address at all. willhaben writes Vienna's districts as
   * "Wien, 03. Bezirk, Landstraße", and Nominatim answers that with nothing at all - the listing
   * then has no coordinates, so no area filter and no travel time. Dropping the district segment is
   * what makes the rest resolve.
   */
  it('leaves no Vienna district number in the address', () => {
    for (const listing of listings) {
      expect(listing.address, `address of ${listing.id}`).toBeTruthy();
      expect(listing.address, `address of ${listing.id}`).not.toMatch(/\d+\.\s*Bezirk/i);
    }
  });

  it('declares Austria, which is what sends the geocoder there', () => {
    expect(provider.metaInformation.countries).toEqual(['at']);
  });
});
