/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, expect, it } from 'vitest';
import { EMPTY_PAGE, FIXTURE_MODULES, routeFixture } from '../../tools/testFixtures/providers/index.js';

/**
 * Which recording answers which url, for the providers that own their fixtures. Stated outright so
 * a later page reads as empty because the module says so, not because some other recording happens
 * to hold nothing the provider can read.
 */
describe('fixture routing per provider', () => {
  it.each([
    ['funda', 'https://www.funda.nl/zoeken/huur?selected_area=amsterdam', 'funda.html'],
    ['funda', 'https://www.funda.nl/zoeken/huur?selected_area=amsterdam&search_result=2', EMPTY_PAGE],
    ['funda', 'https://www.funda.nl/detail/huur/amsterdam/appartement-x-1/44691355/', 'funda_detail.html'],
    ['pararius', 'https://www.pararius.nl/huurwoningen/amsterdam', 'pararius.html'],
    ['pararius', 'https://www.pararius.nl/huurwoningen/amsterdam/1000-2000/page-2', EMPTY_PAGE],
    ['pararius', 'https://www.pararius.nl/appartement-te-huur/amsterdam/f43ce589/solitudolaan', 'pararius_detail.html'],
    ['kamernet', 'https://kamernet.nl/huren/huurwoningen-amsterdam', 'kamernet.html'],
    ['kamernet', 'https://kamernet.nl/huren/huurwoningen-amsterdam?pageNo=2', EMPTY_PAGE],
  ])('%s answers %s', (provider, url, expected) => {
    expect(routeFixture(provider, url)).toBe(expected);
  });

  it('leaves a provider without a module, and a url that is none, to the generic routing', () => {
    expect(routeFixture('immowelt', 'https://www.immowelt.de/classified-search')).toBeUndefined();
    expect(routeFixture('funda', 'not a url')).toBeUndefined();
    expect(routeFixture(undefined, 'https://example.com')).toBeUndefined();
  });

  it('gives every module both halves', () => {
    for (const [id, module_] of Object.entries(FIXTURE_MODULES)) {
      expect(typeof module_.record, id).toBe('function');
      expect(typeof module_.route, id).toBe('function');
    }
  });
});
