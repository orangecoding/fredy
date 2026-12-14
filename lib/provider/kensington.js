/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import * as cheerio from 'cheerio';
import { buildHash, isOneOf } from '../utils.js';
import { extractNumber } from '../utils/extract-number.js';
import { readJsonLdPrice } from '../utils/priceExtractors.js';
import { extractBuildingFacts } from '../utils/buildingFacts.js';
import puppeteerExtractor from '../services/extractor/puppeteerExtractor.js';
import { probePageInBrowser } from '../services/extractor/browserPageProbe.js';
import logger from '../services/logger.js';
import { toListingImages } from '../utils/listingImages.js';
import { queryPageUrl } from '../utils/pageUrl.js';
/** @import { ParsedListing } from '../types/listing.js' */
/** @import { ProviderConfig } from '../types/providerConfig.js' */

const BASE_URL = 'https://kensington-international.com';

/** Where the card's pictures live when a card does not name its own image host. */
const IMAGE_BASE_URL = 'https://images.kensington-international.com/object-images/';

/**
 * The rendition of a gallery picture. The exposé's own JSON-LD links its pictures in this width, the
 * search card in `.w425.webp`, which is too small for a notification.
 */
const IMAGE_RENDITION = '.w1200.webp';

/**
 * Every result page of the search carries the filter and sort widgets, including one past the last
 * result ("No Properties Found"). A page without them is no result page at all (a bot wall, an
 * error page), and must not read as "nothing new".
 */
const SEARCH_PAGE_MARKER = '[x-data="sortingDropdown"], [x-data="searchFilter"]';

/**
 * The same host serves every country site of KENSINGTON (`/de/`, `/ch/`, `/uk/`, `/es/`, `/ae/`), and
 * each one shows its prices in its own currency ("1.050.000 CHF", "810.000 GBP"). Fredy has no currency
 * per path, so a price from any but the German site would be stored as euro, and its address
 * geocoded inside Germany.
 */
const GERMAN_SITE_PATH = /^\/de\//;

/**
 * Refuses a search on any KENSINGTON country site but the German one, saying why.
 *
 * @param {string} url the job's search url
 * @returns {void}
 * @throws {Error} when the url is not a search on kensington-international.com/de/
 */
export function assertGermanSite(url) {
  let path;
  try {
    path = new URL(url).pathname;
  } catch {
    throw new Error(`Kensington search url "${url}" is not a valid url.`);
  }
  if (!GERMAN_SITE_PATH.test(path)) {
    const site = path.split('/')[1] || '(none)';
    throw new Error(
      `Kensington: only searches on the German site (kensington-international.com/de/...) are supported, ` +
        `this one is on /${site}/. The other country sites show prices in their own currency, ` +
        `which Fredy would store as euro.`,
    );
  }
}

/**
 * Collapse whitespace so card text can be compared and stored.
 *
 * @param {string|null|undefined} value the raw text
 * @returns {string|null} the cleaned text, or null when nothing is left
 */
function cleanText(value) {
  if (value == null) return null;
  const cleaned = String(value).replace(/\s+/g, ' ').trim();
  return cleaned.length === 0 ? null : cleaned;
}

/**
 * Builds the url of one picture from the file name a card lists in `data-card-gallery-paths`.
 * Kensington's image host files every picture under a folder named like the picture without its
 * extension, `<name>/<name>.w1200.webp`, which is exactly the url the exposé's JSON-LD carries.
 *
 * @param {string} imageBaseUrl the card's `data-image-base-url`
 * @param {string} file e.g. `KBBS26960_6569299-GF3y...-Aussen_Neu_-2.jpg`
 * @returns {string|null}
 */
function imageUrl(imageBaseUrl, file) {
  if (typeof file !== 'string' || file.length === 0) return null;
  const name = file.replace(/\.[a-z0-9]+$/i, '');
  const base = imageBaseUrl.endsWith('/') ? imageBaseUrl : `${imageBaseUrl}/`;
  return `${base}${encodeURIComponent(name)}/${encodeURIComponent(name)}${IMAGE_RENDITION}`;
}

/**
 * The address of a card. The image's alt text names the postal code and the town ("Property for sale
 * in 14109 Berlin / Wannsee", "Immobilie zur Miete in 12159 Berlin"), which geocodes far better than
 * the visible "Germany, Berlin / Wannsee". The visible line, its country dropped, is the fallback for
 * a card without a postal code.
 *
 * @param {string|null|undefined} alt the card's `data-card-image-alt`
 * @param {string|null|undefined} location the card's visible location line
 * @returns {string|null}
 */
function parseAddress(alt, location) {
  const fromAlt = /\b(\d{4,5}\s+\S.*)$/.exec(cleanText(alt) ?? '')?.[1];
  if (fromAlt != null) return cleanText(fromAlt);
  const visible = cleanText(location);
  if (visible == null) return null;
  const parts = visible.split(',').map((part) => part.trim());
  return parts.length > 1 ? parts.slice(1).join(', ') : visible;
}

