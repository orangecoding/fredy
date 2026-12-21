/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * Fixture modules: what each provider records for the offline suite, and which recording answers
 * which url.
 *
 * A provider listed here owns both halves of its fixtures, so neither the recorder
 * (`downloadFixtures.js`) nor the offline mocks (`test/offlineFixtures.js`) need to know its paths,
 * its headers or how its pages are paged. A module exports:
 *
 * - `record(tools)`: fetches the pages and writes them with `tools.writeFixture(name, content)`.
 *   `tools` also carries the run config and the browser helpers the generic recorder has.
 * - `route(url, emptyPage)`: the fixture file that answers `url` (a parsed URL), `emptyPage`
 *   ({@link EMPTY_PAGE}) for a page past the end of the recording where the portal really answers
 *   one, or undefined to leave the url to the generic routing.
 *
 * `route` must stay free of imports from the provider: the offline mocks call it from inside a
 * mocked extractor, and importing the provider there would import the mock it sits in.
 *
 * Providers without a module keep the generic recording and routing.
 */

import * as funda from './funda.js';
import * as kamernet from './kamernet.js';
import * as pararius from './pararius.js';
import * as versteigerungspool from './versteigerungspool.js';

/** A recorded page past the end of a search: the provider reads it as no further results. */
export const EMPTY_PAGE = Symbol('empty page');

/** @type {Readonly<Record<string, {record: Function, route: (url: URL, emptyPage: symbol) => (string|symbol|undefined)}>>} */
export const FIXTURE_MODULES = Object.freeze({ funda, kamernet, pararius, versteigerungspool });

/**
 * Which recording answers a url, for a provider with a fixture module.
 *
 * @param {string|undefined} providerId
 * @param {URL} url Parsed by the caller, which needed its host to find the provider.
 * @returns {string|symbol|undefined} A fixture file name, {@link EMPTY_PAGE}, or undefined.
 */
export function routeFixture(providerId, url) {
  const module_ = providerId == null ? null : FIXTURE_MODULES[providerId];
  return module_ == null ? undefined : module_.route(url, EMPTY_PAGE);
}
