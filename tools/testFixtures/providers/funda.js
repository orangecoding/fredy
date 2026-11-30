/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * Funda's fixtures: the result page and the detail page of its first advert, each reduced to the one
 * thing the provider reads, the Nuxt payload. The rest of either page is hundreds of kilobytes of
 * markup and scripts nothing looks at.
 */

/**
 * A recorded page around one Nuxt payload.
 *
 * @param {string} url
 * @param {string} payload
 * @returns {string}
 */
function page(url, payload) {
  return `<!doctype html>\n<!-- Recorded from ${url}; reduced to the Nuxt payload. -->\n<html><head><title>Funda</title></head><body>${payload}</body></html>\n`;
}

/**
 * @param {{runConfig: any, launchBrowser: Function, closeBrowser: Function, puppeteerExtractor: Function,
 *   writeFixture: (name: string, content: string) => Promise<void>, log: (line: string) => void}} tools
 * @returns {Promise<void>}
 */
export async function record({ runConfig, launchBrowser, closeBrowser, puppeteerExtractor, writeFixture, log }) {
  const { readSearchState, normalize } = await import('../../../lib/provider/funda.js');
  const { nuxtPayloadScript } = await import('../../../lib/utils/nuxtPayload.js');
  const browser = await launchBrowser(runConfig.url, {});
  try {
    const html = await puppeteerExtractor(runConfig.url, null, { browser, name: 'fixtures' });
    const payload = nuxtPayloadScript(html);
    if (payload == null) {
      log('Failed to record funda: the page carried no Nuxt payload.');
      return;
    }
    await writeFixture('funda.html', page(runConfig.url, payload));

    // The first advert's page. Any detail url is answered with it offline; the provider only reads
    // the description of the advert the url names, so the others keep their card text.
    const link = (readSearchState(html)?.listings ?? []).map(normalize).find((listing) => listing.link)?.link;
    if (link == null) {
      log('Could not find an advert on the funda result page.');
      return;
    }
    const detail = nuxtPayloadScript(await puppeteerExtractor(link, null, { browser, name: 'fixtures' }));
    if (detail == null) {
      log('Failed to record the funda detail page: it carried no Nuxt payload.');
      return;
    }
    await writeFixture('funda_detail.html', page(link, detail));
  } finally {
    await closeBrowser(browser);
  }
}

/**
 * @param {URL} url
 * @param {symbol} emptyPage
 * @returns {string|symbol|undefined}
 */
export function route(url, emptyPage) {
  if (url.pathname.includes('/detail/')) return 'funda_detail.html';
  if (url.pathname.startsWith('/zoeken/')) {
    // One result page is recorded; a later one is past its end.
    return Number(url.searchParams.get('search_result') ?? 1) > 1 ? emptyPage : 'funda.html';
  }
  return undefined;
}