/**
 * Reads the listings out of a server rendered search result page.
 *
 * Every card is a `[data-property-id]` element carrying its id, its gallery and its image host as
 * data attributes; title, location, price, rooms and living space are its visible text. The price
 * and the area are rendered on the server too, the card api the page calls afterwards only converts
 * them into another currency or unit.
 *
 * @param {string} html the raw html of the search result page
 * @returns {any[]|null} the raw cards, or null when the page is no search result page
 */
export function parseListings(html) {
  if (!html) return null;
  const $ = cheerio.load(html);
  const cards = $('[data-property-id]').toArray();
  if (cards.length === 0 && $(SEARCH_PAGE_MARKER).length === 0) return null;

  return cards.map((element) => {
    const card = $(element);
    // the title is the span inside the card's first exposé link; the second one reads "All Details"
    const titleLink = card.find('a[href*="/expose/"]:has(span)').first();
    let gallery = [];
    try {
      const parsed = JSON.parse(card.attr('data-card-gallery-paths') ?? '[]');
      if (Array.isArray(parsed)) gallery = parsed;
    } catch {
      // a card without a readable gallery still has its first picture in the markup
    }
    const roomsText = card
      .find('span')
      .toArray()
      .map((span) => cleanText($(span).text()))
      .find((text) => text != null && /^\d+(?:[.,]\d+)?\s*(?:rooms?|zimmer)\b/i.test(text));

    return {
      id: card.attr('data-property-id'),
      link: titleLink.attr('href'),
      title: cleanText(titleLink.text()),
      price: cleanText(card.find('[data-property-card-price]').first().text()),
      size: cleanText(card.find('[data-property-card-area]').first().text()),
      rooms: roomsText ?? null,
      location: cleanText(card.find('p').not('[data-property-card-price]').first().text()),
      imageAlt: card.attr('data-card-image-alt') ?? card.find('img').first().attr('alt') ?? null,
      imageBaseUrl: card.attr('data-image-base-url') || IMAGE_BASE_URL,
      gallery,
      image: card.find('img').first().attr('src') ?? null,
    };
  });
}

/**
 * Reads one result page in the browser. Kensington sits behind Cloudflare, so the page is loaded the
 * way a visitor loads it rather than with a plain request.
 *
 * @param {string} url the (already sorted and paged) search url
 * @param {import('puppeteer').Browser} browser the shared browser of the current job run
 * @returns {Promise<any[]>} the raw cards of the page, `[]` past the last page
 */
async function getListings(url, browser) {
  assertGermanSite(url);
  const html = await puppeteerExtractor(url, 'body', { browser, name: 'kensington' });
  const listings = parseListings(html);
  if (listings == null) {
    throw new Error('Kensington search page did not contain any search results markup.');
  }
  return listings;
}

/**
 * The schema.org `RealEstateListing` an exposé publishes, or null when the page carries none.
 *
 * @param {string} html the exposé's html
 * @returns {any|null}
 */
export function readExposeJsonLd(html) {
  if (!html) return null;
  const $ = cheerio.load(html);
  for (const block of $('script[type="application/ld+json"]').toArray()) {
    try {
      const parsed = JSON.parse($(block).text());
      if (parsed?.['@type'] === 'RealEstateListing') return parsed;
    } catch {
      // another block may still be readable
    }
  }
  return null;
}

/**
 * The exposé text is written in a markdown dialect, `**Heading**` included. The markers are dropped,
 * the paragraphs kept.
 *
 * @param {string|null|undefined} text
 * @returns {string|null}
 */
