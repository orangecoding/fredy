/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { buildHash, isOneOf } from '../utils.js';
import checkIfListingIsActive, { readAdRedirect } from '../services/listings/listingActiveTester.js';
import { extractNumber } from '../utils/extract-number.js';
import { readJsonLdPrice } from '../utils/priceExtractors.js';
import puppeteerExtractor from '../services/extractor/puppeteerExtractor.js';
import { extractField, parse } from '../services/extractor/parser/parser.js';
import Extractor from '../services/extractor/extractor.js';
import * as cheerio from 'cheerio';
import logger from '../services/logger.js';
import { extractBuildingFacts } from '../utils/buildingFacts.js';
import { publicationDate } from '../utils/publicationDate.js';
/** @import { ParsedListing } from '../types/listing.js' */
/** @import { ProviderConfig } from '../types/providerConfig.js' */

const BASE_URL = 'https://www.imaxx.de';

/**
 * imaxx runs on the WP-ImmoMakler WordPress plugin, which sprinkles soft hyphens into
 * German compound words ("Objekt&shy;beschreibung"). They have to go before any text match.
 */
const SOFT_HYPHEN = /\u00ad/g;

/**
 * Where an expos\u00e9 lives: `/immobilien/wohnung-...-in-giessen-kaufen-50683/`, the object id ending the
 * slug. The search is `/immobilien/` with its filters in the query, and never matches.
 */
const EXPOSE_PATH = /^\/immobilien\/[^/]+-(\d+)\/?$/;

/**
 * Collapse whitespace and drop soft hyphens so the text can be compared and stored.
 *
 * @param {string|null|undefined} value raw text taken from the page
 * @returns {string|null} the cleaned text or null when there was nothing to clean
 */
function cleanText(value) {
  if (value == null) return null;
  const cleaned = value.replace(SOFT_HYPHEN, '').replace(/\s+/g, ' ').trim();
  return cleaned.length === 0 ? null : cleaned;
}

/**
 * The list page renders the location as "35390 Gießen, Etagenwohnung", the detail page as
 * "35390 Gießen, Etagenwohnung zum Kauf". Everything behind the first comma is the object
 * type, not part of the address, and would only confuse the geocoder.
 *
 * @param {string|null|undefined} value the raw subtitle text
 * @returns {string|null} the postal code plus city or null when unavailable
 */
function parseAddress(value) {
  const cleaned = cleanText(value);
  return cleaned == null ? null : cleanText(cleaned.split(',')[0]);
}

/**
 * Turns a possibly relative url into an absolute one.
 *
 * @param {string|null|undefined} url the url found on the page
 * @returns {string|null} the absolute url or null when it could not be resolved
 */
function toAbsoluteUrl(url) {
  if (!url) return null;
  try {
    return new URL(url, BASE_URL).href;
  } catch {
    return null;
  }
}

/**
 * Finds the body text of the panel whose heading matches the given label. imaxx reuses the
 * same css classes for every panel ("Lage", "Objektbeschreibung", "Ausstattung / Merkmale"),
 * so the heading text is the only reliable discriminator.
 *
 * @param {import('cheerio').CheerioAPI} $ the loaded detail page
 * @param {string} heading the heading to look for (soft hyphens are ignored)
 * @returns {string|null} the panel body text or null when the panel does not exist
 */
function findPanelText($, heading) {
  const panel = $('.panel')
    .filter((_, el) => cleanText($(el).find('.panel-heading h2').first().text()) === heading)
    .first();

  return panel.length === 0 ? null : cleanText(panel.find('.panel-body').first().text());
}

/**
 * Reads the description out of the schema.org product node imaxx renders into the detail page.
 * Used as a last resort when the markup of the description panel changes.
 *
 * @param {import('cheerio').CheerioAPI} $ the loaded detail page
 * @returns {string|null} the description or null when there is none
 */
function descriptionFromJsonLd($) {
  let description = null;
  $('script[type="application/ld+json"]').each((_, el) => {
    if (description != null) return;
    try {
      const data = JSON.parse($(el).text());
      const nodes = Array.isArray(data) ? data : [data];
      for (const node of nodes) {
        if (node?.description) {
          description = cleanText(String(node.description));
          return;
        }
      }
    } catch {
      // ignore malformed JSON-LD
    }
  });
  return description;
}

/**
 * Read the publication date of this listing's page, ignoring other JSON-LD entities.
 * @param {import('cheerio').CheerioAPI} $ The detail document.
 * @param {string} link The listing URL.
 * @returns {number|undefined} Epoch milliseconds, when the page declares a valid date.
 */
