/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import * as cheerio from 'cheerio';
import { buildHash, isOneOf } from '../utils.js';
import checkIfListingIsActive, { readAdRedirect } from '../services/listings/listingActiveTester.js';
import { readNextData } from '../utils/priceExtractors.js';
import { publicationDate } from '../utils/publicationDate.js';
import { queryPageUrl } from '../utils/pageUrl.js';
import logger from '../services/logger.js';
/** @import { ListingImage, ParsedListing } from '../types/listing.js' */
/** @import { ProviderConfig } from '../types/providerConfig.js' */

const BASE_URL = 'https://www.otodom.pl/';
const OTODOM_HOSTS = new Set(['otodom.pl', 'www.otodom.pl']);
const MAX_REDIRECTS = 10;
const REQUEST_HEADERS = { 'User-Agent': 'Mozilla/5.0', 'Accept-Language': 'pl-PL,pl;q=0.9' };
const SEARCH_PATH =
  /^\/pl\/wyniki\/(?:sprzedaz|wynajem)\/(?:mieszkanie|dom|kawalerka|pokoj|dzialka|lokal|garaz|haleimagazyny|inwestycja)(?:,[\w-]+)*(?:\/|$)/;
const ADVERT_PATH = /^\/pl\/oferta\/([\w-]+)\/?$/;
const PROJECT_PATH = /^\/pl\/inwestycja\/[\w-]+(?:\/|$)/;
// MORE means "more than ten".
const ROOMS = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5, SIX: 6, SEVEN: 7, EIGHT: 8, NINE: 9, TEN: 10, MORE: 11 };

/**
 * Fetch an Otodom page while following only HTTPS redirects to Otodom's own hosts.
 * @param {string|URL} url
 * @param {RequestInit} [init]
 * @returns {Promise<{response: Response, url: string}>}
 */
export async function fetchOtodomPage(url, init = {}) {
  let target = new URL(url);
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    if (
      target.protocol !== 'https:' ||
      !OTODOM_HOSTS.has(target.hostname) ||
      target.port !== '' ||
      target.username !== '' ||
      target.password !== ''
    ) {
      throw new Error(`Otodom redirected the search to an unsupported URL: ${target}.`);
    }
    const response = await fetch(target.toString(), { ...init, redirect: 'manual' });
    if (!(response.status >= 300 && response.status < 400)) return { response, url: target.toString() };
    const location = response.headers.get('location');
    if (location == null) throw new Error('Otodom redirected the search without a Location header.');
    if (redirects === MAX_REDIRECTS) throw new Error('Otodom exceeded the redirect limit.');
    target = new URL(location, target);
  }
  throw new Error('Otodom exceeded the redirect limit.');
}

/**
 * Read the server-rendered search, distinguishing an empty search from a changed schema.
 * @param {string} html
 * @returns {{items: Object[], pagination: Object}}
 */
export function parseSearchPage(html) {
  const search = readNextData(html)?.props?.pageProps?.data?.searchAds;
  const page = search?.pagination;
  if (
    !Array.isArray(search?.items) ||
    !Number.isInteger(page?.currentPage) ||
    page.currentPage < 1 ||
    !Number.isInteger(page.totalPages) ||
    page.totalPages < 0
  ) {
    throw new Error('Otodom returned no valid search payload. The page may be blocked or its format changed.');
  }
  return { items: search.items, pagination: page };
}

/**
 * Read the server-rendered advert from a detail page's `__NEXT_DATA__`, or null when absent.
 * @param {string} html
 * @returns {Object|null}
 */
export function parseDetailPage(html) {
  const ad = readNextData(html)?.props?.pageProps?.ad;
  return ad != null && typeof ad === 'object' && ad.id != null ? ad : null;
}

/**
 * Fetch one result page of newest adverts, keeping the user's filters intact.
 *
 * The page is the URL's `page` (see `pageUrl`); the pipeline asks for further pages when the job
 * wants them. A later page answered with a `currentPage` other than the one asked for is a page the
 * search does not have, so it reads as empty and ends the walk rather than failing the run.
 *
 * @param {string} url
 * @returns {Promise<Object[]>}
 */
