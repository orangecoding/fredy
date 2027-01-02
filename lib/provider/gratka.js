/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { randomUUID } from 'node:crypto';
import * as cheerio from 'cheerio';
import { buildHash, isOneOf } from '../utils.js';
import checkIfListingIsActive, { readAdRedirect } from '../services/listings/listingActiveTester.js';
import { wallClockInZone } from '../utils/publicationDate.js';
import { queryPageUrl } from '../utils/pageUrl.js';
import { readNuxtPayload } from '../utils/nuxtPayload.js';
import logger from '../services/logger.js';
/** @import { ListingImage, ParsedListing } from '../types/listing.js' */
/** @import { ProviderConfig } from '../types/providerConfig.js' */

const BASE_URL = 'https://gratka.pl/';
const SEARCH_PATH = /^\/nieruchomosci\/(?:domy|mieszkania|dzialki-grunty|pokoje|lokale-uzytkowe)(?:\/|$)/;
// `ob` is a standalone advert, `oi` one unit of a development; both carry their own price.
const ADVERT_PATH = /^\/nieruchomosci\/[\w-]+\/o[bi]\/\d+$/;
const PROJECT_PATH = /^\/nieruchomosci\/(?:nowe-)?inwestycje\/[\w-]+(?:\/|$)/;
const GRATKA_HOSTS = new Set(['gratka.pl', 'www.gratka.pl']);
const MAX_REDIRECTS = 10;
// Gratka assigns every visitor without a `gbuuid_v2` cookie a fresh experiment bucket, grouped or
// flat (see parseSearchPage). One id for the life of the process keeps a run's pages, and one run
// and the next, in the same bucket; runs that disagree reach back to different adverts, and the
// older ones at the far end would be reported as new.
const VISITOR_COOKIE = `gbuuid_v2=${randomUUID()}`;
const REQUEST_HEADERS = {
  'User-Agent': 'Mozilla/5.0',
  'Accept-Language': 'pl-PL,pl;q=0.9',
  Cookie: VISITOR_COOKIE,
};

/**
 * Read the server-rendered search, distinguishing an empty search from a changed schema.
 * @param {string} html
 * @returns {{items: Object[], pagination: {currentPage: number, totalPages: number}}}
 */
export function parseSearchPage(html) {
  // The payload is decoded by the module every Nuxt portal shares; a page without one, or with
  // one that does not parse, reads as no data, which the checks below report as a changed schema.
  const data = /** @type {any} */ (readNuxtPayload(html))?.data ?? null;
  const entry = (prefix) => Object.entries(data ?? {}).find(([key]) => key.startsWith(prefix))?.[1]?.data;
  const searchResult = entry('property-listing-data-')?.searchResult;
  // Gratka runs an experiment that groups a development's units, and which list a visitor gets
  // follows its `gbuuid_v2` cookie (VISITOR_COOKIE), so Fredy can be in either. A group's first unit
  // is a full card. The others come as stubs without title or pictures, and only a preview of them
  // (4 of 16 for one development), so they are left out; the flat list has the same ids as full cards.
  const groups = searchResult?.propertyGroups;
  const properties = groups ?? searchResult?.properties;
  const parameters = entry('decode-listing-url-query-')?.decodeListingUrl?.listingParameters;
  if (
    !Array.isArray(properties?.nodes) ||
    !Number.isInteger(properties.totalCount) ||
    properties.totalCount < 0 ||
    !Number.isInteger(parameters?.pageNumber) ||
    parameters.pageNumber < 1 ||
    !Number.isInteger(parameters.numberOfResults) ||
    parameters.numberOfResults < 1
  ) {
    throw new Error('Gratka returned no valid search payload. The page may be blocked or its format changed.');
  }
  return {
    items: groups ? properties.nodes.map((group) => group?.primary).filter((card) => card != null) : properties.nodes,
    pagination: {
      currentPage: parameters.pageNumber,
      totalPages: Math.ceil(properties.totalCount / parameters.numberOfResults),
    },
  };
}

