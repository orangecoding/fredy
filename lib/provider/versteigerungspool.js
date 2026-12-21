/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * Versteigerungspool (`versteigerungspool.de`) and its 14 German regional state portals
 * (`zvg-bw.de`, `zvbayern.de`, `zvbln.de`, `zvg-sh.de`, `zvhe.de`, `zvhh.de`, `zvmvp.de`,
 * `zvnds.de`, `zvnrw-info.de`, `zvrlp.de`, `zvsaar.de`, `zvsachsen.de`, `zv-sa.de`,
 * `zvthueringen.de`), publishing forced-sale auctions (Zwangsversteigerungen).
 *
 * All 15 hosts serve the same server-rendered Inertia.js application over plain HTTP, so no
 * browser is needed. The embedded `data-page` JSON carries two list shapes with identical cards:
 *
 * - Court pages (`/amtsgerichte/<slug>.<id>/zwangsversteigerungen`): `props.auctions.data`, sorted by
 *   `Termin` (auction date) rather than publication date, so `getListings` walks all pages of a court
 *   automatically (capped at `MAX_COURT_PAGES`).
 * - Search pages (`/suche/zwangsversteigerungen.0/<location>[/<type>]?price=...`): `props.res.data`,
 *   sorted newest first and paged via `?page=N`.
 *
 * A page past the end answers HTTP 200 with an empty `data` array.
 * The price is the court's Verkehrswert (appraised value), not an asking price; a 1 EUR
 * placeholder is ignored, and cancelled auctions (`cancelled: true`) are skipped.
 */

import * as cheerio from 'cheerio';
import { buildHash, isOneOf } from '../utils.js';
import { extractNumber } from '../utils/extract-number.js';
import { extractBuildingFacts, normalizeBuildYear, normalizeEnergyClass } from '../utils/buildingFacts.js';
import { toListingImages } from '../utils/listingImages.js';
import { publicationDate } from '../utils/publicationDate.js';
import { queryPageUrl } from '../utils/pageUrl.js';
import logger from '../services/logger.js';
/** @import { ParsedListing } from '../types/listing.js' */
/** @import { ProviderConfig } from '../types/providerConfig.js' */

const DEFAULT_ORIGIN = 'https://versteigerungspool.de';

const HOSTS = [
  'versteigerungspool.de',
  'zvg-bw.de',
  'zvbayern.de',
  'zvbln.de',
  'zvg-sh.de',
  'zvhe.de',
  'zvhh.de',
  'zvmvp.de',
  'zvnds.de',
  'zvnrw-info.de',
  'zvrlp.de',
  'zvsaar.de',
  'zvsachsen.de',
  'zv-sa.de',
  'zvthueringen.de',
];

const REQUEST_TIMEOUT_MS = 30_000;
/** Upper bound on pages fetched automatically for a single court listing page. */
const MAX_COURT_PAGES = 10;
/** Courts sometimes enter 1 EUR as a placeholder when no Verkehrswert has been set yet. */
const PLACEHOLDER_PRICE = 1;
const MAX_ROOMS = 50;

