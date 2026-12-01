/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * Pararius's fixtures: the result page and the detail page of its first advert.
 */

/**
 * A Pararius page without its scripts, stylesheets, inline icons, `srcset`s and analytics
 * attributes, which make up most of its megabyte and none of what the provider reads. The JSON-LD
 * blocks stay, since the detail page's description falls back to one of them.
 *
 * @param {string} html
 * @returns {string}
 */
export function trimPage(html) {
  return html
    .replace(/<script\b(?![^>]*application\/ld\+json)[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '')
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, '')
    .replace(/<source\b[^>]*>/gi, '')
    .replace(/\s(?:srcset|data-analytics)="[^"]*"/gi, '');
}

/**
 * @param {{runConfig: any, launchBrowser: Function, closeBrowser: Function, puppeteerExtractor: Function,
 *   writeFixture: (name: string, content: string) => Promise<void>, log: (line: string) => void}} tools
 * @returns {Promise<void>}
 */
export async function record({ runConfig, launchBrowser, closeBrowser, puppeteerExtractor, writeFixture, log }) {
  const { parseSearchPage, normalize } = await import('../../../lib/provider/pararius.js');
  const browser = await launchBrowser(runConfig.url, {});
  try {
    const html = await puppeteerExtractor(runConfig.url, null, { browser, name: 'fixtures' });
    const cards = parseSearchPage(html);
    if (!cards?.length) {
      log('Failed to record pararius: the page carried no result cards.');
      return;
    }
    await writeFixture('pararius.html', trimPage(html));

    // The first advert's page, which offline answers every detail url.
    const relative = cards.map(normalize).find((listing) => listing.link)?.link;
    if (relative == null) {
      log('Could not find an advert on the pararius result page.');
      return;
    }
    const link = new URL(relative, runConfig.url).href;
    const detail = await puppeteerExtractor(link, null, { browser, name: 'fixtures' });
    if (!detail?.includes('listing-detail-description')) {
      log('Failed to record the pararius detail page: it carried no description.');
      return;
    }
    await writeFixture('pararius_detail.html', trimPage(detail));
  } finally {
    await closeBrowser(browser);
  }
}

/** A result page's trailing page segment: `/page-2`. */
const PAGE_SEGMENT = /\/page-(\d+)\/?$/;

/**
 * @param {URL} url
 * @param {symbol} emptyPage
 * @returns {string|symbol|undefined}
 */
export function route(url, emptyPage) {
  // A search reads `/huurwoningen/<city>…` (or `/apartments/<city>…` in English), an advert
  // `/<kind>-te-huur/<city>/<id>/<street>`.
  if (/^\/(huurwoningen|apartments)\//.test(url.pathname)) {
    const page = Number(url.pathname.match(PAGE_SEGMENT)?.[1] ?? 1);
    return page > 1 ? emptyPage : 'pararius.html';
  }
  return 'pararius_detail.html';
}
