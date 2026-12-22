/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { buildHash, isOneOf } from '../utils.js';
import checkIfListingIsActive from '../services/listings/listingActiveTester.js';
import { extractNumber } from '../utils/extract-number.js';
import { extractBuildingFacts, normalizeBuildYear } from '../utils/buildingFacts.js';
import { sanitize } from '../utils/priceExtractors.js';
import { toListingImages } from '../utils/listingImages.js';
/** @import { ParsedListing } from '../types/listing.js' */
/** @import { ProviderConfig } from '../types/providerConfig.js' */
import puppeteerExtractor from '../services/extractor/puppeteerExtractor.js';
import { extractField } from '../services/extractor/parser/parser.js';
import logger from '../services/logger.js';
import * as cheerio from 'cheerio';

/**
 * Where an advert's page lives: `/s-anzeige/<slug>/<adId>-<category>-<location>`, the ad id leading
 * the last segment. A search is `/s-immobilien/...` and never matches.
 */
const AD_PATH = /^\/s-anzeige\/[^/]+\/(\d+)(?:-\d+)*\/?$/;

/**
 * A search by category, `/s-wohnung-kaufen/bayern/c196l5510`, or without a place
 * `/s-wohnung-mieten/c203`.
 */
const SEARCH_PATH = /^\/s-.+\/c\d+(?:l\d+)?\/?$/;

function toAbsoluteLink(link) {
  if (!link) return null;
  return link.startsWith('http') ? link : `https://www.kleinanzeigen.de${link}`;
}