/**
 * Read the server-rendered advert from a Gratka detail page's `__NUXT_DATA__`, or null when absent.
 * @param {string} html
 * @returns {Object|null}
 */
export function parseDetailPage(html) {
  const data = /** @type {any} */ (readNuxtPayload(html))?.data ?? null;
  const entry = Object.entries(data ?? {}).find(([key]) => key.startsWith('property-details-'))?.[1];
  const propertyData = entry?.data?.propertyData ?? entry?.propertyData ?? null;
  return propertyData != null && typeof propertyData === 'object' && propertyData.id != null ? propertyData : null;
}

/**
 * Read price bounds from either Gratka's query params (`cena-calkowita:min`/`max`) or canonical
 * path segments (`/od-X-do-Y/`, `/od-X/`, `/do-Y/`).
 * @param {string} url
 * @returns {{min: string|null, max: string|null}}
 */
export function parsePriceRange(url) {
  const parsed = new URL(url);
  let min = parsed.searchParams.get('cena-calkowita:min');
  let max = parsed.searchParams.get('cena-calkowita:max');
  for (const segment of parsed.pathname.split('/')) {
    const both = /^od-(\d+)-do-(\d+)$/.exec(segment);
    if (both) {
      min ??= both[1];
      max ??= both[2];
      continue;
    }
    const lower = /^od-(\d+)$/.exec(segment);
    if (lower) {
      min ??= lower[1];
      continue;
    }
    const upper = /^do-(\d+)$/.exec(segment);
    if (upper) {
      max ??= upper[1];
    }
  }
  return { min: min || null, max: max || null };
}

/**
 * Fetch a Gratka page while following only HTTPS redirects to Gratka's own hosts.
 * @param {string|URL} url
 * @param {RequestInit} init
 * @returns {Promise<{response: Response, url: string}>}
 */
export async function fetchGratkaPage(url, init = {}) {
  let target = new URL(url);
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    if (
      target.protocol !== 'https:' ||
      !GRATKA_HOSTS.has(target.hostname) ||
      target.port !== '' ||
      target.username !== '' ||
      target.password !== ''
    ) {
      throw new Error(`Gratka redirected the search to an unsupported URL: ${target}.`);
    }
    const response = await fetch(target, { ...init, redirect: 'manual' });
    if (response.status < 300 || response.status >= 400) return { response, url: target.toString() };
    const location = response.headers.get('location');
    if (location == null) throw new Error('Gratka redirected the search without a Location header.');
    if (redirects === MAX_REDIRECTS) throw new Error('Gratka exceeded the redirect limit.');
    target = new URL(location, target);
  }
  throw new Error('Gratka exceeded the redirect limit.');
}

/**
 * Fetch one result page of newest adverts, keeping the user's filters intact.
 *
 * The page is the URL's `page` (see `pageUrl`), absent on page 1: Gratka answers an explicit first
 * page with 404. A later page that answers 404, or with a page number other than the one asked for,
 * is past the end of the search (adverts expiring while a run pages through move the end forward),
 * so it reads as empty and ends the walk rather than failing the run.
 *
 * @param {string} url
 * @returns {Promise<Object[]>}
 */
