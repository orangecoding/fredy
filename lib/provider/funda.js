/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * Funda, the largest property portal in the Netherlands, for homes to buy (`/zoeken/koop`) and to
 * rent (`/zoeken/huur`).
 *
 * Funda answers node with a challenge page ("Je bent bijna op de pagina die je zoekt") served with a
 * 200, so the search is read in the run's stealth browser. Its result page is a Nuxt application
 * that embeds the whole search result in `__NUXT_DATA__` - the same listing documents its own map
 * and cards are drawn from - so the cards are read from there rather than from markup whose classes
 * are Tailwind utilities and change with every deploy. Checked live on 2026-11-29.
 *
 * - A result page carries 15 adverts; page N is `search_result=N`.
 * - `sort=publish_date_sort_order_desc` is newest first. Funda itself rewrites the older spelling
 *   `sort="date_down"` to it.
 * - A page past the end answers with an empty list, and the payload names the page it answered for,
 *   which is how a redirect to a different page is told apart from the page asked for.
 * - The price filter is `price=min-max`, with or without the quotes the site's own links carry.
 *
 * The card carries only the advert's one-line promo text. `fetchDetails` opens the advert's own page
 * in the same browser and reads the full description off its Nuxt payload
 * (`data.cachedListingData_<lang>_<id>.description.content`), where the page's "Omschrijving" panel
 * is drawn from. The page's JSON-LD carries only a generated one-liner. Checked live on 2026-11-30.
 */

import { buildHash, isOneOf } from '../utils.js';
import puppeteerExtractor from '../services/extractor/puppeteerExtractor.js';
import { probePageInBrowser } from '../services/extractor/browserPageProbe.js';
import { readNuxtPayload } from '../utils/nuxtPayload.js';
import { queryPageUrl } from '../utils/pageUrl.js';
import { publicationDate } from '../utils/publicationDate.js';
import { toListingImages } from '../utils/listingImages.js';
import logger from '../services/logger.js';
/** @import { ParsedListing } from '../types/listing.js' */
/** @import { ProviderConfig } from '../types/providerConfig.js' */

const ORIGIN = 'https://www.funda.nl';
const IMAGE_ORIGIN = 'https://cloud.funda.nl/';

/** The width Funda's CDN is asked to scale a picture to. Its own cards ask for 464. */
const IMAGE_WIDTH = 720;

/** The title of Funda's bot wall, which it serves with a 200 on whatever url was asked for. */
const WALL_TITLE = /bijna op de pagina/i;

/**
 * The title of a home that is sold or rented ("Appartement verhuurd: ..."). Funda keeps its page up. One
 * sold or rented subject to contract is still titled "te koop" or "te huur".
 */
const OFF_MARKET_TITLE = /^[^:]*\b(?:verkocht|verhuurd):/i;

/** The pause between two detail pages: each is a full browser navigation on a bot-guarded site. */
const DETAIL_FETCH_DELAY_MS = 1000;
const DETAIL_FETCH_JITTER_MS = 1000;

/** How the payload names the kinds of property, in the words Funda's own cards use. */
const OBJECT_TYPE_LABELS = {
  apartment: 'Appartement',
  house: 'Huis',
  parking: 'Parkeerplaats',
  land: 'Bouwgrond',
  storage_space: 'Opslagruimte',
  berth: 'Ligplaats',
  substructure: 'Standplaats',
  pitch: 'Standplaats',
};

/**
 * The page number a result page url asks for.
 *
 * @param {string} url
 * @returns {number}
 */
function requestedPage(url) {
  return Math.max(1, Math.trunc(Number(new URL(url).searchParams.get('search_result'))) || 1);
}

/**
 * The search state of a Funda result page.
 *
 * @param {string|null} html The rendered result page.
 * @returns {{listings: any[], page: number|null}|null} Null when the page carries no search state,
 *   which is what a bot wall or a page from somewhere else looks like.
 */
export function readSearchState(html) {
  const search = readNuxtPayload(html)?.pinia?.search;
  if (search == null || !Array.isArray(search.listings)) {
    return null;
  }
  const page = Number(search.criteria?.page);
  return { listings: search.listings, page: Number.isFinite(page) ? page : null };
}

