/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import * as cheerio from 'cheerio';
import { buildHash, isOneOf } from '../utils.js';
import checkIfListingIsActive, { readAdRedirect } from '../services/listings/listingActiveTester.js';
import { wallClockInZone } from '../utils/publicationDate.js';
import { queryPageUrl } from '../utils/pageUrl.js';
import logger from '../services/logger.js';
/** @import { ParsedListing } from '../types/listing.js' */
/** @import { ProviderConfig } from '../types/providerConfig.js' */

const BASE_URL = 'https://www.domiporta.pl/';
const DOMIPORTA_HOSTS = new Set(['domiporta.pl', 'www.domiporta.pl']);
const MAX_REDIRECTS = 10;
const REQUEST_HEADERS = { 'User-Agent': 'Mozilla/5.0', 'Accept-Language': 'pl-PL,pl;q=0.9' };
// "Od najnowszych": newest on the portal first. The portal's unlabelled default, SortDateDescending, is not.
const NEWEST_FIRST = 'InsertionDateDescending';
const SEARCH_PATH = /^\/(?:dom|mieszkanie|dzialka|dzialke|pokoj|lokal)\/(?:sprzedam|wynajme)(?:\/|$)/;
// An advert: /nieruchomosci/<slug>/<id>. One flat of a development: /nowe/ogloszenie/<slug>_<id>.
const ADVERT_PATH = /^\/nieruchomosci\/[\w-]+\/(\d+)$/;
const UNIT_PATH = /^\/nowe\/ogloszenie\/[\w-]+_(\d+)$/;
const GENERIC_TITLE =
  /^(?:dom|mieszkanie|kawalerka|działka|dzialka|pokój|pokoj|lokal)(?:\s+na\s+(?:sprzedaż|sprzedaz|wynajem))?$/i;
const INVALID_PAGE = 'Domiporta returned no valid search page. The page may be blocked or its format changed.';
/** The notice on the page of an archived advert, which Domiporta keeps up with a 200. */
const ARCHIVED_NOTICE = 'To ogłoszenie jest już nieaktualne';

/**
 * Fetch a Domiporta page while following only HTTPS redirects to Domiporta's own hosts.
 * @param {string|URL} url
 * @param {RequestInit} [init]
 * @returns {Promise<{response: Response, url: string}>}
 */
export async function fetchDomiportaPage(url, init = {}) {
  let target = new URL(url);
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    if (
      target.protocol !== 'https:' ||
      !DOMIPORTA_HOSTS.has(target.hostname) ||
      target.port !== '' ||
      target.username !== '' ||
      target.password !== ''
    ) {
      throw new Error(`Domiporta redirected the search to an unsupported URL: ${target}.`);
    }
    const response = await fetch(target.toString(), { ...init, redirect: 'manual' });
    if (!(response.status >= 300 && response.status < 400)) return { response, url: target.toString() };
    const location = response.headers.get('location');
    if (location == null) throw new Error('Domiporta redirected the search without a Location header.');
    if (redirects === MAX_REDIRECTS) throw new Error('Domiporta exceeded the redirect limit.');
    target = new URL(location, target);
  }
  throw new Error('Domiporta exceeded the redirect limit.');
}

/**
 * Read the adverts off the search page's schema.org data, distinguishing an empty search from a
 * changed page.
 *
 * A search with results describes them as an `ItemList` of `RealEstateListing`s. An empty search
 * has no list, but still the page skeleton every search page shares (`.listing__container`);
 * without either, the page is not a search result. A list none of whose entries is a Domiporta
 * advert is a changed page too, rather than a search with nothing new.
 *
 * @param {string} html
 * @returns {{items: Object[], linkedPages: number[]}} schema.org listings, and the page numbers the
 *   pagination links to.
 */