async function getListings(url) {
  const searchUrl = new URL(url);
  if (
    searchUrl.protocol !== 'https:' ||
    !GRATKA_HOSTS.has(searchUrl.hostname) ||
    searchUrl.port !== '' ||
    searchUrl.username !== '' ||
    searchUrl.password !== '' ||
    !SEARCH_PATH.test(searchUrl.pathname)
  ) {
    throw new Error(
      'Gratka supports Polish real estate searches: https://gratka.pl/nieruchomosci/domy|mieszkania|dzialki-grunty|pokoje|lokale-uzytkowe/...',
    );
  }
  // Use one canonical host; Gratka's redirects may further canonicalise paths and filters, and keep
  // `page` and `sort` while doing so.
  searchUrl.hostname = 'gratka.pl';
  searchUrl.pathname = searchUrl.pathname.replace(/\/+$/, '');
  searchUrl.searchParams.set('sort', 'newest');
  const page = Math.max(1, Math.trunc(Number(searchUrl.searchParams.get('page'))) || 1);
  if (page === 1) searchUrl.searchParams.delete('page');
  else searchUrl.searchParams.set('page', String(page));
  const { response } = await fetchGratkaPage(searchUrl, {
    headers: REQUEST_HEADERS,
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 404 && page > 1) return [];
  if (!response.ok) throw new Error(`Gratka search failed: ${response.status} ${response.statusText}`);
  const { items, pagination } = parseSearchPage(await response.text());
  if (pagination.currentPage !== page) {
    if (page > 1) return [];
    throw new Error(`Gratka returned page ${pagination.currentPage} instead of ${page}.`);
  }
  const adverts = new Map();
  for (const item of items) {
    if (item?.id != null && !adverts.has(item.id)) adverts.set(item.id, item);
  }
  return [...adverts.values()].filter((item) => {
    // Development cards describe several properties and may carry no single asking price.
    if (item.development != null && item.price == null) return false;
    // Every listing is stored as PLN; a seller pricing in EUR or USD is skipped rather than failing the run.
    return item.price?.currency == null || item.price.currency === 'PLN';
  });
}

/** @param {unknown} value @returns {number|null} */
function numberOf(value) {
  const normalized =
    typeof value === 'string' && value.trim() !== ''
      ? Number(value.trim().replace(/\s+/g, '').replace(',', '.'))
      : value;
  return typeof normalized === 'number' && Number.isFinite(normalized) && normalized > 0 ? normalized : null;
}

/**
 * "4 pokoje" is 4. Gratka's top bucket, "więcej niż 9 pokoi", is read as its lower bound 10, so a
 * minimum-rooms filter still applies to it.
 * @param {unknown} label
 * @returns {number|null}
 */
function roomsOf(label) {
  if (typeof label === 'number') return numberOf(label);
  if (typeof label !== 'string') return null;
  if (/^więcej niż (\d+)/i.test(label)) return Number(/^więcej niż (\d+)/i.exec(label)[1]) + 1;
  return numberOf(/^(\d+)/.exec(label)?.[1]);
}

/**
 * The day Gratka says an advert was added. Accepts `YYYY-MM-DD` or `DD.MM.YYYY`, read as midnight
 * in Poland.
 * @param {unknown} value
 * @returns {number|undefined}
 */
function addedAt(value) {
  if (typeof value !== 'string') return undefined;
  let year;
  let month;
  let day;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  const dmy = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value.trim());
  if (iso) {
    [year, month, day] = iso.slice(1).map(Number);
  } else if (dmy) {
    [day, month, year] = dmy.slice(1).map(Number);
  } else {
    return undefined;
  }
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return undefined;
  return wallClockInZone({ year, month, day }, 'Europe/Warsaw');
}

/**
 * A photo id is the original picture's url, base64 encoded.
 * @param {unknown} id
 * @returns {string|null}
 */