function readPublicationDate($, link) {
  for (const block of $('script[type="application/ld+json"]').toArray()) {
    try {
      const data = JSON.parse($(block).text());
      const nodes = Array.isArray(data) ? data : (data?.['@graph'] ?? [data]);
      if (!Array.isArray(nodes)) continue;
      for (const node of nodes) {
        const types = [node?.['@type']].flat();
        if (!types.includes('WebPage') || node?.url !== link) continue;
        const date = publicationDate(node.datePublished);
        if (date != null) return date;
      }
    } catch {
      // Other JSON-LD blocks can remain usable when one is malformed.
    }
  }
  return undefined;
}

/**
 * Enriches a listing with the full exposé text. The search result page only carries the
 * headline, so without this the description stays empty.
 *
 * @param {ParsedListing} listing the listing scraped from the search result page
 * @param {import('puppeteer').Browser} browser the shared browser of the current job run
 * @returns {Promise<ParsedListing>} the enriched listing, or the untouched one on failure
 */
async function fetchDetails(listing, browser) {
  try {
    const html = await puppeteerExtractor(listing.link, null, { browser, name: 'imaxx_details' });
    if (!html) return listing;

    return mergeDetailPage(listing, cheerio.load(html));
  } catch (error) {
    logger.warn(`Could not fetch imaxx detail page for listing '${listing.id}'.`, error?.message || error);
    return listing;
  }
}

/**
 * Add what only the exposé carries to a listing: its text and its publication date.
 *
 * Split out of {@link fetchDetails} so {@link fetchListingByUrl}, which has loaded the page already,
 * enriches the same way without asking the portal a second time.
 *
 * @param {ParsedListing} listing
 * @param {import('cheerio').CheerioAPI} $ The exposé.
 * @returns {ParsedListing}
 */
function mergeDetailPage(listing, $) {
  const description =
    findPanelText($, 'Objektbeschreibung') ||
    findPanelText($, 'Ausstattung / Merkmale') ||
    findPanelText($, 'Lage') ||
    descriptionFromJsonLd($);

  const fullDescription = description || listing.description;

  return {
    ...listing,
    address: listing.address || parseAddress($('.property-subtitle').first().text()),
    description: fullDescription,
    publishedAt: readPublicationDate($, listing.link) ?? listing.publishedAt,
    ...extractBuildingFacts(fullDescription),
  };
}

/**
 * Read one exposé into a complete listing, for a listing the user adds by its URL.
 *
 * Builds the card {@link normalize} reads off a search result from the exposé. The exposé repeats
 * the card's row of tiles (Zimmer, Wohnfläche, Kaufpreis or Kaltmiete) in the same markup, so the
 * card's own selectors read it, and the hash (object id and the price text, `526.000 EUR`) and the
 * link come out exactly as a search run produces them. The rest is added the way
 * {@link fetchDetails} adds it.
 *
 * @param {string} url The pasted URL.
 * @param {any} [browser] The browser to load the page in.
 * @returns {Promise<ParsedListing|null>} Null for a URL that names no exposé, and for a page that is
 *   not the exposé it names.
 */
async function fetchListingByUrl(url, browser) {
  let path;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  const exposeId = EXPOSE_PATH.exec(path)?.[1];
  if (exposeId == null) return null;

  try {
    const html = await puppeteerExtractor(toAbsoluteUrl(path), null, { browser, name: 'imaxx_details' });
    if (!html) return null;
    const $ = cheerio.load(html);

    // The canonical link is the card's `href`, and the one the publication date is looked up by.
    const canonical = toAbsoluteUrl($('link[rel="canonical"]').attr('href'));
    const canonicalPath = canonical == null ? null : new URL(canonical).pathname;
    if (canonicalPath == null || EXPOSE_PATH.exec(canonicalPath)?.[1] !== exposeId) return null;

    // The card's id is the plugin's object id, which the card and the exposé both put on their
    // "merken" button.
    const objectId = $('.property-item-id').first().attr('value');
    const title = cleanText($('h1').first().text());
    if (!objectId || !title) return null;

    const listing = normalize({
      id: objectId,
      title,
      link: canonicalPath,
      price: extractField($.root(), config.crawlFields.price),
      size: extractField($.root(), config.crawlFields.size),
      rooms: extractField($.root(), config.crawlFields.rooms),
      address: $('.property-subtitle').first().text(),
      image: $('meta[property="og:image"]').attr('content') ?? null,
    });
    return mergeDetailPage(listing, $);
  } catch (error) {
    logger.warn(`Could not read imaxx exposé '${exposeId}'.`, error?.message || error);
    return null;
  }
}

/**
 * @param {any} o
 * @returns {ParsedListing}
 */