export function parseSearchPage(html) {
  const $ = cheerio.load(html ?? '');
  let list = null;
  for (const node of $('script[type="application/ld+json"]').toArray()) {
    try {
      const data = JSON.parse($(node).text());
      const found = (data?.['@graph'] ?? [data]).find((entry) => entry?.['@type'] === 'ItemList');
      if (found != null) list = found;
    } catch {
      // Another block may still hold the list.
    }
  }
  if (list == null && $('.listing__container').length === 0) throw new Error(INVALID_PAGE);
  if (list != null && !Array.isArray(list.itemListElement)) throw new Error(INVALID_PAGE);
  const items = (list?.itemListElement ?? []).map((element) => element?.item).filter((item) => item != null);
  if (list != null && list.itemListElement.length > 0 && !items.some((item) => advertIdOf(item) != null)) {
    throw new Error(INVALID_PAGE);
  }
  const linkedPages = $('a[href]')
    .toArray()
    .map((node) => Number(/[?&]PageNumber=(\d+)(?:&|$)/.exec($(node).attr('href') ?? '')?.[1]))
    .filter(Number.isInteger);
  return { items, linkedPages };
}

/**
 * The advert's path on www.domiporta.pl, when its url is one.
 * @param {unknown} item
 * @returns {string|null}
 */
function advertPathOf(item) {
  try {
    const url = new URL(typeof item?.url === 'string' ? item.url : '');
    return url.protocol === 'https:' && DOMIPORTA_HOSTS.has(url.hostname) ? url.pathname : null;
  } catch {
    return null;
  }
}

/**
 * The advert's number. A development's flats are numbered apart from the adverts, so theirs is
 * kept apart as well.
 * @param {unknown} item
 * @returns {string|null}
 */
function advertIdOf(item) {
  const path = advertPathOf(item) ?? '';
  const advert = ADVERT_PATH.exec(path)?.[1];
  if (advert != null) return advert;
  const unit = UNIT_PATH.exec(path)?.[1];
  return unit != null ? `nowe/${unit}` : null;
}

/**
 * Fetch one result page of newest adverts, keeping the user's filters intact.
 *
 * The page is the URL's `PageNumber` (see `pageUrl`). On page 1, safe same-host redirects (such as
 * `/dom/sprzedam/krakow` -> `/dom/sprzedam/malopolskie/krakow`) are followed. The page just past
 * the last one redirects to the last page, so a later page that redirects reads as empty and ends
 * the walk; the pipeline never treats a result missing from one run as a removal.
 *
 * @param {string} url
 * @returns {Promise<Object[]>}
 */
async function getListings(url) {
  const searchUrl = new URL(url);
  if (
    searchUrl.protocol !== 'https:' ||
    !DOMIPORTA_HOSTS.has(searchUrl.hostname) ||
    searchUrl.port !== '' ||
    searchUrl.username !== '' ||
    searchUrl.password !== '' ||
    !SEARCH_PATH.test(searchUrl.pathname)
  ) {
    throw new Error(
      'Domiporta supports Polish real estate searches: /dom|mieszkanie|dzialka|pokoj|lokal/sprzedam|wynajme/...',
    );
  }
  // The bare domain only redirects to www.
  searchUrl.hostname = 'www.domiporta.pl';
  searchUrl.searchParams.set('SortingOrderDirection', NEWEST_FIRST);
  const page = Math.max(1, Math.trunc(Number(searchUrl.searchParams.get('PageNumber'))) || 1);
  searchUrl.searchParams.set('PageNumber', String(page));
  let response;
  if (page === 1) {
    ({ response } = await fetchDomiportaPage(searchUrl, {
      headers: REQUEST_HEADERS,
      signal: AbortSignal.timeout(30_000),
    }));
  } else {
    response = await fetch(searchUrl.toString(), {
      headers: REQUEST_HEADERS,
      signal: AbortSignal.timeout(30_000),
      redirect: 'manual',
    });
    if (response.status >= 300 && response.status < 400) return [];
  }
  if (!response.ok) throw new Error(`Domiporta search failed: ${response.status} ${response.statusText}`);
  const { items } = parseSearchPage(await response.text());
  const adverts = new Map();
  for (const item of items) {
    const id = advertIdOf(item);
    if (id != null && !adverts.has(id)) adverts.set(id, item);
  }
  // Listings default to PLN; an explicitly non-PLN advert is skipped rather than failing the run.
  return [...adverts.values()].filter((item) => {
    const currency = item.offers?.priceCurrency;
    return currency == null || currency === 'PLN';
  });
}