function photoUrl(id) {
  if (typeof id !== 'string') return null;
  try {
    const url = new URL(Buffer.from(id, 'base64').toString('utf8'));
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Collect floor plans (first) and regular photos, deduplicated by URL.
 * @param {Object} raw
 * @returns {ListingImage[]}
 */
function galleryOf(raw) {
  const seen = new Set();
  const images = [];
  for (const plan of raw?.plans ?? []) {
    const url = photoUrl(plan?.id);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    images.push({ url, floorPlan: /** @type {const} */ (true) });
  }
  for (const photo of raw?.photos ?? []) {
    const url = photoUrl(photo?.id);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    images.push({ url });
  }
  return images;
}

/**
 * Where an advert is, as a geocoder and a location filter can read it.
 *
 * Gratka lists the levels most general first. A city with county rights is a level of its own:
 * `[voivodeship, town, district, sub-district]`. Everywhere else the second level is the county,
 * whose name is a lowercase adjective (`krakowski`), followed by the municipality and the village:
 * `[voivodeship, county, municipality, village]`. The county says little about where a house is,
 * so it is left out.
 *
 * @param {Object|null|undefined} location The card's `location`.
 * @returns {string|null}
 */
function addressOf(location) {
  const levels = (location?.location ?? []).filter((level) => typeof level === 'string' && level.trim());
  const [province, second, ...rest] = levels.map((level) => level.trim());
  const street = typeof location?.street === 'string' ? location.street.trim() : '';
  const parts =
    second != null && /^\p{Ll}/u.test(second)
      ? // [voivodeship, county, municipality, village]: the village, then the municipality it belongs to.
        [street, rest[1] ?? rest[0], rest[0], province]
      : // [voivodeship, town, district, sub-district]: the street, or the finest district without one.
        [street || rest.at(-1), second, province];
  const present = parts.filter(Boolean);
  return present.length ? [...new Set(present)].join(', ') : null;
}

/**
 * The living space. The card's `area` is cut to whole square metres, and the price per square metre
 * it also carries was worked out from the exact one, so the exact figure is recovered from those two
 * where they agree with `area`.
 * @param {Object} raw A Gratka search card.
 * @returns {number|null}
 */
function sizeOf(raw) {
  const area = numberOf(raw.area);
  const price = numberOf(raw.price?.amount);
  const perSquareMetre = numberOf(raw.priceM2?.amount);
  if (area == null || price == null || perSquareMetre == null) return area;
  const exact = Math.round((price / perSquareMetre) * 100) / 100;
  return exact >= area && exact < area + 1 ? exact : area;
}

/**
 * @param {Object} raw A Gratka search card.
 * @returns {ParsedListing}
 */
function normalize(raw) {
  const images = galleryOf(raw);
  const headline = typeof raw.advertisementText === 'string' ? raw.advertisementText.trim() : '';
  const fallback = typeof raw.title === 'string' ? raw.title.trim() : '';
  const price = numberOf(raw.price?.amount);
  return {
    id: buildHash(String(raw.id), price == null ? null : String(price)),
    title: headline || (fallback ? fallback[0].toUpperCase() + fallback.slice(1) : null),
    link: typeof raw.url === 'string' && ADVERT_PATH.test(raw.url) ? `${BASE_URL}${raw.url.slice(1)}` : null,
    price,
    currency: 'PLN',
    size: sizeOf(raw),
    rooms: roomsOf(raw.numberOfRooms),
    address: addressOf(raw.location),
    description: typeof raw.description === 'string' ? raw.description.trim() || null : null,
    publishedAt: addedAt(raw.addedAt),
    image: images[0]?.url ?? null,
    images,
  };
}

/**
 * Convert Gratka's HTML description into readable plain text.
 * @param {unknown} value
 * @returns {string|null}
 */
function plainText(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const withBreaks = trimmed.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(?:p|div|li|h[1-6])>/gi, '\n');
  const text = cheerio
    .load(withBreaks)
    .text()
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text || null;
}

/**
 * Look up a label across Gratka's detail information lists.
 * @param {Object} prop
 * @param {RegExp} labelPattern
 * @returns {string|null}
 */
function detailParam(prop, labelPattern) {
  const lists = [prop?.detailedInformation, prop?.buildingDetailedInformation, prop?.offerDetailedInformation];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    const hit = list.find((item) => typeof item?.label === 'string' && labelPattern.test(item.label));
    if (typeof hit?.value === 'string' && hit.value.trim()) return hit.value.trim();
  }
  return null;
}

