/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, expect, it, vi } from 'vitest';
import { probePageInBrowser } from '../../../lib/services/extractor/browserPageProbe.js';

/**
 * A browser whose one page answers `status` and ends up on `finalUrl`.
 *
 * @param {{status?: number, finalUrl?: string, title?: string, throws?: boolean}} answer
 */
function browserAnswering({ status = 200, finalUrl, title = 'Advert', throws = false }) {
  const page = {
    goto: vi.fn(async (url) => {
      if (throws) throw new Error('Navigation timeout');
      page.current = finalUrl ?? url;
      return { status: () => status };
    }),
    url: () => page.current,
    title: async () => title,
    close: vi.fn(async () => {}),
  };
  return { browser: { newPage: async () => page }, page };
}

const LINK = 'https://www.pararius.nl/appartement-te-huur/amsterdam/f43ce589/solitudolaan';
const samePath = (finalUrl, requested) => finalUrl.pathname === requested.pathname;

describe('services/extractor/browserPageProbe', () => {
  it('answers online when the browser stays on the advert', async () => {
    const { browser, page } = browserAnswering({});
    expect(await probePageInBrowser(LINK, browser, { isAdvert: samePath })).toBe(1);
    expect(page.close).toHaveBeenCalled();
  });

  it('answers gone for a 404 or a 410', async () => {
    expect(await probePageInBrowser(LINK, browserAnswering({ status: 404 }).browser, { isAdvert: samePath })).toBe(0);
    expect(await probePageInBrowser(LINK, browserAnswering({ status: 410 }).browser, { isAdvert: samePath })).toBe(0);
  });

  it('answers gone when the portal redirects the advert to a search', async () => {
    const { browser } = browserAnswering({ finalUrl: 'https://www.pararius.nl/huurwoningen/amsterdam' });
    expect(await probePageInBrowser(LINK, browser, { isAdvert: samePath })).toBe(0);
  });

  it('answers "no answer" for a wall, whether it comes as a 403 or as a 200', async () => {
    expect(await probePageInBrowser(LINK, browserAnswering({ status: 403 }).browser, { isAdvert: samePath })).toBe(-1);
    const wall = browserAnswering({ title: 'Je bent bijna op de pagina die je zoekt [funda]' }).browser;
    expect(await probePageInBrowser(LINK, wall, { isAdvert: samePath, isWall: (t) => /bijna/.test(t) })).toBe(-1);
  });

  it('answers "no answer" when the navigation fails, and still closes the page', async () => {
    const { browser, page } = browserAnswering({ throws: true });
    expect(await probePageInBrowser(LINK, browser, { isAdvert: samePath })).toBe(-1);
    expect(page.close).toHaveBeenCalled();
  });

  it('answers "no answer" without a browser or a usable link', async () => {
    expect(await probePageInBrowser(LINK, null, { isAdvert: samePath })).toBe(-1);
    expect(await probePageInBrowser('not a url', browserAnswering({}).browser, { isAdvert: samePath })).toBe(-1);
  });
});
