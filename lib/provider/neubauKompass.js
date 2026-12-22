/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { isOneOf, buildHash } from '../utils.js';
import { probePageInBrowser } from '../services/extractor/browserPageProbe.js';
import { extractNumber } from '../utils/extract-number.js';
import { queryPageUrl } from '../utils/pageUrl.js';
/** @import { ParsedListing } from '../types/listing.js' */
/** @import { ProviderConfig } from '../types/providerConfig.js' */

function nullOrEmpty(val) {
  return val == null || val.length === 0;
}

/**
 * @param {any} o
 * @returns {ParsedListing}
 */
function normalize(o) {
  const link = nullOrEmpty(o.link)
    ? 'NO LINK'
    : `https://www.neubaukompass.de${o.link.substring(o.link.indexOf('/neubau'))}`;
  const id = buildHash(o.link, o.price);
  return {
    id,
    link,
    title: o.title || '',
    price: extractNumber(o.price),
    size: extractNumber(o.size),
    rooms: extractNumber(o.rooms),
    address: o.address,
    image: o.image,
    description: o.description,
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
 * Whether a project is still online. A removed one answers 410, a renamed one redirects to its new
 * address, which ends in the same id. Asked in a browser, because node gets a 403 for either. Checked
 * live on 2026-12-22.
 *
 * @param {string} link
 * @param {any} browser The alive-checker's browser.
 * @returns {Promise<number>} See {@link probePageInBrowser}.
 */
function browserActivityProbe(link, browser) {
  return probePageInBrowser(link, browser, {
    isAdvert: (finalUrl, requested) => finalUrl.pathname.split('/').at(-1) === requested.pathname.split('/').at(-1),
  });
}

/** @type {ProviderConfig} */
const config = {
  requiredFieldNames: ['id', 'link', 'title', 'price', 'size', 'rooms', 'address', 'image', 'description'],
  url: null,
  crawlContainer: '.nbk-project-card',
  sortByDateParam: 'sort=firstactivation',
  // `pagenumber=N`, the query parameter the search component maps its page to; it survives the
  // portal's redirect of the search url. A page past the last one shows no cards. Checked live on
  // 2026-11-22.
  pageUrl: queryPageUrl('pagenumber'),
  // ?priceMinimum=500&priceMaximum=1000 - spelled out, unlike everyone else's Min/Max.
  priceRangeParams: { min: 'priceMinimum', max: 'priceMaximum' },
  // the extractor returns the inner html of this element, so it has to wrap all project cards
  waitForSelector: 'div[data-live-name-value="SearchFilter"]',
  // The facts are a <dl> of dt label + dd value. Read by label, so a card that leaves one out
  // cannot shift the next value into its place.
  crawlFields: {
    id: 'a@href',
    title: 'a@title | removeNewline | trim',
    link: 'a@href',
    address: '.nbk-project-card__description | removeNewline | trim',
    price: 'dt:contains("Preis") + dd | removeNewline | trim',
    size: 'dt:contains("Wohnfläche") + dd | removeNewline | trim',
    rooms: 'dt:contains("Zimmer") + dd | removeNewline | trim',
    image: '.nbk-project-card__media img@src',
  },
  normalize: normalize,
  browserActivityProbe,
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
  name: 'Neubau Kompass',
  baseUrl: 'https://www.neubaukompass.de/',
  id: 'neubauKompass',
};
export { config };