/**
 * Extract coordinates from Gratka's detail `location.map.center`.
 * @param {Object} prop
 * @returns {{latitude?: number, longitude?: number}}
 */
function detailCoordinates(prop) {
  const lat = Number(prop?.location?.map?.center?.latitude);
  const lng = Number(prop?.location?.map?.center?.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return {};
  return { latitude: lat, longitude: lng };
}

/**
 * Extract construction year from Gratka's detail parameters.
 * @param {Object} prop
 * @returns {number|null}
 */
function detailBuildYear(prop) {
  const raw = detailParam(prop, /^rok budowy$/i);
  const match = raw ? /\b(1\d{3}|20\d{2}|2100)\b/.exec(raw) : null;
  if (!match) return null;
  const year = Number(match[1]);
  return year >= 1500 && year <= 2100 ? year : null;
}

/**
 * Extract rental monthly charges (`Dodatkowe koszty` / `Czynsz`) from Gratka's detail parameters.
 * @param {Object} prop
 * @returns {{chargesIncluded?: boolean, charges?: number}}
 */
function detailRentalCharges(prop) {
  if (prop?.transaction !== 'RENT') return {};
  const raw = detailParam(prop, /^(?:dodatkowe koszty|czynsz)/i);
  if (!raw) return {};
  const numeric = raw.replace(/[^\d.,]/g, '');
  const charges = numberOf(numeric);
  return charges != null ? { chargesIncluded: false, charges } : {};
}

/**
 * Whether a parsed Gratka detail advert is still active.
 * @param {Object} prop
 * @returns {boolean}
 */
function isDetailActive(prop) {
  if (prop?.status != null && prop.status !== 200) return false;
  if (prop?.archiveCategoryRedirectUrl) return false;
  return true;
}

/**
 * Fetch and parse a single Gratka advert page.
 * @param {string} url
 * @returns {Promise<Object|null>}
 */
async function loadDetailProperty(url) {
  let target;
  try {
    target = new URL(url);
  } catch {
    return null;
  }
  if (
    target.protocol !== 'https:' ||
    !GRATKA_HOSTS.has(target.hostname) ||
    target.port !== '' ||
    target.username !== '' ||
    target.password !== '' ||
    !ADVERT_PATH.test(target.pathname)
  ) {
    return null;
  }
  target.hostname = 'gratka.pl';
  const { response } = await fetchGratkaPage(target, {
    headers: REQUEST_HEADERS,
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) return null;
  return parseDetailPage(await response.text());
}

/**
 * Enrich a Gratka listing with full description, full gallery + floor plans, coordinates, build
 * year and rental charges.
 * @param {ParsedListing} listing
 * @returns {Promise<ParsedListing>}
 */
async function fetchDetails(listing) {
  if (!listing?.link) return listing;
  try {
    const prop = await loadDetailProperty(listing.link);
    if (!prop || !isDetailActive(prop)) return listing;
    const description = plainText(prop.description);
    const images = galleryOf(prop);
    const coords = detailCoordinates(prop);
    const buildYear = detailBuildYear(prop);
    const charges = listing.charges == null ? detailRentalCharges(prop) : {};
    const address = listing.address ?? addressOf(prop.location);
    return {
      ...listing,
      ...(description ? { description } : {}),
      ...(images.length > 0 ? { image: listing.image ?? images[0].url, images } : {}),
      ...coords,
      ...(buildYear != null ? { buildYear } : {}),
      ...charges,
      ...(address ? { address } : {}),
    };
  } catch (error) {
    logger.warn(`Gratka detail fetch failed for ${listing.link}: ${error.message}`);
    return listing;
  }
}

/**
 * Whether a URL points to a multi-unit development page rather than a single advert.
 * @param {string} url
 * @returns {boolean}
 */
function isProjectUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && GRATKA_HOSTS.has(parsed.hostname) && PROJECT_PATH.test(parsed.pathname);
  } catch {
    return false;
  }
}

