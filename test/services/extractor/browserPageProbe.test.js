/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, expect, it, vi } from 'vitest';
import { probePageInBrowser } from '../../../lib/services/extractor/browserPageProbe.js';
import { PROBE_RATE_LIMITED } from '../../../lib/services/listings/activeProbeBackoff.js';

/**
 * A browser whose one page answers `status` and ends up on `finalUrl`.
 *
 * @param {{status?: number, finalUrl?: string, title?: string, html?: string, throws?: boolean}} answer
 */
function browserAnswering({ status = 200, finalUrl, title = 'Advert', html = '', throws = false }) {
  const page = {
    goto: vi.fn(async (url) => {
      if (throws) throw new Error('Navigation timeout');
      page.current = finalUrl ?? url;
      return { status: () => status };
    }),
    url: () => page.current,
    title: async () => title,
    content: vi.fn(async () => html),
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

  it('answers gone when the page itself says so', async () => {
    const isGone = ({ title, html }) => title.startsWith('Verkauft') || html.includes('wurde archiviert');
    const probe = (answer) =>
      probePageInBrowser(LINK, browserAnswering(answer).browser, { isAdvert: samePath, isGone });

    expect(await probe({ title: 'Verkauft: Wohnung' })).toBe(0);
    expect(await probe({ html: '<p>Die Immobilie wurde archiviert</p>' })).toBe(0);
    expect(await probe({ html: '<p>Schöne Wohnung</p>' })).toBe(1);
  });

  it('reports a 429 as a rate limit, so the host is left alone for the run', async () => {
    const { browser } = browserAnswering({ status: 429 });
    expect(await probePageInBrowser(LINK, browser, { isAdvert: samePath })).toBe(PROBE_RATE_LIMITED);
  });

  // The wall is about the session, not the advert. As a failed check it took live listings offline
  // after ten runs, and the checker kept loading pages from a portal that had already refused it.
  it('reports a bot wall like a rate limit, so it never counts as a failed check', async () => {
    const wall = browserAnswering({ title: 'Je bent bijna op de pagina die je zoekt [funda]' }).browser;
    expect(await probePageInBrowser(LINK, wall, { isAdvert: samePath, isWall: (t) => /bijna/.test(t) })).toBe(
      PROBE_RATE_LIMITED,
    );
  });

  it('answers "no answer" for a 403', async () => {
    expect(await probePageInBrowser(LINK, browserAnswering({ status: 403 }).browser, { isAdvert: samePath })).toBe(-1);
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
