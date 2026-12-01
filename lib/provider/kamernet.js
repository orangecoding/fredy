/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * Kamernet, the Dutch portal for rooms, studios and flats to rent (`/huren/kamer-amsterdam`,
 * `/huren/appartement-utrecht`, `/huren/huurwoningen-rotterdam` for all kinds).
 *
 * Kamernet answers node directly. Its result page is a Next.js page that embeds the search result in
 * `__NEXT_DATA__` (`targetPageProps.findListingsResponse`), so it is read over plain HTTP and no
 * browser is started for it. Checked live on 2026-11-29.
 *
 * - A page carries 17 adverts; page N is `pageNo=N`, and a page past the end is an empty list.
 * - `sort=1` is newest first, which is also the default.
 * - The promoted "top ads" the page also embeds are left out: they are not the search's own result.
 * - The rent ceiling (`maxRent`) is a bracket code - `maxRent=5` is "up to €500" - not an amount, so
 *   no price range is read off the url. Guessing the brackets would be worse than not knowing.
 */

import { buildHash, isOneOf } from '../utils.js';
import logger from '../services/logger.js';
import checkIfListingIsActive from '../services/listings/listingActiveTester.js';
import { queryPageUrl } from '../utils/pageUrl.js';
import { readNextData } from '../utils/priceExtractors.js';
/** @import { ParsedListing } from '../types/listing.js' */
/** @import { ProviderConfig } from '../types/providerConfig.js' */

const ORIGIN = 'https://kamernet.nl';