/**
 * Read one complete listing off a Gratka advert URL for manual import.
 * @param {string} url
 * @returns {Promise<ParsedListing|null>}
 */
async function fetchListingByUrl(url) {
  if (isProjectUrl(url)) return null;
  try {
    const prop = await loadDetailProperty(url);
    if (!prop || !isDetailActive(prop)) return null;
    if (prop.price?.currency != null && prop.price.currency !== 'PLN') return null;
    const addedDate = detailParam(prop, /^data dodania$/i);
    const base = normalize({
      id: prop.id,
      title: prop.title,
      advertisementText: prop.advertisementText,
      url: typeof prop.url === 'string' ? prop.url : new URL(url).pathname,
      price: prop.price,
      priceM2: prop.priceM2,
      area: prop.area,
      numberOfRooms: prop.numberOfRooms ?? prop.numberOfRoomsCount,
      location: prop.location,
      description: plainText(prop.description),
      addedAt: addedDate ?? prop.addedAt,
      photos: prop.photos,
      plans: prop.plans,
    });
    if (!base.id || !base.link || !base.title) return null;
    const coords = detailCoordinates(prop);
    const buildYear = detailBuildYear(prop);
    const charges = detailRentalCharges(prop);
    return {
      ...base,
      ...coords,
      ...(buildYear != null ? { buildYear } : {}),
      ...charges,
    };
  } catch (error) {
    logger.warn(`Gratka fetchListingByUrl failed for ${url}: ${error.message}`);
    return null;
  }
}

/**
 * Read the current asking price off a Gratka advert page without a browser.
 * @param {{link: string}} listing
 * @returns {Promise<number|null>}
 */
async function priceProbe(listing) {
  if (!listing?.link) return null;
  try {
    const prop = await loadDetailProperty(listing.link);
    if (!prop || !isDetailActive(prop)) return null;
    if (prop.price?.currency != null && prop.price.currency !== 'PLN') return null;
    return numberOf(prop.price?.amount);
  } catch {
    return null;
  }
}

const readRedirect = readAdRedirect({
  adId: (url) => (ADVERT_PATH.test(url.pathname) ? url.pathname.split('/').at(-1) : null),
  isGone: (url) => SEARCH_PATH.test(url.pathname),
});

/**
 * Whether an advert is still online. A withdrawn one redirects to a search in its town, one whose slug
 * changed to its new address. Checked live on 2026-12-22.
 *
 * @param {string} link
 * @returns {Promise<number>} See {@link checkIfListingIsActive}.
 */
function activityProbe(link) {
  return checkIfListingIsActive(link, null, readRedirect);
}

/** @type {ProviderConfig} */
const config = {
  url: null,
  requiredFieldNames: ['id', 'title', 'link'],
  crawlContainer: null,
  crawlFields: {},
  sortByDateParam: 'sort=newest',
  // `page=N`, absent on page 1, which Gratka answers with 404 when it is spelled out.
  pageUrl: queryPageUrl('page'),
  priceRangeParams: { parse: parsePriceRange },
  needsBrowser: false,
  getListings,
  normalize,
  fetchDetails,
  fetchListingByUrl,
  isProjectUrl,
  activityProbe,
  priceTracking: { probe: priceProbe },
};

export const metaInformation = {
  id: 'gratka',
  name: 'Gratka',
  baseUrl: BASE_URL,
  countries: ['pl'],
  currency: 'PLN',
};

/**
 * @param {{url: string, enabled?: boolean}} sourceConfig
 * @param {string[]} [blacklist]
 * @returns {ProviderConfig}
 */
export const createConfig = (sourceConfig, blacklist = []) => ({
  ...config,
  enabled: sourceConfig.enabled,
  url: sourceConfig.url,
  filter: (listing) =>
    listing.title != null && !isOneOf(listing.title, blacklist) && !isOneOf(listing.description, blacklist),
});

export { config };