function cleanText(value) {
  if (value == null) return '';
  return String(value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanDescription(value) {
  if (value == null) return '';
  return String(value)
    .replace(/<br[^>]*>/gi, '\n')
    .split(/\r\n?|\n/)
    .map(cleanText)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function buildAddressFromJsonLd(address) {
  if (!address || typeof address !== 'object') return null;

  const locality = cleanText(address.addressLocality);
  const region = cleanText(address.addressRegion);
  const postalCode = cleanText(address.postalCode);
  const streetAddress = cleanText(address.streetAddress);

  const cityPart = [region, locality].filter(Boolean).join(' - ');
  const tail = [postalCode, cityPart || locality || region].filter(Boolean).join(' ');
  const fullAddress = [streetAddress, tail].filter(Boolean).join(', ');

  return fullAddress || null;
}

function flattenJsonLdNodes(node, acc = []) {
  if (node == null) return acc;

  if (Array.isArray(node)) {
    node.forEach((item) => flattenJsonLdNodes(item, acc));
    return acc;
  }

  if (typeof node !== 'object') return acc;

  acc.push(node);

  if (Array.isArray(node['@graph'])) {
    node['@graph'].forEach((item) => flattenJsonLdNodes(item, acc));
  }

  if (node.mainEntity) {
    flattenJsonLdNodes(node.mainEntity, acc);
  }

  if (node.itemOffered) {
    flattenJsonLdNodes(node.itemOffered, acc);
  }

  return acc;
}

function extractDetailFromHtml(html) {
  const $ = cheerio.load(html);
  const nodes = [];

  // Prefer the rendered postal address block from the detail page because
  // it contains the street line that is missing from list results.
  const streetFromDom = cleanText($('#street-address').first().text());
  const localityFromDom = cleanText($('#viewad-locality').first().text());
  const domAddress = [streetFromDom, localityFromDom].filter(Boolean).join(' ');

  $('script[type="application/ld+json"]').each((_, element) => {
    const content = $(element).text();
    if (!content) return;

    try {
      const parsed = JSON.parse(content);
      flattenJsonLdNodes(parsed, nodes);
    } catch {
      // Ignore broken JSON-LD blocks from ads/trackers and keep trying others.
    }
  });

  let detailAddress = null;
  let detailDescription = null;

  if (domAddress) {
    detailAddress = domAddress;
  }

  for (const node of nodes) {
    const candidateAddress = buildAddressFromJsonLd(
      node.address || node?.itemOffered?.address || node?.offers?.address,
    );
    if (!detailAddress && candidateAddress) {
      detailAddress = candidateAddress;
    }

    const candidateDescription = cleanDescription(node.description || node?.itemOffered?.description);
    if (!detailDescription && candidateDescription) {
      detailDescription = candidateDescription;
    }

    if (detailAddress && detailDescription) {
      break;
    }
  }

  return {
    detailAddress,
    detailDescription,
    detailImages: toListingImages(
      $('.galleryimage-element img[data-imgsrc]')
        .map((_, element) => ({ url: $(element).attr('data-imgsrc'), caption: $(element).attr('title') }))
        .get(),
    ),
    ...extractFiguresFromHtml($),
  };
}

/**
 * The `Tauschangebot` value of an ad that offers the flat only in exchange for another one. The other
 * value the portal knows is `Kein Tausch`; most rentals leave the attribute out altogether.
 */
const SWAP_ONLY = 'Nur Tausch';

/**
 * Reads living space, room count, construction year and the swap attribute from the detail page's
 * attribute list.
 *
 * Not every search result carries the `89 m² · 2 Zi.` tag line - sellers who leave the structured
 * fields out of the list view still fill them in on the ad itself - and those listings showed up
 * with "N/A" for both. The list looks like
 * `<li class="addetailslist--detail">Wohnfläche<span class="addetailslist--detail--value">89 m²</span></li>`.
 *
 * `Tauschangebot` exists only here, the search result never shows it, and it is often the one place
 * a swap-only ad says what it is (see {@link applyBlacklist}).
 *
 * A flat to let also lists `Nebenkosten`, `Heizkosten` and `Warmmiete` there, as far as the
 * advertiser filled them in; {@link readRentBasis} reads them.
 *
 * @param {import('cheerio').CheerioAPI} $
 * @returns {{detailSize: string|null, detailRooms: string|null, detailBuildYear: string|null,
 *   detailSwapOffer: string|null, detailCharges: string|null, detailHeatingCosts: string|null,
 *   detailWarmRent: string|null}}
 */
function extractFiguresFromHtml($) {
  const figures = {};

  $('.addetailslist--detail').each((_, element) => {
    const entry = $(element);
    const value = cleanText(entry.find('.addetailslist--detail--value').first().text());
    // The label is the element's own text, i.e. everything the value span does not cover.
    const label = cleanText(entry.clone().children().remove().end().text());
    if (label && value) {
      figures[label] = value;
    }
  });

  return {
    detailSize: figures['Wohnfläche'] ?? null,
    detailRooms: figures['Zimmer'] ?? null,
    detailBuildYear: figures['Baujahr'] ?? null,
    detailSwapOffer: figures['Tauschangebot'] ?? null,
    detailCharges: figures['Nebenkosten'] ?? null,
    detailHeatingCosts: figures['Heizkosten'] ?? null,
    detailWarmRent: figures['Warmmiete'] ?? null,
  };
}

/**
 * What the price of a flat to let is, cold or with the charges in it, and what the charges come to.
 *
 * The price is the Kaltmiete field of the ad form. Beside it the ad page lists the Nebenkosten, the
 * Heizkosten and the Warmmiete wherever the advertiser filled them in, and most do. Checked live on
 * 2026-12-21 against 30 rentals in Düsseldorf and Köln: the three add up to the Warmmiete on almost
 * every ad. Some private advertisers type the warm rent into the Kaltmiete field, which shows as a
 * Warmmiete equal to the price.
 *
 * The Warmmiete wins over the sum of the two charges where both are there and disagree, because it
 * is the figure the advertiser asks to be paid each month.
 *
 * @param {number|null|undefined} price The rent as the search result carried it.
 * @param {{warmRent: string|null, charges: string|null, heatingCosts: string|null}} figures As the
 *   attribute list shows them.
 * @returns {{chargesIncluded?: boolean, charges?: number}} Nothing where the page states neither a
 *   Warmmiete nor any charges (every sale), and nothing for a Warmmiete below the price, which is a
 *   slip of the advertiser's that no reading of the two can repair.
 */
function readRentBasis(price, { warmRent, charges, heatingCosts }) {
  if (price == null || !(price > 0)) return {};

  const roundCents = (value) => Math.round(value * 100) / 100;
  const parts = [extractNumber(charges), extractNumber(heatingCosts)].filter((value) => value != null && value >= 0);
  const stated = parts.length > 0 ? roundCents(parts.reduce((sum, value) => sum + value, 0)) : null;
  const warm = extractNumber(warmRent);

  if (warm != null) {
    if (warm > price) return { chargesIncluded: false, charges: roundCents(warm - price) };
    if (warm < price) return {};
    // The warm rent in the Kaltmiete field: what is cold of it is known as far as the charges are.
    return { chargesIncluded: true, ...(stated != null && stated > 0 && stated < price ? { charges: stated } : {}) };
  }
  // A cold rent with nothing but the charges beside it. A stated 0 says nothing a 0 could mean.
  return stated != null && stated > 0 ? { chargesIncluded: false, charges: stated } : {};
}

/**
 * Add what only the advert's own page carries to a listing: the street, the full text, the gallery,
 * the figures the search result's tag line left out, the swap attribute, and for a rental how its
 * price relates to the charges (see {@link readRentBasis}).
 *
 * Split out of {@link enrichListingFromDetails} so {@link fetchListingByUrl}, which has loaded the
 * page already, enriches the same way without asking the portal a second time.
 *
 * @param {ParsedListing} listing The listing as `normalize` produced it.
 * @param {string} html The advert's page.
 * @returns {ParsedListing}
 */
function mergeDetailPage(listing, html) {
  const {
    detailAddress,
    detailDescription,
    detailImages,
    detailSize,
    detailRooms,
    detailBuildYear,
    detailSwapOffer,
    detailCharges,
    detailHeatingCosts,
    detailWarmRent,
  } = extractDetailFromHtml(html);

  const description = detailDescription || listing.description;

  return {
    ...listing,
    ...readRentBasis(listing.price, {
      warmRent: detailWarmRent,
      charges: detailCharges,
      heatingCosts: detailHeatingCosts,
    }),
    address: detailAddress || listing.address,
    description,
    // Only fills what the tag line on the search result did not provide.
    size: listing.size ?? extractNumber(detailSize),
    rooms: listing.rooms ?? extractNumber(detailRooms),
    buildYear: normalizeBuildYear(detailBuildYear),
    // The attribute list has no energy class; sellers who state one write it into the ad text.
    energyClass: extractBuildingFacts(description).energyClass,
    images: detailImages,
    swapOffer: detailSwapOffer,
  };
}

async function enrichListingFromDetails(listing, browser) {
  const absoluteLink = toAbsoluteLink(listing.link);
  if (!absoluteLink) return listing;

  try {
    const html = await puppeteerExtractor(absoluteLink, null, { browser, name: 'kleinanzeigen_details' });
    if (!html) return { ...listing, link: absoluteLink };

    return mergeDetailPage({ ...listing, link: absoluteLink }, html);
  } catch (error) {
    logger.warn(`Could not fetch Kleinanzeigen detail page for listing '${listing.id}'.`, error?.message || error);
    return { ...listing, link: absoluteLink };
  }
}

async function fetchDetails(listing, browser) {
  return enrichListingFromDetails(listing, browser);
}

/**
 * Read one advert into a complete listing, for a listing the user adds by its URL.
 *
 * Builds the card {@link normalize} reads off a search result from the advert's own page, so the
 * hash (ad id and the price text, `195.000 €`, which the page's price heading spells the way the
 * card does) and the link come out exactly as a search run produces them. The rest is added the way
 * {@link fetchDetails} adds it.
 *
 * The link is the page's canonical one rather than the pasted one. It is the path the card's
 * `data-href` carries, while a shared link tends to bring tracking parameters along.
 *
 * @param {string} url The pasted URL.
 * @param {any} [browser] The browser to load the page in.
 * @returns {Promise<ParsedListing|null>} Null for a URL that names no advert, and for a page that is
 *   not the advert it names (a bot wall, a search).
 */
async function fetchListingByUrl(url, browser) {
  let path;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  const adId = AD_PATH.exec(path)?.[1];
  if (adId == null) return null;

  try {
    const html = await puppeteerExtractor(toAbsoluteLink(path), null, { browser, name: 'kleinanzeigen_details' });
    if (!html) return null;
    const $ = cheerio.load(html);

    const canonical = $('link[rel="canonical"]').attr('href');
    const canonicalPath = canonical ? new URL(canonical, metaInformation.baseUrl).pathname : null;
    if (canonicalPath == null || AD_PATH.exec(canonicalPath)?.[1] !== adId) return null;

    // The heading also holds "Reserviert • " and "Gelöscht • ", hidden while the ad is live, which
    // the card's title never shows.
    const heading = $('#viewad-title').first().clone();
    heading.find('.pvap-reserved-title').remove();
    const title = cleanText(heading.text());
    if (!title) return null;

    const listing = normalize({
      id: adId,
      // Through the same modifiers the card's price goes through, because the hash is taken over
      // the text and not the figure.
      price: extractField($.root(), '#viewad-price | removeNewline | trim'),
      title,
      link: canonicalPath,
      image: $('meta[property="og:image"]').attr('content') ?? null,
    });
    return mergeDetailPage(listing, html);
  } catch (error) {
    logger.warn(`Could not read Kleinanzeigen advert '${adId}'.`, error?.message || error);
    return null;
  }
}

/**
 * Reads living space and room count out of a search result's tag line.
 *
 * The line usually reads `89 m² · 2 Zi.`, but the separator is not always there - when the tags
 * come as individual `<span>`s the extracted text collapses to `89 m²2 Zi.`. Splitting on the
 * middle dot then produced a single part matching both units, and the room count came out as the
 * living space. Matching each figure by its unit copes with either shape.
 *
 * @param {string|undefined|null} tags
 * @returns {{size: string|null, rooms: string|null}}
 */
function readTags(tags) {
  const text = tags || '';

  return {
    size: /([\d.,]+)\s*m²/.exec(text)?.[1] ?? null,
    rooms: /([\d.,]+)\s*Zi/i.exec(text)?.[1] ?? null,
  };
}

/**
 * @param {any} o
 * @returns {ParsedListing}
 */
function normalize(o) {
  const { size, rooms } = readTags(o.tags);
  const id = buildHash(o.id, o.price);

  return {
    id,
    title: o.title,
    link: toAbsoluteLink(o.link) || o.link,
    price: extractNumber(o.price),
    size: extractNumber(size),
    rooms: extractNumber(rooms),
    address: o.address,
    description: o.description,
    image: o.image,
    seller: o.seller ?? null,
  };
}

/**
 * Whether a listing passes the job's blacklist and district list.
 *
 * Besides title and description, the blacklist sees the name of the business account that placed
 * the ad, as the search result shows it next to the company logo. A mass advertiser such as a prefab
 * house company tends to keep its name out of the ad text, so `allkauf` drops "allkauf haus GmbH - Ost"
 * and every other branch without a detail fetch. Private sellers and business accounts without a
 * profile show no name, and their ads are left to title and text.
 *
 * The blacklist also sees the ad's `Tauschangebot` when it reads
 * `Nur Tausch`, so `nur tausch` (or `tausch`) drops swap-only flats whose text never says so. The
 * attribute comes from the detail page, which means it takes effect in the re-check after the
 * details, with provider details on for Kleinanzeigen and the blacklist applied to them
 * (`blacklist_filter_on_provider_details`). The portal's own filter, `wohnung_mieten.swap_s:nein`,
 * is no substitute: it keeps only ads that say `Kein Tausch` and drops every rental that leaves the
 * attribute out.
 *
 * `Kein Tausch` is never checked. It marks an ordinary rental, and a `tausch` term would drop exactly
 * the ads it is meant to keep.
 *
 * @param {ParsedListing} o
 * @param {string[]} appliedBlackList Terms the job wants filtered out.
 * @param {string[]} appliedBlacklistedDistricts Districts the job wants filtered out.
 * @returns {boolean}
 */
function applyBlacklist(o, appliedBlackList, appliedBlacklistedDistricts) {
  const titleNotBlacklisted = !isOneOf(o.title, appliedBlackList);
  const descNotBlacklisted = !isOneOf(o.description, appliedBlackList);
  const sellerNotBlacklisted = !isOneOf(o.seller, appliedBlackList);
  const swapNotBlacklisted = o.swapOffer !== SWAP_ONLY || !isOneOf(o.swapOffer, appliedBlackList);
  const isBlacklistedDistrict =
    appliedBlacklistedDistricts.length === 0 ? false : isOneOf(o.description, appliedBlacklistedDistricts);
  return (
    o.title != null &&
    !isBlacklistedDistrict &&
    titleNotBlacklisted &&
    descNotBlacklisted &&
    sellerNotBlacklisted &&
    swapNotBlacklisted
  );
}

/**
 * Kleinanzeigen keeps its price filter in the path, not the query string:
 * `/s-immobilien/duesseldorf/anzeige:angebote/preis:500:1000/wohnung/k0c195l2068r5`.
 *
 * The one-sided forms (`preis:500:` and `preis::1000`) follow the same segment shape, which is why
 * both halves are optional here. An unrecognised spelling falls through to "no range" rather than
 * to half a range, so a filter this misses costs an unreported band and never a wrong one.
 *
 * @param {string} url The job's search url.
 * @returns {{min: string|null, max: string|null}}
 */
function parsePriceRange(url) {
  const match = /(?:^|\/)preis:([^:/]*):([^:/]*)(?:\/|$)/.exec(new URL(url).pathname);
  return match == null ? { min: null, max: null } : { min: match[1], max: match[2] };
}

/** A `seite:N` path segment, the page of a search. */
const PAGE_SEGMENT = /^seite:\d+$/;

/**
 * Result page N of a search: a `seite:N` segment ahead of the search's keyword and code,
 * `/s-immobilien/duesseldorf/anzeige:angebote/seite:2/wohnung/k0c195l2068r5`. A search without a
 * keyword ends in its code alone, `/s-wohnung-mieten/berlin/seite:2/c203l3331`. Page 1 has none.
 *
 * @param {string} url
 * @param {number} page
 * @returns {string}
 */
function pageUrl(url, page) {
  const next = new URL(url);
  const segments = next.pathname.split('/').filter((segment) => segment !== '');
  const kept = segments.filter((segment) => !PAGE_SEGMENT.test(segment));
  if (page <= 1 && kept.length === segments.length) return url;
  if (page > 1) {
    // `k0` opens the code of a search with a keyword, and the keyword is the segment before it.
    const at = /^k0/.test(kept.at(-1) ?? '') && kept.length > 2 ? kept.length - 2 : kept.length - 1;
    kept.splice(at, 0, `seite:${page}`);
  }
  next.pathname = `/${kept.join('/')}`;
  return next.toString();
}

/**
 * Whether an ad is still online.
 *
 * Kleinanzeigen has no 404 for a deleted ad. It answers 301 with a search for the ad's category, near
 * the ad's place or without one. An ad that is online but has changed category or place since it was
 * stored answers 301 as well, with its own new address, so the target decides. Any other target (a
 * login, a bot check) says nothing about the ad. Checked live on 2026-12-22.
 *
 * @param {string} link
 * @returns {Promise<number>} See {@link checkIfListingIsActive}.
 */
function activityProbe(link) {
  return checkIfListingIsActive(link, null, (target) => {
    const source = new URL(link);
    if (target.host !== source.host) return -1;
    if (SEARCH_PATH.test(target.pathname)) return 0;
    const adId = AD_PATH.exec(target.pathname)?.[1];
    return adId != null && adId === AD_PATH.exec(source.pathname)?.[1] ? 1 : -1;
  });
}

/** @type {ProviderConfig} */
const config = {
  requiredFieldNames: ['id', 'link', 'title', 'price', 'size', 'rooms', 'address', 'image', 'description'],
  url: null,
  crawlContainer: '#srchrslt-adtable article[data-adid]',
  // "Neueste" in the sort dropdown, the field name of the site's own search form. The default is
  // "Empfohlen" (`RECOMMENDED`) now. The site spells the choice as a `sortierung:neuste` path
  // segment, but the query parameter is read too, wins over a `sortierung:` segment in a pasted
  // url, and stays on every `seite:N` page. Checked live on 2026-11-22.
  sortByDateParam: 'sortingField=SORTING_DATE',
  pageUrl,
  priceRangeParams: { parse: parsePriceRange },
  waitForSelector: 'body',
  crawlFields: {
    id: '@data-adid',
    price: 'p.text-secondary | removeNewline | trim',
    tags: 'p.font-strong.text-onSurfaceSubdued | removeNewline | trim',
    title: 'h3 | removeNewline | trim',
    link: '@data-href',
    description: 'p.text-bodyRegular | removeNewline | trim',
    address: 'div.text-onSurfaceNonessential > span:first-of-type | trim | removeNewline',
    image: '[data-image-container] img@src',
    // The company name beside the logo on an ad by a business account. Private sellers have none.
    seller: 'span.text-bodyRegularStrong | removeNewline | trim',
  },
  fetchDetails,
  fetchListingByUrl,
  normalize: normalize,
  activityProbe,
  priceTracking: {
    /**
     * Microdata rather than the rendered price: `content` is machine-readable, while the visible
     * node carries the currency and, for some categories, a "VB" suffix. Kleinanzeigen publishes
     * exactly one price per ad, so there is no Kalt/Warm ambiguity to get wrong here: the Warmmiete
     * of a rental is an entry in the attribute list, never this price.
     *
     * Read through {@link sanitize} rather than the generic selector path, because the attribute is
     * English-decimal ("1600.00") and the German-format parser behind that path would read it as
     * 160000.
     *
     * @param {string} html
     * @returns {number|null}
     */
    extract: (html) => sanitize(cheerio.load(html)('[itemprop="price"]').attr('content')),
  },
};
export const metaInformation = {
  countries: ['de'],
  name: 'Kleinanzeigen',
  baseUrl: 'https://www.kleinanzeigen.de/',
  id: 'kleinanzeigen',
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
 * @param {string[]} [blacklistedDistricts] Districts to filter listings out by.
 * @returns {ProviderConfig} A configuration usable by a single pipeline run.
 */
export const createConfig = (sourceConfig, blacklist = [], blacklistedDistricts = []) => ({
  ...config,
  enabled: sourceConfig.enabled,
  url: sourceConfig.url,
  filter: (listing) => applyBlacklist(listing, blacklist ?? [], blacklistedDistricts ?? []),
});
export { config };