/** @param {unknown} value @returns {number|null} */
function numberOf(value) {
  const number =
    typeof value === 'string' && value.trim() !== ''
      ? Number(value.trim().replace(/\s+/g, '').replace(',', '.'))
      : value;
  return typeof number === 'number' && Number.isFinite(number) && number > 0 ? number : null;
}

/**
 * Text as a reader sees it: Domiporta leaves HTML entities (`&nbsp;`) in its descriptions.
 * @param {unknown} text
 * @returns {string|null}
 */
function plainText(text) {
  if (typeof text !== 'string') return null;
  const decoded = cheerio.load(`<p>${text}</p>`, null, false).text();
  return decoded.replace(/\s+/g, ' ').trim() || null;
}

/**
 * Clean a Polish street name for geocoding by removing a leading `ul.` prefix.
 * @param {string} value
 * @returns {string}
 */
function cleanStreet(value) {
  return value.trim().replace(/^ul\.\s+/i, '');
}

/**
 * The day the advert was posted. Domiporta gives a bare date, read as midnight in Poland.
 * @param {unknown} value
 * @returns {number|undefined}
 */
function postedAt(value) {
  const date = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  if (!date) return undefined;
  const [year, month, day] = date.slice(1).map(Number);
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return undefined;
  return wallClockInZone({ year, month, day }, 'Europe/Warsaw');
}

/**
 * Clean and deduplicate district segments that Domiporta appends after the city name, such as
 * `"Dębniki, Dębniki"` or `"Podgórze Duchackie Podgórze Duchackie"`.
 * @param {string} rawDistrict
 * @param {string} locality
 * @returns {string[]}
 */
function cleanDistrictParts(rawDistrict, locality) {
  const seen = new Set(locality ? [locality.toLowerCase()] : []);
  const result = [];
  for (const part of rawDistrict.split(',')) {
    const cleaned = part
      .trim()
      .replace(/^(.+?)\s+\1$/i, '$1')
      .trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
  }
  return result;
}

/**
 * Split Domiporta's name into the headline and the district parts it appends to it.
 *
 * Names read "Headline: Place: Street" ("Dom z ogrodem: Kraków Nowa Huta: ul. Stare Wiślisko"), or
 * "Headline: Place" for an advert without a street. The appended place often names a district that
 * the structured address leaves out, so it belongs in the address rather than in the title.
 *
 * @param {unknown} name
 * @param {string} street The structured street, or ''.
 * @param {string} locality The structured town, or ''.
 * @returns {{headline: string|null, districts: string[]}}
 */
function splitName(name, street, locality) {
  if (typeof name !== 'string') return { headline: null, districts: [] };
  const segments = name.split(': ').map((segment) => segment.trim());
  if (segments.length > 1 && street && segments.at(-1) === street) segments.pop();
  const place = segments.length > 1 && locality && segments.at(-1).startsWith(locality) ? segments.pop() : null;
  let districts = [];
  if (place != null) {
    const suffix = place.slice(locality.length).replace(/^[\s,]+/, '');
    districts = cleanDistrictParts(suffix, locality);
  }
  return { headline: segments.join(': ') || null, districts };
}

/**
 * Avoid bare generic titles like `"Dom na sprzedaż"` by qualifying them with the location.
 * @param {string|null} headline
 * @param {string} street
 * @param {string[]} districts
 * @param {string} locality
 * @returns {string|null}
 */
function formatTitle(headline, street, districts, locality) {
  if (!headline || !GENERIC_TITLE.test(headline)) return headline;
  const qualifier = [street || districts[0], locality].filter(Boolean);
  const unique = [...new Set(qualifier)];
  return unique.length > 0 ? `${headline}, ${unique.join(', ')}` : headline;
}