/**
 * Read one result page.
 *
 * @param {string} url The search url, its page set by `pageUrl`.
 * @param {any} browser The run's browser.
 * @returns {Promise<Object[]>}
 * @throws {Error} When the first page could not be read, so the run reports a failure rather than
 *   a search that found nothing.
 */
async function getListings(url, browser) {
  const page = requestedPage(url);
  const html = await puppeteerExtractor(url, null, { browser, name: 'funda' });
  const state = readSearchState(html);
  if (state == null) {
    if (page > 1) return [];
    throw new Error(`Funda did not answer the search ${url} with a result page.`);
  }
  // Funda answers a page past the end with the last page there is; that one was read already.
  if (state.page != null && state.page !== page) {
    return [];
  }
  return state.listings;
}

/**
 * A listing's price: the rent per month or the asking price.
 *
 * New-build projects carry a range rather than one figure. Its lower bound is what Funda's own card
 * leads with ("vanaf"), and the one a price ceiling is compared against.
 *
 * @param {any} price The payload's `price` object.
 * @returns {number|null}
 */
function priceOf(price) {
  const figure =
    price?.rent_price?.[0] ??
    price?.selling_price?.[0] ??
    price?.rent_price_range?.gte ??
    price?.selling_price_range?.gte;
  const number = Number(figure);
  return Number.isFinite(number) && number > 0 ? number : null;
}

/**
 * The street address with its house number, as Funda writes it ("Waverstraat 68-2").
 *
 * @param {any} address The payload's `address` object.
 * @returns {string|null}
 */
function streetOf(address) {
  if (address?.street_name == null) return null;
  const number = [address.house_number, address.house_number_suffix].filter((part) => part != null && part !== '');
  return [address.street_name, number.join('-')].filter((part) => part.length > 0).join(' ');
}

/**
 * The full address: street, postcode and city ("Waverstraat 68-2, 1079 VN Amsterdam").
 *
 * @param {any} address The payload's `address` object.
 * @returns {string|null}
 */
function addressOf(address) {
  if (address == null) return null;
  const postcode = String(address.postal_code ?? '').replace(/^(\d{4})\s*([A-Z]{2})$/i, '$1 $2');
  const town = [postcode, address.city].filter((part) => part != null && String(part).trim() !== '').join(' ');
  const full = [streetOf(address), town].filter((part) => part != null && part !== '').join(', ');
  return full.length > 0 ? full : null;
}

/**
 * A picture's url on Funda's CDN.
 *
 * @param {unknown} id A `photo_image_id` entry, e.g. `tiara-media/<uuid>/<uuid>`.
 * @returns {string|null}
 */
function pictureUrl(id) {
  if (typeof id !== 'string' || id.length === 0) return null;
  return `${IMAGE_ORIGIN}${id.replace(/^\//, '')}?options=width=${IMAGE_WIDTH}`;
}

/**
 * @param {any} o One listing of the search state.
 * @returns {ParsedListing}
 */
function normalize(o) {
  const price = priceOf(o.price);
  const street = streetOf(o.address);
  const kind = OBJECT_TYPE_LABELS[o.object_type];
  const pictures = (Array.isArray(o.photo_image_id) ? o.photo_image_id : []).map(pictureUrl).filter(Boolean);
  const size = Number(o.floor_area?.[0] ?? o.floor_area_range?.gte);
  const rooms = Number(o.number_of_rooms);
  return {
    // The advert's id alone: the provider declares no `priceTracking`, so a price in the hash would
    // store a price change as a second advert and announce it as new.
    id: buildHash(String(o.id)),
    title: [kind, street ?? o.address?.city].filter(Boolean).join(' ') || null,
    link: o.object_detail_page_relative_url ? new URL(o.object_detail_page_relative_url, ORIGIN).href : null,
    price,
    size: Number.isFinite(size) && size > 0 ? size : null,
    rooms: Number.isFinite(rooms) && rooms > 0 ? rooms : null,
    address: addressOf(o.address),
    description: o.promo_text || undefined,
    image: pictures[0] ?? null,
    images: toListingImages(pictures),
    energyClass: typeof o.energy_label === 'string' && /^[A-G]\+*$/.test(o.energy_label) ? o.energy_label : undefined,
    publishedAt: publicationDate(o.publish_date),
  };
}