async function getListings(url) {
  const searchUrl = new URL(url);
  if (
    searchUrl.protocol !== 'https:' ||
    !OTODOM_HOSTS.has(searchUrl.hostname) ||
    searchUrl.port !== '' ||
    searchUrl.username !== '' ||
    searchUrl.password !== '' ||
    !SEARCH_PATH.test(searchUrl.pathname)
  ) {
    throw new Error(
      'Otodom supports Polish buy and rent searches: https://www.otodom.pl/pl/wyniki/sprzedaz|wynajem/...',
    );
  }
  // Otodom canonicalises otodom.pl and trailing slashes via redirect; normalize up front to avoid extra hops.
  searchUrl.hostname = 'www.otodom.pl';
  searchUrl.pathname = searchUrl.pathname.replace(/\/+$/, '');
  searchUrl.searchParams.set('by', 'LATEST');
  searchUrl.searchParams.set('direction', 'DESC');
  const page = Math.max(1, Math.trunc(Number(searchUrl.searchParams.get('page'))) || 1);
  searchUrl.searchParams.set('page', String(page));
  const { response } = await fetchOtodomPage(searchUrl, {
    headers: REQUEST_HEADERS,
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Otodom search failed: ${response.status} ${response.statusText}`);
  const { items, pagination } = parseSearchPage(await response.text());
  if (pagination.currentPage !== page) {
    if (page > 1) return [];
    throw new Error(`Otodom returned page ${pagination.currentPage} instead of ${page}.`);
  }
  const adverts = new Map();
  const slugs = new Set();
  for (const item of items) {
    if (item?.id != null && !adverts.has(item.id) && !slugs.has(item.slug)) {
      adverts.set(item.id, item);
      if (item.slug != null) slugs.add(item.slug);
    }
  }
  return [...adverts.values()].filter((item) => {
    // Development cards group several units and may have no single price.
    const isDevelopment = item.investmentUnitsNumber > 0 || item.investmentUnitsAreaInSquareMeters != null;
    if (isDevelopment && item.totalPrice == null) return false;
    // Listings are stored as PLN.
    return item.totalPrice?.currency == null || item.totalPrice.currency === 'PLN';
  });
}

/** @param {unknown} value @returns {number|null} */
function numberOf(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim().replace(',', '.');
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

/**
 * Format an Otodom street for geocoding and display.
 *
 * OpenStreetMap in Poland names streets without the `ul.` (ulica) prefix, so Nominatim rejects
 * free-text Polish addresses starting with `ul.` while resolving the bare street name reliably.
 * Prefixes that are part of OSM names (`al.`, `os.`, `pl.`) are kept intact.
 *
 * @param {{name?: string|null, number?: string|null}|null|undefined} street
 * @returns {string}
 */
function streetOf(street) {
  const name = typeof street?.name === 'string' ? street.name.trim().replace(/^ul\.\s+/i, '') : '';
  const number = typeof street?.number === 'string' ? street.number.trim() : '';
  return [name, number].filter(Boolean).join(' ');
}

/**
 * Format an Otodom location object into an address string for geocoding and display.
 * @param {Object|null|undefined} location
 * @returns {string|null}
 */
function addressOf(location) {
  const address = location?.address;
  const hierarchy = location?.reverseGeocoding?.locations ?? [];
  const town = hierarchy.find((part) => ['city', 'city_or_village'].includes(part.locationLevel));
  const district = hierarchy.find((part) => part.locationLevel === 'district');
  const residential = hierarchy.find((part) => part.locationLevel === 'residential');
  const province = hierarchy.find((part) => part.locationLevel === 'voivodeship');
  const street = streetOf(address?.street);
  const parts = [
    street || district?.name || residential?.name,
    address?.city?.name ?? town?.name,
    address?.province?.name ?? province?.name,
  ].filter(Boolean);
  return parts.length ? [...new Set(parts)].join(', ') : null;
}

/**
 * Monthly administrative charges (`czynsz`) on a rental card.
 *
 * Otodom quotes `totalPrice` as the base rent and `rentPrice` as the separate monthly charges.
 * Sales can also carry a `rentPrice` (HOA/maintenance fee), which Fredy intentionally leaves off
 * `charges`/`chargesIncluded`.
 *
 * @param {Object} raw An Otodom search card.
 * @returns {{chargesIncluded?: boolean, charges?: number}}
 */
function rentalCharges(raw) {
  if (raw.transaction !== 'RENT') return {};
  if (raw.rentPrice?.currency != null && raw.rentPrice.currency !== 'PLN') return {};
  const charges = numberOf(raw.rentPrice?.value);
  return charges != null ? { chargesIncluded: false, charges } : {};
}

/**
 * Extract an image URL from an Otodom image object.
 * @param {Object|null|undefined} image
 * @returns {string|null}
 */
function imageUrlOf(image) {
  const url = image?.url ?? image?.large ?? image?.medium ?? image?.small;
  return typeof url === 'string' && url.length > 0 ? url : null;
}

/**
 * Parse a room count from either a search card enum (`FOUR`) or a detail value (`"4"` / `4`).
 * @param {unknown} value
 * @returns {number|null}
 */
function roomsOf(value) {
  if (typeof value === 'string' && value in ROOMS) return ROOMS[value];
  const parsed = numberOf(value);
  return parsed != null ? Math.trunc(parsed) : null;
}

/**
 * @param {Object} raw An Otodom search card.
 * @returns {ParsedListing}
 */
function normalize(raw) {
  const price = raw.hidePrice ? null : numberOf(raw.totalPrice?.value);
  const images = (raw.images ?? [])
    .map((image) => {
      const url = imageUrlOf(image);
      if (!url) return null;
      return image?.isFloorPlan ? { url, floorPlan: /** @type {const} */ (true) } : { url };
    })
    .filter(Boolean);
  return {
    id: buildHash(String(raw.id), price == null ? null : String(price)),
    title: raw.title,
    link: typeof raw.slug === 'string' && /^[\w-]+$/.test(raw.slug) ? `${BASE_URL}pl/oferta/${raw.slug}` : null,
    price,
    currency: 'PLN',
    ...rentalCharges(raw),
    size: numberOf(raw.areaInSquareMeters),
    rooms: roomsOf(raw.roomsNumber),
    address: addressOf(raw.location),
    description: raw.shortDescription ?? null,
    publishedAt: publicationDate(raw.dateCreated),
    image: images[0]?.url ?? null,
    images,
  };
}

/**
 * Convert an Otodom HTML or plain-text description into readable plain text.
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
 * Find one entry in an Otodom detail's `characteristics` list.
 * @param {Object} ad
 * @param {string} key
 * @returns {Object|undefined}
 */
function characteristicOf(ad, key) {
  return Array.isArray(ad?.characteristics) ? ad.characteristics.find((entry) => entry?.key === key) : undefined;
}

/**
 * Read the asking price and currency from a detail advert, matching `normalize()`.
 * @param {Object} ad
 * @returns {{price: number|null, currency: string|null, hidden: boolean}}
 */
function detailPrice(ad) {
  const hidden =
    ad?.target?.hidePrice === '1' ||
    ad?.target?.hidePrice === 1 ||
    ad?.target?.hidePrice === true ||
    ad?.price?.type === 'HIDDEN' ||
    ad?.price?.type === 'ASK_FOR_PRICE';
  const char = characteristicOf(ad, 'price');
  const currency = typeof char?.currency === 'string' && char.currency ? char.currency : null;
  if (hidden) return { price: null, currency, hidden: true };
  if (currency != null && currency !== 'PLN') return { price: null, currency, hidden: false };
  const value = numberOf(char?.value) ?? numberOf(ad?.target?.Price);
  return { price: value, currency: currency ?? 'PLN', hidden: false };
}

/**
 * Whether a detail advert is a rental.
 * @param {Object} ad
 * @returns {boolean}
 */
function isDetailRental(ad) {
  return ad?.adCategory?.type === 'RENT' || ad?.target?.OfferType === 'wynajem';
}

/**
 * Read monthly rental charges (`czynsz`) from a detail advert.
 * @param {Object} ad
 * @returns {{chargesIncluded?: boolean, charges?: number}}
 */
function detailRentalCharges(ad) {
  if (!isDetailRental(ad)) return {};
  const char = characteristicOf(ad, 'rent');
  if (char?.currency != null && char.currency !== '' && char.currency !== 'PLN') return {};
  const charges = numberOf(char?.value) ?? numberOf(ad?.target?.Rent);
  return charges != null ? { chargesIncluded: false, charges } : {};
}

/**
 * Read the full gallery from a detail advert, floor plans first.
 * @param {Object} ad
 * @returns {ListingImage[]}
 */
function detailImages(ad) {
  const seen = new Set();
  const plans = [];
  const photos = [];
  const add = (url, floorPlan) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    if (floorPlan) plans.push({ url, floorPlan: /** @type {const} */ (true) });
    else photos.push({ url });
  };
  for (const plan of ad?.floorPlans ?? []) add(imageUrlOf(plan), true);
  for (const image of ad?.images ?? []) add(imageUrlOf(image), Boolean(image?.isFloorPlan));
  return [...plans, ...photos];
}

/**
 * Extract coordinates from a detail advert when valid.
 * @param {Object} ad
 * @returns {{latitude?: number, longitude?: number}}
 */
function detailCoordinates(ad) {
  const lat = Number(ad?.location?.coordinates?.latitude);
  const lng = Number(ad?.location?.coordinates?.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return {};
  return { latitude: lat, longitude: lng };
}

/**
 * Extract the building construction year from a detail advert.
 * @param {Object} ad
 * @returns {number|null}
 */
function detailBuildYear(ad) {
  const raw = characteristicOf(ad, 'build_year')?.value ?? ad?.target?.Build_year;
  const year = numberOf(raw);
  if (year == null) return null;
  const int = Math.trunc(year);
  return int >= 1500 && int <= 2100 ? int : null;
}

/**
 * Whether a detail advert is still active (not explicitly archived/expired).
 * @param {Object} ad
 * @returns {boolean}
 */
function isAdActive(ad) {
  if (ad?.shouldShowExpiredAdPage === true) return false;
  if (typeof ad?.status === 'string' && ad.status.toLowerCase() !== 'active') return false;
  return true;
}

/**
 * Fetch and parse one Otodom advert detail page.
 * @param {string} url
 * @returns {Promise<Object|null>}
 */
async function loadDetailAd(url) {
  let target;
  try {
    target = new URL(url);
  } catch {
    return null;
  }
  if (
    target.protocol !== 'https:' ||
    !OTODOM_HOSTS.has(target.hostname) ||
    target.port !== '' ||
    target.username !== '' ||
    target.password !== '' ||
    !ADVERT_PATH.test(target.pathname)
  ) {
    return null;
  }
  target.hostname = 'www.otodom.pl';
  const { response } = await fetchOtodomPage(target, {
    headers: REQUEST_HEADERS,
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) return null;
  return parseDetailPage(await response.text());
}

/**
 * Enrich a listing with its full description, photo gallery, coordinates, build year and charges.
 * @param {ParsedListing} listing
 * @returns {Promise<ParsedListing>}
 */
async function fetchDetails(listing) {
  if (!listing?.link) return listing;
  try {
    const ad = await loadDetailAd(listing.link);
    if (!ad || !isAdActive(ad)) return listing;
    const description = plainText(ad.description);
    const images = detailImages(ad);
    const coords = detailCoordinates(ad);
    const buildYear = detailBuildYear(ad);
    const charges = listing.charges == null ? detailRentalCharges(ad) : {};
    const address = listing.address ?? addressOf(ad.location);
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
    logger.warn(`Otodom detail fetch failed for ${listing.link}: ${error.message}`);
    return listing;
  }
}

/**
 * Whether a URL points to a multi-unit new-build development page rather than a single advert.
 * @param {string} url
 * @returns {boolean}
 */
function isProjectUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && OTODOM_HOSTS.has(parsed.hostname) && PROJECT_PATH.test(parsed.pathname);
  } catch {
    return false;
  }
}

/**
 * Read one complete listing off an Otodom advert URL for manual import.
 * @param {string} url
 * @returns {Promise<ParsedListing|null>}
 */
async function fetchListingByUrl(url) {
  if (isProjectUrl(url)) return null;
  try {
    const ad = await loadDetailAd(url);
    if (!ad || !isAdActive(ad)) return null;
    const { price, currency, hidden } = detailPrice(ad);
    if (currency != null && currency !== 'PLN') return null;
    const areaChar = characteristicOf(ad, 'm');
    const roomsChar = characteristicOf(ad, 'rooms_num');
    const roomsRaw =
      roomsChar?.value ?? (Array.isArray(ad.target?.Rooms_num) ? ad.target.Rooms_num[0] : ad.target?.Rooms_num);
    const rentChar = characteristicOf(ad, 'rent');
    const slug = typeof ad.slug === 'string' ? ad.slug : ADVERT_PATH.exec(new URL(url).pathname)?.[1];
    const base = normalize({
      id: ad.id,
      title: ad.title,
      slug,
      transaction: isDetailRental(ad) ? 'RENT' : 'SELL',
      hidePrice: hidden,
      totalPrice: price != null ? { value: price, currency: 'PLN' } : null,
      rentPrice:
        rentChar != null
          ? { value: numberOf(rentChar.value), currency: rentChar.currency || 'PLN' }
          : ad.target?.Rent != null
            ? { value: numberOf(ad.target.Rent), currency: 'PLN' }
            : null,
      areaInSquareMeters: numberOf(areaChar?.value) ?? numberOf(ad.target?.Area),
      roomsNumber: roomsRaw,
      location: ad.location,
      dateCreated: ad.createdAt,
      images: ad.images,
    });
    if (!base.id || !base.link || !base.title) return null;
    const description = plainText(ad.description);
    const images = detailImages(ad);
    const coords = detailCoordinates(ad);
    const buildYear = detailBuildYear(ad);
    return {
      ...base,
      ...(description ? { description } : {}),
      ...(images.length > 0 ? { image: images[0].url, images } : {}),
      ...coords,
      ...(buildYear != null ? { buildYear } : {}),
    };
  } catch (error) {
    logger.warn(`Otodom fetchListingByUrl failed for ${url}: ${error.message}`);
    return null;
  }
}

/**
 * Read the current asking price off an Otodom advert page without a browser.
 * @param {{link: string}} listing
 * @returns {Promise<number|null>}
 */
async function priceProbe(listing) {
  if (!listing?.link) return null;
  try {
    const ad = await loadDetailAd(listing.link);
    if (!ad || !isAdActive(ad)) return null;
    return detailPrice(ad).price;
  } catch {
    return null;
  }
}

const readRedirect = readAdRedirect({ adId: (url) => /-ID(\w+)\/?$/.exec(url.pathname)?.[1] });

/**
 * Whether an advert is still online. An archived one answers 410, but one that was renamed since it was
 * stored redirects to its new address first. Checked live on 2026-12-22.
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
  sortByDateParam: 'by=LATEST&direction=DESC',
  // `page=N`, set on page 1 too, as the search has always been requested.
  pageUrl: queryPageUrl('page', { onFirstPage: true }),
  priceRangeParams: { min: 'priceMin', max: 'priceMax' },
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
  id: 'otodom',
  name: 'Otodom',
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