/**
 * Extract valid HTTPS image URLs from a schema.org `image` string or array.
 * @param {unknown} rawImage
 * @returns {Array<{url: string}>}
 */
function schemaImagesOf(rawImage) {
  const candidates = Array.isArray(rawImage) ? rawImage : typeof rawImage === 'string' ? [rawImage] : [];
  const seen = new Set();
  const images = [];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== 'https:') continue;
      const href = parsed.toString();
      if (seen.has(href)) continue;
      seen.add(href);
      images.push({ url: href });
    } catch {
      // ignore invalid URLs
    }
  }
  return images;
}

/**
 * @param {Object} raw A schema.org `RealEstateListing` from the search page.
 * @returns {ParsedListing}
 */
function normalize(raw) {
  const home = raw.offers?.itemOffered ?? raw.itemOffered;
  const addrObj = home?.address ?? raw.address;
  const text = (value) => (typeof value === 'string' ? value.trim() : '');
  const rawStreet = text(addrObj?.streetAddress);
  const street = cleanStreet(rawStreet);
  const locality = text(addrObj?.addressLocality);
  const region = text(addrObj?.addressRegion);
  const { headline, districts } = splitName(raw.name, rawStreet, locality);
  const parts = [street, ...districts, locality, region].filter(Boolean);
  const path = advertPathOf(raw);
  const images = schemaImagesOf(raw.image);
  const price = numberOf(raw.offers?.price);
  return {
    id: buildHash(advertIdOf(raw) ?? String(raw.url), price == null ? null : String(price)),
    title: formatTitle(headline, street, districts, locality),
    link: path != null && (ADVERT_PATH.test(path) || UNIT_PATH.test(path)) ? `${BASE_URL}${path.slice(1)}` : null,
    price,
    currency: 'PLN',
    size: numberOf(home?.floorSize?.value),
    rooms: numberOf(home?.numberOfRooms),
    address: parts.length ? [...new Set(parts)].join(', ') : null,
    description: plainText(raw.description),
    publishedAt: postedAt(raw.datePosted),
    image: images[0]?.url ?? null,
    images,
  };
}

/**
 * Read a numeric value after a Polish spec label in Domiporta's detail HTML.
 * @param {import('cheerio').CheerioAPI} $
 * @param {RegExp} labelPattern
 * @returns {number|null}
 */
function readHtmlSpecNumber($, labelPattern) {
  for (const el of $('dt, .features__item, .detale-parametry li, .summary__subtitle_2, li').toArray()) {
    const $el = $(el);
    const text = $el.text().replace(/\s+/g, ' ').trim();
    if (!text || text.length > 120 || !labelPattern.test(text)) continue;
    let valueText = text.replace(labelPattern, '').trim();
    if (!valueText && el.tagName?.toLowerCase() === 'dt') {
      valueText = $el.next('dd').text().replace(/\s+/g, ' ').trim();
    }
    const match = /(\d[\d\s]*(?:[.,]\d+)?)/.exec(valueText);
    if (match) {
      const parsed = numberOf(match[1]);
      if (parsed != null) return parsed;
    }
  }
  return null;
}

/**
 * Parse a Domiporta advert detail page into structured data, or null if archived/unreadable.
 * @param {string} html
 * @returns {{listing: Object|null, description: string|null, images: Array<{url: string}>, latitude?: number, longitude?: number, buildYear: number|null, rooms: number|null, charges?: number, chargesIncluded?: boolean}|null}
 */
