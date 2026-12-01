/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * Pararius, the largest rental portal in the Netherlands (`/huurwoningen/<city>`), in Dutch on
 * pararius.nl and in English on pararius.com (`/apartments/<city>`).
 *
 * Pararius answers node with a 403, so the search is read in the run's stealth browser. The result
 * page is rendered on the server with stable BEM class names (`listing-search-item__…`), which are
 * what this reads. Checked live on 2026-11-29.
 *
 * - The search lives in the path: `/huurwoningen/amsterdam/1000-2000/2-slaapkamers`. Page N is a
 *   trailing `/page-N` segment, the price range a `/min-max` segment.
 * - Results are newest first by default ("Nieuwste eerst", `published_at.desc`), so no sort has to
 *   be forced onto the user's url.
 * - A page carries 30 adverts, plus at most one "Uitgelicht" (featured) advert on top.
 * - A page past the end answers 400 with no cards, which reads as an empty page.
 *
 * The card carries no advert text, only the postcode and neighbourhood. `fetchDetails` opens the
 * advert's own page in the same browser and reads the full description from its "Beschrijving"
 * block (`.listing-detail-description__additional`), falling back to the `RealEstateListing` JSON-LD
 * the page also carries (the same text, written in Markdown). The energy label, which the card does
 * not show, comes along from the features list. Checked live on 2026-11-30.
 */

import * as cheerio from 'cheerio';
import { buildHash, isOneOf } from '../utils.js';
import puppeteerExtractor from '../services/extractor/puppeteerExtractor.js';
import { probePageInBrowser } from '../services/extractor/browserPageProbe.js';
import { extractNumber } from '../utils/extract-number.js';
import logger from '../services/logger.js';
/** @import { ParsedListing } from '../types/listing.js' */
/** @import { ProviderConfig } from '../types/providerConfig.js' */

const ORIGIN = 'https://www.pararius.nl';

/** Both of Pararius's sites run the same application, only the language differs. */
export const PARARIUS_HOSTS = ['pararius.nl', 'pararius.com'];

/** The pause between two detail pages: each is a full browser navigation on a bot-guarded site. */
const DETAIL_FETCH_DELAY_MS = 1000;
const DETAIL_FETCH_JITTER_MS = 1000;

/** An energy label as Pararius prints it, `A+++` through `G`. */
const ENERGY_LABEL = /^[A-G]\+*$/;

/** A trailing page segment of a search path. */
const PAGE_SEGMENT = /\/page-\d+\/?$/;

/** The price range segment of a search path, e.g. `/1000-2000` or `/1000-`. */
const PRICE_SEGMENT = /\/(\d*)-(\d*)(?=\/|$)/;

/**
 * Result page `page` of a search: the search path with its page segment replaced.
 *
 * @param {string} url
 * @param {number} page
 * @returns {string}
 */
export function pageUrl(url, page) {
  const next = new URL(url);
  const path = next.pathname.replace(PAGE_SEGMENT, '').replace(/\/$/, '');
  next.pathname = page > 1 ? `${path}/page-${page}` : path;
  return next.toString();
}

/**
 * The price range of a search, read off its path.
 *
 * @param {string} url
 * @returns {{min: string|null, max: string|null}}
 */
export function parsePriceRange(url) {
  const match = new URL(url).pathname.match(PRICE_SEGMENT);
  return match == null ? { min: null, max: null } : { min: match[1] || null, max: match[2] || null };
}

/**
 * The first url of a `srcset`, or the `src` itself.
 *
 * @param {import('cheerio').Cheerio<any>} img
 * @returns {string|null}
 */
function pictureOf(img) {
  const src = img.attr('src') || img.attr('srcset')?.split(/\s+/)[0];
  return src && /^https?:\/\//.test(src) ? src : null;
}

/**
 * The cards of a Pararius result page.
 *
 * @param {string|null} html The rendered result page.
 * @returns {Object[]|null} One raw card per advert, or null when the page is no result page at all.
 */
export function parseSearchPage(html) {
  if (typeof html !== 'string') return null;
  const $ = cheerio.load(html);
  const isResultPage = $('.search-list, .search-list-header').length > 0;
  const cards = $('li.search-list__item--listing')
    .toArray()
    .map((element) => {
      const card = $(element);
      const titleLink = card.find('a.listing-search-item__link--title').first();
      return {
        id: card.find('wc-listing-search-item').attr('data-id') ?? null,
        link: titleLink.attr('href') ?? null,
        title: titleLink.text().replace(/\s+/g, ' ').trim() || null,
        location: card.find('.listing-search-item__sub-title').text().replace(/\s+/g, ' ').trim() || null,
        price: card.find('.listing-search-item__price-main, .listing-search-item__price').first().text(),
        size: card.find('.illustrated-features__item--surface-area').text().trim() || null,
        rooms: card.find('.illustrated-features__item--number-of-rooms').text().trim() || null,
        image: pictureOf(card.find('img').first()),
      };
    });
  return cards.length === 0 && !isResultPage ? null : cards;
}

/**
 * Read one result page.
 *
 * @param {string} url The search url, its page set by `pageUrl`.
 * @param {any} browser The run's browser.
 * @returns {Promise<Object[]>}
 * @throws {Error} When the first page could not be read.
 */
async function getListings(url, browser) {
  const html = await puppeteerExtractor(url, null, { browser, name: 'pararius' });
  const cards = parseSearchPage(html);
  if (cards == null) {
    if (PAGE_SEGMENT.test(new URL(url).pathname)) return [];
    throw new Error(`Pararius did not answer the search ${url} with a result page.`);
  }
  // The card links are relative, and pararius.com links to its own English copy of an advert.
  return cards.map((card) => ({ ...card, link: card.link ? new URL(card.link, url).href : null }));
}

