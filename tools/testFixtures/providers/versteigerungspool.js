/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * Versteigerungspool fixtures: a court result page and one of its auction detail pages, fetched
 * over plain HTTP exactly as a search run requests them.
 */

/**
 * @param {{runConfig: any, writeFixture: (name: string, content: string) => Promise<void>,
 *   log: (line: string) => void}} tools
 * @returns {Promise<void>}
 */
export async function record({ runConfig, writeFixture, log }) {
  const { fetchPage, parseDetailPage, parseSearchPage } = await import('../../../lib/provider/versteigerungspool.js');
  const page = await fetchPage(runConfig.url);
  const auctions = page.ok ? parseSearchPage(page.html) : null;
  if (!page.ok || !auctions?.length) {
    log(`Failed to record versteigerungspool: ${page.status} ${page.statusText}`);
    return;
  }
  await writeFixture('versteigerungspool.html', page.html);

  const firstLink = auctions[0].link;
  if (!firstLink) return;
  const detailUrl = new URL(firstLink, runConfig.url).href;
  const detail = await fetchPage(detailUrl);
  if (!detail.ok || !parseDetailPage(detail.html)) {
    log(`Failed to record versteigerungspool detail: ${detail.status} ${detail.statusText}`);
    return;
  }
  await writeFixture('versteigerungspool_detail.html', detail.html);
}

/**
 * @param {URL} url
 * @param {symbol} emptyPage
 * @returns {string|symbol|undefined}
 */
export function route(url, emptyPage) {
  if (url.pathname.startsWith('/zwangsversteigerungen/')) return 'versteigerungspool_detail.html';
  if (url.pathname.startsWith('/amtsgerichte/') || url.pathname.startsWith('/suche/')) {
    return Number(url.searchParams.get('page') ?? 1) > 1 ? emptyPage : 'versteigerungspool.html';
  }
  return undefined;
}