export function parseDetailPage(html) {
  if (typeof html !== 'string' || !html || html.includes(ARCHIVED_NOTICE)) return null;
  const $ = cheerio.load(html);
  let listing = null;
  for (const node of $('script[type="application/ld+json"]').toArray()) {
    try {
      const data = JSON.parse($(node).text());
      const entries = Array.isArray(data?.['@graph']) ? data['@graph'] : [data];
      const found = entries.find((entry) => {
        const types = Array.isArray(entry?.['@type']) ? entry['@type'] : [entry?.['@type']];
        return types.includes('RealEstateListing');
      });
      if (found != null) {
        listing = found;
        break;
      }
    } catch {
      // ignore invalid JSON-LD blocks
    }
  }
  const panelText = $('.description__panel')
    .first()
    .text()
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const description = panelText || plainText(listing?.description);

  const seen = new Set();
  const images = [];
  const addImage = (url) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    images.push({ url });
  };
  for (const img of schemaImagesOf(listing?.image)) addImage(img.url);
  for (const match of html.matchAll(/https:\/\/galeria\.domiporta\.pl\/pictures\/big\/[^"'\s)<>]+/g)) {
    addImage(match[0]);
  }

  const geo = listing?.itemOffered?.geo ?? listing?.offers?.itemOffered?.geo;
  let lat = Number(geo?.latitude);
  let lng = Number(geo?.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    lat = Number(/latitude["']?\s*[:=]\s*["']?(-?\d+\.\d+)/i.exec(html)?.[1]);
    lng = Number(/longitude["']?\s*[:=]\s*["']?(-?\d+\.\d+)/i.exec(html)?.[1]);
  }
  const coords =
    Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0) ? { latitude: lat, longitude: lng } : {};

  const rawYear =
    numberOf(listing?.itemOffered?.yearBuilt) ??
    numberOf(listing?.offers?.itemOffered?.yearBuilt) ??
    readHtmlSpecNumber($, /^rok budowy\s*:?/i);
  const buildYear =
    rawYear != null && Math.trunc(rawYear) >= 1500 && Math.trunc(rawYear) <= 2100 ? Math.trunc(rawYear) : null;

  const rooms =
    numberOf(listing?.itemOffered?.numberOfRooms) ??
    numberOf(listing?.offers?.itemOffered?.numberOfRooms) ??
    readHtmlSpecNumber($, /^liczba pokoi\s*:?/i);

  const isRental = /wynajm|wynajem/i.test(`${listing?.url ?? ''} ${listing?.name ?? ''}`);
  const rawCharges = isRental ? readHtmlSpecNumber($, /^czynsz(?:\s+administracyjny)?\s*:?/i) : null;
  const chargesObj = rawCharges != null ? { chargesIncluded: false, charges: rawCharges } : {};

  if (!listing && !description && images.length === 0) return null;
  return { listing, description, images, ...coords, buildYear, rooms, ...chargesObj };
}

/**
 * Fetch and parse one Domiporta detail page.
 * @param {string} url
 * @returns {Promise<ReturnType<typeof parseDetailPage>>}
 */
async function loadDetailPage(url) {
  let target;
  try {
    target = new URL(url);
  } catch {
    return null;
  }
  if (
    target.protocol !== 'https:' ||
    !DOMIPORTA_HOSTS.has(target.hostname) ||
    target.port !== '' ||
    target.username !== '' ||
    target.password !== '' ||
    !(ADVERT_PATH.test(target.pathname) || UNIT_PATH.test(target.pathname))
  ) {
    return null;
  }
  target.hostname = 'www.domiporta.pl';
  const { response, url: finalUrl } = await fetchDomiportaPage(target, {
    headers: REQUEST_HEADERS,
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) return null;
  const finalPath = new URL(finalUrl).pathname;
  if (!(ADVERT_PATH.test(finalPath) || UNIT_PATH.test(finalPath))) return null;
  return parseDetailPage(await response.text());
}

/**
 * Enrich a Domiporta listing with its full description, photo gallery, coordinates, build year,
 * room count, and rental charges.
 * @param {ParsedListing} listing
 * @returns {Promise<ParsedListing>}
 */
async function fetchDetails(listing) {
  if (!listing?.link) return listing;
  try {
    const detail = await loadDetailPage(listing.link);
    if (!detail) return listing;
    return {
      ...listing,
      ...(detail.description ? { description: detail.description } : {}),
      ...(detail.images.length > 0 ? { image: listing.image ?? detail.images[0].url, images: detail.images } : {}),
      ...(detail.latitude != null ? { latitude: detail.latitude, longitude: detail.longitude } : {}),
      ...(detail.buildYear != null ? { buildYear: detail.buildYear } : {}),
      ...(listing.rooms == null && detail.rooms != null ? { rooms: detail.rooms } : {}),
      ...(listing.charges == null && detail.charges != null
        ? { charges: detail.charges, chargesIncluded: detail.chargesIncluded }
        : {}),
    };
  } catch (error) {
    logger.warn(`Domiporta detail fetch failed for ${listing.link}: ${error.message}`);
    return listing;
  }
}

/**
 * Read one complete listing off a Domiporta advert URL for manual import.
 * @param {string} url
 * @returns {Promise<ParsedListing|null>}
 */
async function fetchListingByUrl(url) {
  try {
    const detail = await loadDetailPage(url);
    if (!detail?.listing) return null;
    const currency = detail.listing.offers?.priceCurrency;
    if (currency != null && currency !== 'PLN') return null;
    const base = normalize({
      ...detail.listing,
      url: detail.listing.url ?? url,
    });
    if (!base.id || !base.link || !base.title) return null;
    return {
      ...base,
      ...(detail.description ? { description: detail.description } : {}),
      ...(detail.images.length > 0 ? { image: detail.images[0].url, images: detail.images } : {}),
      ...(detail.latitude != null ? { latitude: detail.latitude, longitude: detail.longitude } : {}),
      ...(detail.buildYear != null ? { buildYear: detail.buildYear } : {}),
      ...(base.rooms == null && detail.rooms != null ? { rooms: detail.rooms } : {}),
      ...(detail.charges != null ? { charges: detail.charges, chargesIncluded: detail.chargesIncluded } : {}),
    };
  } catch (error) {
    logger.warn(`Domiporta fetchListingByUrl failed for ${url}: ${error.message}`);
    return null;
  }
}

/**
 * Read the current asking price off a Domiporta advert page without a browser.
 * @param {{link: string}} listing
 * @returns {Promise<number|null>}
 */
async function priceProbe(listing) {
  if (!listing?.link) return null;
  try {
    const detail = await loadDetailPage(listing.link);
    if (!detail?.listing) return null;
    const currency = detail.listing.offers?.priceCurrency;
    if (currency != null && currency !== 'PLN') return null;
    return numberOf(detail.listing.offers?.price);
  } catch {
    return null;
  }
}

const readRedirect = readAdRedirect({
  adId: (url) => (ADVERT_PATH.exec(url.pathname) ?? UNIT_PATH.exec(url.pathname))?.[1],
  isGone: (url) => /^\/nieruchomosci\/?$/.test(url.pathname),
});

/**
 * Whether an advert is still online. An archived one keeps its page, with a notice on it; one the
 * portal no longer has redirects to the start of the search. One whose slug changed redirects to its
 * new address. Checked live on 2026-12-22.
 *
 * @param {string} link
 * @returns {Promise<number>} See {@link checkIfListingIsActive}.
 */
function activityProbe(link) {
  return checkIfListingIsActive(link, ARCHIVED_NOTICE, readRedirect);
}

/** @type {ProviderConfig} */
const config = {
  url: null,
  requiredFieldNames: ['id', 'title', 'link'],
  crawlContainer: null,
  crawlFields: {},
  sortByDateParam: `SortingOrderDirection=${NEWEST_FIRST}`,
  // `PageNumber=N`, set on page 1 too, as the search has always been requested.
  pageUrl: queryPageUrl('PageNumber', { onFirstPage: true }),
  priceRangeParams: { min: 'Price.From', max: 'Price.To' },
  needsBrowser: false,
  getListings,
  normalize,
  fetchDetails,
  fetchListingByUrl,
  activityProbe,
  priceTracking: { probe: priceProbe },
};

export const metaInformation = {
  id: 'domiporta',
  name: 'Domiporta',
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
