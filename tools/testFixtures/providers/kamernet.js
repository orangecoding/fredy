/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * Kamernet's fixture: its result page, requested over plain HTTP exactly as a search run requests it.
 */

/**
 * @param {{runConfig: any, writeFixture: (name: string, content: string) => Promise<void>,
 *   log: (line: string) => void}} tools
 * @returns {Promise<void>}
 */
export async function record({ runConfig, writeFixture, log }) {
  const { fetchSearchPage, parseSearchPage } = await import('../../../lib/provider/kamernet.js');
  const page = await fetchSearchPage(runConfig.url);
  if (!page.ok || !parseSearchPage(page.html)?.length) {
    log(`Failed to record kamernet: ${page.status} ${page.statusText}`);
    return;
  }
  await writeFixture('kamernet.html', page.html);
}

/**
 * @param {URL} url
 * @param {symbol} emptyPage
 * @returns {string|symbol|undefined}
 */
export function route(url, emptyPage) {
  if (!url.pathname.startsWith('/huren/')) return undefined;
  // One result page is recorded; a later one is past its end.
  return Number(url.searchParams.get('pageNo') ?? 1) > 1 ? emptyPage : 'kamernet.html';
}
