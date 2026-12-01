/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * "Is this advert still online?", asked through the browser, for portals that answer node with a
 * bot wall whatever the advert's state.
 *
 * The plain probe (`listingActiveTester.js`) reads the status code. Behind a wall that is useless in
 * both directions: Funda serves its challenge page with a 200, which reads as "online" forever, and
 * Pararius answers 403, which reads as "no answer" forever. A page in the alive-checker's browser
 * gets past both, and then the portal's own answer can be read again.
 */

/**
 * @typedef {Object} BrowserPageProbeOptions
 * @property {(finalUrl: URL, requested: URL) => boolean} isAdvert Whether the page the browser ended
 *   up on, after any redirect, is still the advert. A portal that redirects a removed advert to a
 *   search page answers false for that page.
 * @property {(title: string) => boolean} [isWall] Whether the page title is the portal's bot wall
 *   rather than its own page. A wall served with a 200 on the advert's own url would otherwise read
 *   as "online".
 * @property {number} [timeoutMs] Navigation timeout. Defaults to 45 seconds.
 */

/**
 * Navigate to a stored advert's link and say whether it is still online.
 *
 * @param {string} link The advert's link as stored.
 * @param {any} browser The alive-checker's browser.
 * @param {BrowserPageProbeOptions} options
 * @returns {Promise<number>} 1 when online, 0 when gone, -1 when the answer could not be obtained.
 */
export async function probePageInBrowser(link, browser, { isAdvert, isWall = () => false, timeoutMs = 45_000 }) {
  if (browser == null || typeof link !== 'string') return -1;
  let requested;
  try {
    requested = new URL(link);
  } catch {
    return -1;
  }

  let page;
  try {
    page = await browser.newPage();
    const response = await page.goto(link, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    const status = response?.status?.() ?? 0;
    if (status === 404 || status === 410) return 0;
    if (status < 200 || status >= 300) return -1;
    if (isWall(String((await page.title()) ?? ''))) return -1;
    return isAdvert(new URL(page.url()), requested) ? 1 : 0;
  } catch {
    return -1;
  } finally {
    try {
      await page?.close();
    } catch {
      // ignore - the browser is closed by the alive-checker either way
    }
  }
}