/**
 * The full description of an advert, read off the Nuxt payload of its detail page.
 *
 * The payload keys the advert as `cachedListingData_<lang>_<id>`, the id being the last segment of
 * the advert's url. Only that entry is read, so a page that turned out to be another advert's adds
 * nothing.
 *
 * @param {string|null} html The rendered detail page.
 * @param {string} link The advert's url, `/detail/huur/<city>/<slug>/<id>/`.
 * @returns {string|null} The description with its whitespace collapsed, or null when the page carries
 *   none (bot wall, removed advert, another page).
 */
export function readDetailDescription(html, link) {
  const id = /\/(\d+)\/?$/.exec(new URL(link, ORIGIN).pathname)?.[1];
  const data = readNuxtPayload(html)?.data;
  if (id == null || data == null || typeof data !== 'object') return null;
  const entry = Object.entries(data).find(([key]) => key.startsWith('cachedListingData_') && key.endsWith(`_${id}`));
  const content = entry?.[1]?.description?.content;
  if (typeof content !== 'string') return null;
  const text = content.replace(/\s+/g, ' ').trim();
  return text.length > 0 ? text : null;
}

/**
 * Add the advert's full description to a listing found on a result page. See the module comment.
 *
 * @param {ParsedListing} listing The listing as `normalize` produced it.
 * @param {any} browser The run's browser.
 * @returns {Promise<ParsedListing>} The listing with `description` replaced by the full text, or the
 *   listing unchanged when its page could not be read. Never rejects.
 */
async function fetchDetails(listing, browser) {
  if (!listing?.link) return listing;
  try {
    const html = await puppeteerExtractor(listing.link, null, { browser, name: 'funda_details' });
    const description = readDetailDescription(html, listing.link);
    return description == null ? listing : { ...listing, description };
  } catch (error) {
    logger.warn(`Could not fetch the Funda detail page of listing '${listing.id}'.`, error?.message || error);
    return listing;
  }
}

/**
 * @param {ParsedListing} o
 * @param {string[]} appliedBlackList
 * @returns {boolean}
 */
function applyBlacklist(o, appliedBlackList) {
  return !isOneOf(o.title, appliedBlackList) && !isOneOf(o.description, appliedBlackList);
}

/**
 * Funda's price filter, `price=1000-2000`, also written `price="1000-2000"`.
 *
 * @param {string} url
 * @returns {{min: string|null, max: string|null}}
 */
export function parsePriceRange(url) {
  const raw = new URL(url).searchParams.get('price');
  const match = raw?.replace(/"/g, '').match(/^(\d*)-(\d*)$/);
  return match == null ? { min: null, max: null } : { min: match[1] || null, max: match[2] || null };
}

/**
 * Whether a stored advert is still on offer. Funda answers a removed advert with a 404, and keeps the page
 * of a sold or rented one under another title.
 *
 * @param {string} link
 * @param {any} browser
 * @returns {Promise<number>}
 */
function browserActivityProbe(link, browser) {
  return probePageInBrowser(link, browser, {
    isAdvert: (finalUrl) => finalUrl.pathname.includes('/detail/'),
    isWall: (title) => WALL_TITLE.test(title),
    isGone: ({ title }) => OFF_MARKET_TITLE.test(title),
  });
}

/** @type {ProviderConfig} */
const config = {
  url: null,
  requiredFieldNames: ['id', 'title', 'link', 'price', 'size', 'address'],
  crawlContainer: null,
  crawlFields: {},
  sortByDateParam: 'sort=publish_date_sort_order_desc',
  pageUrl: queryPageUrl('search_result'),
  priceRangeParams: { parse: parsePriceRange },
  getListings,
  normalize,
  fetchDetails,
  detailFetchDelayMs: DETAIL_FETCH_DELAY_MS,
  detailFetchJitterMs: DETAIL_FETCH_JITTER_MS,
  browserActivityProbe,
};

export const metaInformation = {
  countries: ['nl'],
  name: 'Funda',
  baseUrl: `${ORIGIN}/`,
  id: 'funda',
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