const REQUEST_HEADERS = {
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'nl-NL,nl;q=0.9,en;q=0.8',
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

/**
 * Kamernet's kinds of home, by `listingType`: the slug its advert urls are built from and the word
 * its own cards use.
 */
const LISTING_TYPES = {
  1: { slug: 'kamer', label: 'Kamer' },
  2: { slug: 'appartement', label: 'Appartement' },
  4: { slug: 'studio', label: 'Studio' },
  8: { slug: 'anti-kraak', label: 'Anti-kraak' },
};

/**
 * The page number a result page url asks for.
 *
 * @param {string} url
 * @returns {number}
 */
function requestedPage(url) {
  return Math.max(1, Math.trunc(Number(new URL(url).searchParams.get('pageNo'))) || 1);
}

/**
 * The adverts of a Kamernet result page, each with the link the page itself gives it.
 *
 * The link is taken from the page rather than only built from the advert's type, so an advert of a
 * kind {@link LISTING_TYPES} does not know yet still gets the link Kamernet gave it.
 *
 * @param {string|null} html The result page.
 * @returns {Object[]|null} Null when the page carries no search result.
 */
export function parseSearchPage(html) {
  if (typeof html !== 'string') return null;
  const listings = readNextData(html)?.props?.pageProps?.targetPageProps?.findListingsResponse?.listings;
  if (!Array.isArray(listings)) return null;

  const hrefs = new Map();
  for (const [, href, id] of html.matchAll(/href="(\/huren\/[^"?#]*-(\d+))"/g)) {
    if (!hrefs.has(id)) hrefs.set(id, href);
  }
  return listings.map((listing) => ({ ...listing, href: hrefs.get(String(listing.listingId)) ?? null }));
}

/**
 * Request one result page the way Kamernet is read: plain HTTP with a browser's headers. Shared with
 * the fixture recorder, so a recording is requested exactly as a search run requests it.
 *
 * @param {string} url
 * @returns {Promise<{ok: boolean, status: number, statusText: string, html: string}>}
 */
export async function fetchSearchPage(url) {
  const response = await fetch(url, { headers: REQUEST_HEADERS });
  return { ok: response.ok, status: response.status, statusText: response.statusText, html: await response.text() };
}

/**
 * Read one result page.
 *
 * @param {string} url The search url, its page set by `pageUrl`.
 * @returns {Promise<Object[]>}
 * @throws {Error} When the first page could not be read.
 */
async function getListings(url) {
  const page = requestedPage(url);
  const response = await fetchSearchPage(url);
  if (!response.ok) {
    if (page > 1) return [];
    throw new Error(`Kamernet answered the search ${url} with ${response.status} ${response.statusText}.`);
  }
  const listings = parseSearchPage(response.html);
  if (listings == null) {
    if (page > 1) return [];
    logger.error(`Kamernet's result page ${url} carried no search result.`);
    throw new Error(`Kamernet did not answer the search ${url} with a result page.`);
  }
  return listings;
}

/**
 * An advert's link: the one the page gave it, else the one its type and slugs make.
 *
 * @param {any} o
 * @returns {string|null}
 */
function linkOf(o) {
  if (o.href) return new URL(o.href, ORIGIN).href;
  const type = LISTING_TYPES[o.listingType];
  if (type == null || o.listingId == null || !o.citySlug) return null;
  const street = o.streetSlug ? `/${o.streetSlug}` : '';
  return `${ORIGIN}/huren/${type.slug}-${o.citySlug}${street}/${type.slug}-${o.listingId}`;
}

/**
 * @param {any} o One advert of the search result.
 * @returns {ParsedListing}
 */
function normalize(o) {
  const type = LISTING_TYPES[o.listingType];
  const price = Number(o.totalRentalPrice);
  const size = Number(o.surfaceArea);
  const address = [o.street, o.city].filter(Boolean).join(', ') || null;
  return {
    // The advert's id alone: the provider declares no `priceTracking`, so a price in the hash would
    // store a price change as a second advert and announce it as new.
    id: buildHash(String(o.listingId)),
    title: [type?.label ?? 'Woonruimte', address].filter(Boolean).join(' ') || null,
    link: linkOf(o),
    price: Number.isFinite(price) && price > 0 ? price : null,
    // The rent Kamernet quotes is the total; `utilitiesIncluded` says whether gas, water and power
    // are in it.
    chargesIncluded: o.utilitiesIncluded === true,
    size: Number.isFinite(size) && size > 0 ? size : null,
    // A room or a studio is one room; a flat's room count is not on the card.
    rooms: o.listingType === 1 || o.listingType === 4 ? 1 : null,
    address,
    description: o.availabilityStartDate
      ? `Beschikbaar vanaf ${String(o.availabilityStartDate).slice(0, 10)}`
      : undefined,
    image: o.resizedFullPreviewImageUrl ?? o.fullPreviewImageUrl ?? o.thumbnailUrl ?? null,
  };
}

/**
 * @param {ParsedListing} o
 * @param {string[]} appliedBlackList
 * @returns {boolean}
 */
function applyBlacklist(o, appliedBlackList) {
  return !isOneOf(o.title, appliedBlackList) && !isOneOf(o.description, appliedBlackList);
}

/** @type {ProviderConfig} */
const config = {
  url: null,
  requiredFieldNames: ['id', 'title', 'link', 'price', 'size', 'address'],
  crawlContainer: null,
  crawlFields: {},
  sortByDateParam: 'sort=1',
  pageUrl: queryPageUrl('pageNo'),
  // See the module comment: the ceiling is a bracket code, not an amount.
  priceRangeParams: null,
  getListings,
  normalize,
  activityProbe: checkIfListingIsActive,
  // The search is plain HTTP.
  needsBrowser: false,
};

export const metaInformation = {
  countries: ['nl'],
  name: 'Kamernet',
  baseUrl: `${ORIGIN}/`,
  id: 'kamernet',
};

/**
 * Build a run-scoped provider configuration.
 *
 * @param {{url: string, enabled?: boolean}} sourceConfig The job's entry for this provider.
 * @param {string[]} [blacklist] Terms to filter listings out by.
 * @returns {ProviderConfig}
 */
export const createConfig = (sourceConfig, blacklist = []) => ({
  ...config,
  enabled: sourceConfig.enabled,
  url: sourceConfig.url,
  filter: (listing) => applyBlacklist(listing, blacklist ?? []),
});

export { config, normalize };