function normalize(o) {
  const link = toAbsoluteUrl(o.link) || BASE_URL;
  return {
    id: buildHash(o.id, o.price),
    link,
    title: cleanText(o.title) || '',
    price: extractNumber(o.price),
    size: extractNumber(o.size),
    rooms: extractNumber(o.rooms),
    address: parseAddress(o.address),
    // the carousel lazy loads its images, so the real url may sit in either attribute
    image: toAbsoluteUrl(o.image || o.imageSrc),
    description: cleanText(o.description),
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

/**
 * Result page N of a search: WordPress's `/page/N/` after the search path, the query string kept,
 * `/immobilien/page/2/?post_type=immomakler_object&...`. Page 1 has none.
 *
 * @param {string} url
 * @param {number} page
 * @returns {string}
 */
function pageUrl(url, page) {
  const next = new URL(url);
  const base = next.pathname.replace(/page\/\d+\/?$/, '');
  const pathname = page > 1 ? `${base.endsWith('/') ? base : `${base}/`}page/${page}/` : base;
  if (pathname === next.pathname) return url;
  next.pathname = pathname;
  return next.toString();
}

/** The user agent of the plain request for a later page. */
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * Read one result page of a search.
 *
 * The first in the browser, as the generic crawler always read it. A later one with a plain request
 * that refuses redirects: imaxx answers a page past the last one with a 301 to its bare property
 * list, every filter dropped, and following it would store adverts the search never asked for.
 * Checked live on 2026-11-22; the pages are server rendered, so the markup is the same either way.
 *
 * @param {string} url the search url, its page set by {@link pageUrl}
 * @param {any} browser the shared browser of the current job run
 * @returns {Promise<Object[]>}
 */
async function getListings(url, browser) {
  if (!/\/page\/\d+\/?$/.test(new URL(url).pathname)) {
    const extractor = new Extractor({ browser });
    await extractor.execute(url, config.waitForSelector, 'imaxx');
    return extractor.parseResponseText(config.crawlContainer, config.crawlFields, url) ?? [];
  }
  const response = await fetch(url, { redirect: 'manual', headers: { 'User-Agent': USER_AGENT } });
  if (response.status >= 300 && response.status < 400) return [];
  if (!response.ok) throw new Error(`imaxx answered a result page with ${response.status} ${response.statusText}`);
  return parse(config.crawlContainer, config.crawlFields, await response.text(), url) ?? [];
}

const readRedirect = readAdRedirect({
  adId: (url) => /^\/immobilien\/.*-(\d+)\/?$/.exec(url.pathname)?.[1],
  isGone: (url) => url.pathname.startsWith('/immobilien-ort/'),
});

/**
 * Whether an exposé is still online. The site has no 404 for a sold one, it redirects to the page of the
 * town (`/immobilien-ort/buseck/`). Checked live on 2026-12-22.
 *
 * @param {string} link
 * @returns {Promise<number>} See {@link checkIfListingIsActive}.
 */
function activityProbe(link) {
  return checkIfListingIsActive(link, null, readRedirect);
}

/** @type {ProviderConfig} */
const config = {
  requiredFieldNames: ['id', 'link', 'title', 'price', 'size', 'rooms', 'address', 'image', 'description'],
  url: null,
  crawlContainer: '.property-container',
  sortByDateParam: 'im_order=datedesc',
  pageUrl,
  getListings,
  // imaxx offers no price filter on its search at all, so no URL of theirs can carry one.
  priceRangeParams: null,
  waitForSelector: 'body',
  crawlFields: {
    id: '@id',
    title: '.property-title a | trim',
    link: '.property-title a@href',
    // the label carries the marketing type, so both the buy and the rent variant have to be covered
    price:
      '.property-data--item:has(.property-data--item--bottom:contains("Kaufpreis")) .property-data--item--top, ' +
      '.property-data--item:has(.property-data--item--bottom:contains("Kaltmiete")) .property-data--item--top | trim',
    size: '.property-data--item:has(.property-data--item--bottom:contains("Wohnfläche")) .property-data--item--top | trim',
    rooms: '.property-data--item:has(.property-data--item--bottom:contains("Zimmer")) .property-data--item--top | trim',
    address: '.property-subtitle | trim',
    image: '.property-thumbnail img@data-src',
    imageSrc: '.property-thumbnail img@src',
    // the search result page carries no exposé text at all - it is filled in by fetchDetails
  },
  normalize,
  fetchDetails,
  fetchListingByUrl,
  activityProbe,
  priceTracking: {
    // The exposé publishes a schema.org Offer carrying the same figure the search card shows in its
    // Kaufpreis/Kaltmiete tile. A structured number beats the visible markup, whose selectors here
    // already depend on `:has(...:contains("Kaufpreis"))` and would break on a label reword.
    extract: readJsonLdPrice,
  },
};

/**
 * Build a run-scoped provider configuration.
 *
 * Returns a fresh object on every call instead of mutating module-level state. Two jobs can be in
 * flight at once - a manual run started while the scheduler is working through the others - and a
 * shared mutable config meant the second job overwrote the first job's URL and blacklist mid-run,
 * so listings were fetched for one job and stored under another.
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
  countries: ['de'],
  name: 'IMAXX',
  baseUrl: 'https://www.imaxx.de/',
  id: 'imaxx',
};

export { config };