function plainDescription(text) {
  if (typeof text !== 'string') return null;
  const cleaned = text
    .replace(/\*\*/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return cleaned.length === 0 ? null : cleaned;
}

/**
 * Adds what only the exposé states to a listing: the description, the postal address and the
 * construction year, all read from its JSON-LD.
 *
 * @param {ParsedListing} listing the listing as normalized from its search card
 * @param {any} jsonLd the exposé's `RealEstateListing`
 * @returns {ParsedListing}
 */
function withExposeDetails(listing, jsonLd) {
  const entity = jsonLd.mainEntity ?? {};
  const description = plainDescription(jsonLd.description ?? entity.description) ?? listing.description;
  const postal = entity.address ?? {};
  const address = cleanText([postal.postalCode, postal.addressLocality].filter(Boolean).join(' '));
  const yearBuilt = Number.isInteger(entity.yearBuilt) ? entity.yearBuilt : null;

  return {
    ...listing,
    address: listing.address || address,
    description,
    buildYear: yearBuilt ?? extractBuildingFacts(description).buildYear ?? listing.buildYear,
  };
}

/**
 * Enriches a listing with its exposé. The search card carries no text at all, so without this the
 * description stays empty.
 *
 * @param {ParsedListing} listing the listing scraped from the search result page
 * @param {import('puppeteer').Browser} browser the shared browser of the current job run
 * @returns {Promise<ParsedListing>} the enriched listing, or the untouched one on failure
 */
async function fetchDetails(listing, browser) {
  try {
    // No selector: with one, the extractor hands back only that element's inner html, and the exposé
    // keeps its JSON-LD in the <head>.
    const html = await puppeteerExtractor(listing.link, null, { browser, name: 'kensington_details' });
    const jsonLd = readExposeJsonLd(html);
    if (jsonLd == null) return listing;
    return withExposeDetails(listing, jsonLd);
  } catch (error) {
    logger.warn(`Could not fetch Kensington exposé for listing '${listing.id}'.`, error?.message || error);
    return listing;
  }
}

/**
 * Whether a stored exposé is still online. Cloudflare answers every plain request to the site with a
 * challenge, so the check runs in the browser, where a removed exposé is a clean 404
 * ("Property Not Found").
 *
 * @param {string} link the exposé url
 * @param {import('puppeteer').Browser} browser the alive checker's browser
 * @returns {Promise<number>} 1 online, 0 removed, -1 unknown
 */
function browserActivityProbe(link, browser) {
  return probePageInBrowser(link, browser, {
    isAdvert: (finalUrl) => finalUrl.pathname.includes('/expose/'),
  });
}

/**
 * @param {any} o a raw card as {@link parseListings} returns it
 * @returns {ParsedListing}
 */
function normalize(o) {
  const price = extractNumber(o.price);
  const gallery = (o.gallery ?? []).map((file) => imageUrl(o.imageBaseUrl ?? IMAGE_BASE_URL, file)).filter(Boolean);
  let link = null;
  if (o.link) {
    try {
      link = new URL(o.link, BASE_URL).href;
    } catch {
      link = null;
    }
  }
  return {
    // buildHash only accepts strings, so the price has to be stringified to take part in the hash
    id: buildHash(o.id, price == null ? null : String(price)),
    link,
    title: o.title ?? '',
    price,
    size: extractNumber(o.size),
    rooms: extractNumber(o.rooms),
    address: parseAddress(o.imageAlt, o.location),
    image: gallery[0] ?? o.image ?? null,
    images: toListingImages(gallery),
    description: null,
  };
}

/**
 * @param {ParsedListing} o
 * @param {string[]} appliedBlackList Terms the job wants filtered out.
 * @returns {boolean}
 */
function applyBlacklist(o, appliedBlackList) {
  const titleNotBlacklisted = !isOneOf(o.title, appliedBlackList);
  const descNotBlacklisted = !isOneOf(o.description, appliedBlackList);
  return titleNotBlacklisted && descNotBlacklisted;
}

/** @type {ProviderConfig} */
const config = {
  requiredFieldNames: ['id', 'link', 'title', 'price', 'size', 'rooms', 'address', 'image', 'description'],
  url: null,
  // the cards are read by parseListings, not by the generic container/field parser
  crawlContainer: null,
  crawlFields: null,
  // "Newest first" in the sort dropdown. The site's default order happens to be the same today, but
  // a pasted search may carry "price (low to high)", and that has to be replaced.
  sortByDateParam: 'sortField=verwaltung.techn.standVom&sortOrder=desc',
  // `page=N`, kept as `page=1` on the first page the way the site's own search urls carry it. A page
  // past the last one answers "No Properties Found", which reads as `[]`.
  pageUrl: queryPageUrl('page', { onFirstPage: true }),
  // ?minPrice=500000&maxPrice=850000, for purchase price and rent alike
  priceRangeParams: { min: 'minPrice', max: 'maxPrice' },
  waitForSelector: 'body',
  normalize,
  getListings,
  fetchDetails,
  browserActivityProbe,
  priceTracking: {
    // The exposé publishes a schema.org Offer with the same figure the search card shows.
    extract: readJsonLdPrice,
  },
};

/**
 * Build a run-scoped provider configuration.
 *
 * Returns a fresh object on every call instead of mutating module-level state. Two jobs can be in
 * flight at once - a manual run started while the scheduler is working through the others - and a
 * shared mutable config would let the second job overwrite the first job's URL and blacklist mid-run.
 *
 * @param {{url: string, enabled?: boolean}} sourceConfig The job's entry for this provider.
 * @param {string[]} [blacklist] Terms to filter listings out by.
 * @returns {ProviderConfig} A configuration usable by a single pipeline run.
 */
export const createConfig = (sourceConfig, blacklist = []) => ({
  ...config,
  enabled: sourceConfig.enabled,
  url: sourceConfig.url,
  filter: (listing) => applyBlacklist(listing, blacklist ?? []),
});

export const metaInformation = {
  // only the German site: see assertGermanSite
  countries: ['de'],
  name: 'KENSINGTON',
  baseUrl: `${BASE_URL}/`,
  id: 'kensington',
};

export { config };