const REQUEST_HEADERS = {
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8',
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

const GERMAN_ROOM_WORDS = new Map([
  ['ein', 1],
  ['zwei', 2],
  ['drei', 3],
  ['vier', 4],
  ['fünf', 5],
  ['fuenf', 5],
  ['sechs', 6],
  ['sieben', 7],
  ['acht', 8],
  ['neun', 9],
  ['zehn', 10],
]);

/**
 * Parse the Inertia.js `data-page` JSON embedded in `<div id="app" data-page="...">`.
 *
 * @param {string|null|undefined} html
 * @returns {any|null}
 */
export function readInertiaPage(html) {
  if (typeof html !== 'string' || html.length === 0) return null;
  try {
    const raw = cheerio.load(html)('#app').attr('data-page');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed != null && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Extract a room count from German titles or descriptions, handling both numeric
 * ("4-Zimmerwohnung", "3,5-Zimmer-Wohnung", "2.5 Zi.") and word forms ("Sechs-Zimmer-Wohnung").
 *
 * @param {string|null|undefined} text
 * @returns {number|null}
 */
export function parseRoomsFromText(text) {
  if (typeof text !== 'string' || text.length === 0) return null;
  const numeric =
    /\b(\d+(?:[.,]\d+)?)\s*-?\s*(?:zimmer|zi\.?)\b/i.exec(text) ??
    /\b(\d+(?:[.,]\d+)?)\s*-?\s*zimmer(?:wohnung|haus|apartment|app\.?)/i.exec(text);
  if (numeric) {
    const value = Number(numeric[1].replace(',', '.'));
    if (Number.isFinite(value) && value > 0 && value <= MAX_ROOMS) return value;
  }
  const word = /\b(ein|zwei|drei|vier|f[üu]nf|sechs|sieben|acht|neun|zehn)\s*-?\s*zimmer/i.exec(text);
  if (word) {
    const value = GERMAN_ROOM_WORDS.get(word[1].toLowerCase());
    if (value != null) return value;
  }
  return null;
}

/**
 * Parse a German currency string such as `"780.000,00 €"`, ignoring the 1 EUR placeholder.
 *
 * @param {string|number|null|undefined} value
 * @returns {number|null}
 */
function parsePrice(value) {
  if (value == null) return null;
  const parsed = extractNumber(String(value).trim());
  return parsed != null && Number.isFinite(parsed) && parsed > PLACEHOLDER_PRICE ? parsed : null;
}

/**
 * Parse an area string such as `"130 m²"` or `"155,84 qm"`.
 *
 * @param {string|null|undefined} value
 * @returns {number|null}
 */
function parseArea(value) {
  if (typeof value !== 'string') return null;
  const match = /([\d.,]+)\s*(?:m²|m2|qm)(?![a-zA-Z0-9])/i.exec(value);
  if (!match) return null;
  const parsed = extractNumber(match[1]);
  return parsed != null && Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Convert an HTML snippet or plain string to clean single-spaced text.
 *
 * @param {string|null|undefined} value
 * @returns {string}
 */
function toPlainText(value) {
  if (typeof value !== 'string') return '';
  const text = /<[a-z][\s\S]*>/i.test(value) ? cheerio.load(value).root().text() : value;
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * The active auctions listed on a court page or search page.
 *
 * @param {string|null|undefined} html
 * @returns {Object[]|null} Null when the page carries no Inertia auction list.
 */
export function parseSearchPage(html) {
  const page = readInertiaPage(html);
  const items = page?.props?.auctions?.data ?? page?.props?.res?.data;
  if (!Array.isArray(items)) return null;
  return items.filter((item) => item != null && item.id != null && item.cancelled !== true);
}

/**
 * The auction object on a detail page.
 *
 * @param {string|null|undefined} html
 * @returns {Object|null}
 */
export function parseDetailPage(html) {
  const auction = readInertiaPage(html)?.props?.auction;
  return auction != null && typeof auction === 'object' ? auction : null;
}

/**
 * Request a page over plain HTTP. Shared with the fixture recorder.
 *
 * @param {string} url
 * @returns {Promise<{ok: boolean, status: number, statusText: string, html: string}>}
 */
export async function fetchPage(url) {
  const response = await fetch(url, {
    headers: REQUEST_HEADERS,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  return {
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    html: await response.text(),
  };
}

/**
 * @param {string} url
 * @returns {number}
 */
function requestedPage(url) {
  return Math.max(1, Math.trunc(Number(new URL(url).searchParams.get('page'))) || 1);
}

/**
 * @param {string|null|undefined} sourceUrl
 * @returns {string}
 */
function originOf(sourceUrl) {
  if (typeof sourceUrl === 'string' && sourceUrl.length > 0) {
    try {
      return new URL(sourceUrl).origin;
    } catch {
      return DEFAULT_ORIGIN;
    }
  }
  return DEFAULT_ORIGIN;
}

/**
 * @param {any} o
 * @returns {string|null}
 */
function formatAddress(o) {
  const rawAddress = typeof o.address === 'string' ? o.address.trim() : '';
  const rawCity = typeof o.city === 'string' ? o.city.trim() : '';
  let combined = rawAddress;
  if (rawCity && (!combined || !combined.toLowerCase().includes(rawCity.toLowerCase()))) {
    combined = [combined, rawCity].filter(Boolean).join(', ');
  }
  const cleaned = combined.replace(/(?:,\s*)+,/g, ',').trim();
  return cleaned || null;
}

/**
 * @param {any} o
 * @param {number|null} price
 * @returns {string|undefined}
 */
function buildCardDescription(o, price) {
  const parts = [];
  if (Array.isArray(o.facts)) {
    for (const fact of o.facts) {
      const key = typeof fact?.key === 'string' ? fact.key.replace(/:\s*$/, '').trim() : '';
      const value = typeof fact?.value === 'string' ? fact.value.trim() : '';
      if (key && value) parts.push(`${key}: ${value}`);
    }
  } else {
    const courtTitle = typeof o.court === 'string' ? o.court.trim() : (o.court?.title?.trim?.() ?? '');
    const fileNumber = typeof o.fileNumber === 'string' ? o.fileNumber.trim() : '';
    if (courtTitle && fileNumber) parts.push(`${courtTitle}: ${fileNumber}`);
    else if (fileNumber) parts.push(`Aktenzeichen ${fileNumber}`);
    else if (courtTitle) parts.push(courtTitle);
  }

  const headerDate = Array.isArray(o.header?.facts)
    ? o.header.facts.find((fact) => /versteigerungstermin/i.test(fact?.key ?? ''))?.value
    : null;
  const auctionDate =
    typeof headerDate === 'string' && headerDate.trim()
      ? headerDate.trim()
      : typeof o.auctionDate === 'string' && !/^\d{4}-\d{2}-\d{2}T/.test(o.auctionDate)
        ? o.auctionDate.trim()
        : '';
  if (auctionDate) parts.push(`Termin ${auctionDate}`);
  if (price != null) parts.push('Preis ist der Verkehrswert');

  return parts.length > 0 ? parts.join(' · ') : undefined;
}

/**
 * @param {string} url
 * @returns {boolean}
 */
function isCourtPageUrl(url) {
  return new URL(url).pathname.startsWith('/amtsgerichte/');
}

/**
 * Read `meta.last_page` from a court listing page, clamped to `1..MAX_COURT_PAGES`.
 *
 * @param {string} html
 * @returns {number}
 */
function readLastPage(html) {
  const lastPage = Number(readInertiaPage(html)?.props?.auctions?.meta?.last_page);
  if (!Number.isFinite(lastPage) || lastPage < 1) return 1;
  return Math.min(Math.trunc(lastPage), MAX_COURT_PAGES);
}

/**
 * Read one search page, or all pages of a court page (since court pages sort by `Termin`, not
 * publication date, so newly published auctions can land on later pages).
 *
 * @param {string} url
 * @returns {Promise<Object[]>}
 * @throws {Error} When the first page cannot be fetched or parsed.
 */
async function getListings(url) {
  const page = requestedPage(url);
  const courtPage = isCourtPageUrl(url);
  if (courtPage && page > 1) return [];

  const response = await fetchPage(url);
  if (!response.ok) {
    if (page > 1) return [];
    throw new Error(`Versteigerungspool answered ${url} with ${response.status} ${response.statusText}.`);
  }
  const listings = parseSearchPage(response.html);
  if (listings == null) {
    if (page > 1) return [];
    logger.error(`Versteigerungspool's result page ${url} carried no auction list.`);
    throw new Error(`Versteigerungspool did not answer ${url} with a result page.`);
  }
  if (!courtPage) return listings;

  const lastPage = readLastPage(response.html);
  if (lastPage <= 1) return listings;

  const seen = new Set(listings.map((item) => item.id));
  const all = [...listings];
  for (let next = 2; next <= lastPage; next++) {
    const nextUrl = config.pageUrl(url, next);
    let nextResponse;
    try {
      nextResponse = await fetchPage(nextUrl);
    } catch (error) {
      logger.warn(`versteigerungspool: court page ${next} failed for ${url}: ${error.message}`);
      break;
    }
    if (!nextResponse.ok) {
      logger.warn(`versteigerungspool: court page ${next} answered ${nextResponse.status} for ${url}`);
      break;
    }
    const nextListings = parseSearchPage(nextResponse.html);
    if (!nextListings?.length) break;
    for (const item of nextListings) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      all.push(item);
    }
  }
  return all;
}

/**
 * Normalize one card (or detail auction) into a Fredy listing while preserving the source host.
 *
 * @param {any} o
 * @param {string} [sourceUrl]
 * @returns {ParsedListing}
 */
export function normalize(o, sourceUrl) {
  const origin = originOf(sourceUrl);
  const link = o.link
    ? new URL(o.link, origin).href
    : o.slug && o.id != null
      ? `${origin}/zwangsversteigerungen/${o.slug}.${o.id}`
      : null;
  const price = parsePrice(o.price);
  const publishedAt = publicationDate(o.timestamp);
  const description = buildCardDescription(o, price);
  const image = o.firstImage?.url ?? o.firstImage?.thumbnail ?? null;

  return {
    // The auction id is shared across all 15 state portals and stays stable across price or date updates.
    id: buildHash(String(o.id)),
    link,
    title: typeof o.title === 'string' && o.title.trim() ? o.title.trim() : null,
    price,
    size: null,
    rooms: parseRoomsFromText(o.title),
    address: formatAddress(o),
    ...(description !== undefined ? { description } : {}),
    image,
    ...(publishedAt != null ? { publishedAt } : {}),
  };
}

/**
 * Enrich a listing with facts, coordinates, gallery images and text from its detail auction object.
 * Idempotent when run again on an already-enriched listing.
 *
 * @param {ParsedListing} listing
 * @param {any} auction
 * @returns {ParsedListing}
 */
export function withAuctionDetails(listing, auction) {
  if (auction == null || typeof auction !== 'object') return listing;

  const facts = Array.isArray(auction.features?.facts) ? auction.features.facts : [];
  const findFact = (pattern) => {
    const match = facts.find((fact) => pattern.test(fact?.key ?? ''));
    return typeof match?.value === 'string' ? match.value.trim() : '';
  };

  const livingArea = parseArea(findFact(/wohnfl[äa]che/i));
  const plotArea = parseArea(findFact(/grundst[üu]cksfl[äa]che/i));

  const textParts = [auction.summary, auction.teaser, auction.description, auction.location?.content]
    .map(toPlainText)
    .filter(Boolean);
  const fullText = textParts.join(' ');
  const textFacts = extractBuildingFacts(fullText);

  const buildYear = listing.buildYear ?? normalizeBuildYear(findFact(/baujahr/i)) ?? textFacts.buildYear;
  const energyClass =
    listing.energyClass ?? normalizeEnergyClass(findFact(/energie(?:effizienz)?klasse/i)) ?? textFacts.energyClass;
  const rooms =
    listing.rooms ??
    parseRoomsFromText(auction.title) ??
    parseRoomsFromText(toPlainText(auction.summary)) ??
    parseRoomsFromText(findFact(/objekttyp/i));

  const hasCoords =
    Array.isArray(auction.latlng) &&
    auction.latlng.length === 2 &&
    Number.isFinite(Number(auction.latlng[0])) &&
    Number.isFinite(Number(auction.latlng[1]));

  const gallery = toListingImages([
    ...(auction.firstImage ? [auction.firstImage] : []),
    ...(Array.isArray(auction.images) ? auction.images : []),
  ]);

  const description = textParts.reduce(
    (all, part) => (!part || all.includes(part) ? all : all ? `${all} · ${part}` : part),
    listing.description ?? '',
  );

  return {
    ...listing,
    size: listing.size ?? livingArea ?? plotArea ?? null,
    rooms: rooms ?? null,
    ...(buildYear != null ? { buildYear } : {}),
    ...(energyClass != null ? { energyClass } : {}),
    ...(hasCoords
      ? {
          latitude: listing.latitude ?? Number(auction.latlng[0]),
          longitude: listing.longitude ?? Number(auction.latlng[1]),
        }
      : {}),
    image: listing.image ?? gallery[0]?.url ?? null,
    ...(gallery.length > 0 ? { images: gallery } : {}),
    ...(description ? { description } : {}),
  };
}

/**
 * Enrich a stored listing from its detail page.
 *
 * @param {ParsedListing} listing
 * @returns {Promise<ParsedListing>}
 */
async function fetchDetails(listing) {
  if (!listing?.link) return listing;
  try {
    const response = await fetchPage(listing.link);
    if (!response.ok) return listing;
    const auction = parseDetailPage(response.html);
    if (!auction) return listing;
    return withAuctionDetails(listing, auction);
  } catch (error) {
    logger.warn(`versteigerungspool: detail page failed: ${error.message}`);
    return listing;
  }
}

/**
 * Fetch and parse a single auction directly by its URL.
 *
 * @param {string} url
 * @returns {Promise<ParsedListing|null>}
 */
async function fetchListingByUrl(url) {
  try {
    const response = await fetchPage(url);
    if (!response.ok) return null;
    const auction = parseDetailPage(response.html);
    if (!auction || auction.cancelled === true || auction.id == null) return null;
    const base = normalize(auction, url);
    return withAuctionDetails({ ...base, link: base.link ?? url }, auction);
  } catch (error) {
    logger.warn(`versteigerungspool: fetchListingByUrl failed: ${error.message}`);
    return null;
  }
}

/**
 * Check whether an auction is still active on the portal.
 *
 * @param {string} link
 * @returns {Promise<number>} 1 active, 0 gone or cancelled, -1 unknown.
 */
async function activityProbe(link) {
  try {
    const response = await fetchPage(link);
    if (response.status === 404 || response.status === 410) return 0;
    if (!response.ok) return -1;
    const auction = parseDetailPage(response.html);
    if (!auction) return -1;
    if (auction.cancelled === true) return 0;
    return 1;
  } catch {
    return -1;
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

/** @type {ProviderConfig} */
export const config = {
  url: null,
  requiredFieldNames: ['id', 'title', 'link', 'price', 'address'],
  crawlContainer: null,
  crawlFields: {},
  sortByDateParam: null,
  pageUrl: queryPageUrl('page'),
  priceRangeParams: { max: 'price' },
  getListings,
  normalize,
  fetchDetails,
  fetchListingByUrl,
  activityProbe,
  needsBrowser: false,
};

export const metaInformation = {
  countries: ['de'],
  hosts: HOSTS,
  name: 'Versteigerungspool (Zwangsversteigerungen)',
  baseUrl: `${DEFAULT_ORIGIN}/`,
  id: 'versteigerungspool',
};

/**
 * Build a run-scoped provider configuration.
 *
 * @param {{url: string, enabled?: boolean}} sourceConfig
 * @param {string[]} [blacklist]
 * @returns {ProviderConfig}
 */
export const createConfig = (sourceConfig, blacklist = []) => ({
  ...config,
  enabled: sourceConfig.enabled,
  url: sourceConfig.url,
  normalize: (o) => normalize(o, sourceConfig.url),
  filter: (o) => applyBlacklist(o, blacklist),
});
