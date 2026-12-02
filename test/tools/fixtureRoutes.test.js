/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, expect, it } from 'vitest';
import { EMPTY_PAGE, FIXTURE_MODULES, routeFixture } from '../../tools/testFixtures/providers/index.js';
import { buildFetchMock } from '../offlineFixtures.js';

/**
 * Which recording answers which url, for the providers that own their fixtures. Stated outright so
 * a later page reads the way the live portal answers it: empty where the portal sends an empty
 * page, the last page where it sends that instead, never by accident.
 */
describe('fixture routing per provider', () => {
  it.each([
    ['funda', 'https://www.funda.nl/zoeken/huur?selected_area=amsterdam', 'funda.html'],
    // Funda has no empty page: past the end it serves its last one, which the recording stands for.
    ['funda', 'https://www.funda.nl/zoeken/huur?selected_area=amsterdam&search_result=2', 'funda.html'],
    ['funda', 'https://www.funda.nl/detail/huur/amsterdam/appartement-x-1/44691355/', 'funda_detail.html'],
    ['pararius', 'https://www.pararius.nl/huurwoningen/amsterdam', 'pararius.html'],
    ['pararius', 'https://www.pararius.nl/huurwoningen/amsterdam/1000-2000/page-2', EMPTY_PAGE],
    ['pararius', 'https://www.pararius.nl/appartement-te-huur/amsterdam/f43ce589/solitudolaan', 'pararius_detail.html'],
    ['kamernet', 'https://kamernet.nl/huren/huurwoningen-amsterdam', 'kamernet.html'],
    ['kamernet', 'https://kamernet.nl/huren/huurwoningen-amsterdam?pageNo=2', EMPTY_PAGE],
  ])('%s answers %s', (provider, url, expected) => {
    expect(routeFixture(provider, new URL(url))).toBe(expected);
  });

  it('leaves a provider without a module to the generic routing', () => {
    expect(routeFixture('immowelt', new URL('https://www.immowelt.de/classified-search'))).toBeUndefined();
    expect(routeFixture(undefined, new URL('https://example.com'))).toBeUndefined();
  });

  it('gives every module both halves', () => {
    for (const [id, module_] of Object.entries(FIXTURE_MODULES)) {
      expect(typeof module_.record, id).toBe('function');
      expect(typeof module_.route, id).toBe('function');
    }
  });
});

/**
 * Offline `fetch` answers a portal only where the provider really reads it over plain HTTP. Funda
 * and Pararius greet a plain request with their bot wall, so a provider moved from the browser to
 * `fetch` has to fail offline too, rather than stay green on a recording it would never get.
 */
describe('offline fetch', () => {
  const fetchOffline = buildFetchMock();

  it.each([
    'https://www.funda.nl/zoeken/huur?selected_area=amsterdam',
    'https://www.pararius.nl/huurwoningen/amsterdam',
  ])('blocks %s, which only answers a browser', async (url) => {
    await expect(fetchOffline(url)).rejects.toThrow(/Network request blocked in offline mode/);
  });

  it('serves Kamernet, which is read over plain HTTP, and an empty page past its recording', async () => {
    const first = await fetchOffline('https://kamernet.nl/huren/huurwoningen-amsterdam');
    expect(await first.text()).toContain('__NEXT_DATA__');
    const later = await fetchOffline('https://kamernet.nl/huren/huurwoningen-amsterdam?pageNo=2');
    expect(await later.text()).toBe('');
  });
});