/**
 * The street, from a card title that leads with the kind of home ("Appartement Da Costakade 12").
 *
 * @param {string|null} title
 * @returns {string|null}
 */
function streetOf(title) {
  const words = String(title ?? '').split(' ');
  return words.length > 1 ? words.slice(1).join(' ') : null;
}

/**
 * The rent. Written `€ 1.650 per maand` on pararius.nl and `€1,650 per month` on pararius.com, so
 * the separators are dropped rather than interpreted: Pararius quotes whole euros.
 *
 * @param {string|null} text
 * @returns {number|null}
 */
function priceOf(text) {
  const digits = String(text ?? '')
    .match(/\d[\d.,]*/)?.[0]
    ?.replace(/[.,]/g, '');
  const number = digits ? Number(digits) : NaN;
  return Number.isFinite(number) && number > 0 ? number : null;
}

/**
 * @param {any} o One raw card.
 * @returns {ParsedListing}
 */
function normalize(o) {
  const price = priceOf(o.price);
  // "1096 DS Amsterdam (Omval/Overamstel)": the neighbourhood in brackets only confuses a geocoder.
  const town = o.location?.replace(/\s*\([^)]*\)\s*$/, '').trim() || null;
  const street = streetOf(o.title);
  const link = o.link ? new URL(o.link, ORIGIN).href : null;
  return {
    // The advert's id alone: the provider declares no `priceTracking`, so a price in the hash would
    // store a price change as a second advert and announce it as new.
    id: buildHash(String(o.id ?? link)),
    title: o.title,
    link,
    price,
    size: extractNumber(o.size),
    rooms: extractNumber(o.rooms),
    address: [street, town].filter(Boolean).join(', ') || null,
    description: o.location ?? undefined,
    image: o.image,
  };
}

/**
 * The description the advert's JSON-LD carries, with its Markdown emphasis taken out.
 *
 * @param {import('cheerio').CheerioAPI} $ The advert's page.
 * @returns {string}
 */
function jsonLdDescription($) {
  for (const element of $('script[type="application/ld+json"]').toArray()) {
    try {
      const data = JSON.parse($(element).text());
      const types = [data?.['@type']].flat();
      if (types.includes('RealEstateListing') && typeof data.description === 'string') {
        return data.description.replace(/\*\*|__/g, '');
      }
    } catch {
      // Not every block is well-formed JSON; the next one may be the advert.
    }
  }
  return '';
}

/**
 * What an advert's detail page adds to its card: the full description and the energy label.
 *
 * @param {string|null} html The rendered detail page.
 * @returns {{description: string|null, energyClass: string|null}} Nulls for what the page does not
 *   carry, which is everything on a bot wall or on the result page a removed advert redirects to.
 */
export function readDetailPage(html) {
  if (typeof html !== 'string') return { description: null, energyClass: null };
  const $ = cheerio.load(html);
  const block = $('.listing-detail-description__additional').first();
  // The block opens with its "Beschrijving" heading; paragraphs and line breaks become spaces.
  block.find('.listing-detail-description__title').remove();
  block.find('br').replaceWith(' ');
  block.find('p, li, h1, h2, h3, h4').append(' ');
  const description = (block.text() || jsonLdDescription($)).replace(/\s+/g, ' ').trim();
  const label = $('[class*="listing-features__description--energy-label"]').first().text().trim();
  return {
    description: description.length > 0 ? description : null,
    energyClass: ENERGY_LABEL.test(label) ? label : null,
  };
}

/**
 * Add the advert's full description, and its energy label, to a listing found on a result page.
 * See the module comment.
 *
 * @param {ParsedListing} listing The listing as `normalize` produced it.
 * @param {any} browser The run's browser.
 * @returns {Promise<ParsedListing>} The enriched listing, or the listing unchanged when its page
 *   could not be read. Never rejects.
 */
async function fetchDetails(listing, browser) {
  if (!listing?.link) return listing;
  try {
    const html = await puppeteerExtractor(listing.link, null, { browser, name: 'pararius_details' });
    const { description, energyClass } = readDetailPage(html);
    return {
      ...listing,
      ...(description != null ? { description } : {}),
      ...(energyClass != null && listing.energyClass == null ? { energyClass } : {}),
    };
  } catch (error) {
    logger.warn(`Could not fetch the Pararius detail page of listing '${listing.id}'.`, error?.message || error);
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
 * Whether a stored advert is still online. Pararius redirects a removed advert to the result page
 * of its city, so an advert is online exactly when the browser stays on its path.
 *
 * @param {string} link
 * @param {any} browser
 * @returns {Promise<number>}
 */
function browserActivityProbe(link, browser) {
  return probePageInBrowser(link, browser, {
    isAdvert: (finalUrl, requested) => finalUrl.pathname.replace(/\/$/, '') === requested.pathname.replace(/\/$/, ''),
  });
}

/** @type {ProviderConfig} */
const config = {
  url: null,
  requiredFieldNames: ['id', 'title', 'link', 'price', 'size', 'rooms', 'address'],
  crawlContainer: null,
  crawlFields: {},
  // Newest first is the default; see the module comment.
  sortByDateParam: null,
  pageUrl,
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
  hosts: PARARIUS_HOSTS,
  name: 'Pararius',
  baseUrl: `${ORIGIN}/`,
  id: 'pararius',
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
