/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import LZString from 'lz-string';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../lib/services/logger.js', () => ({
  default: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() },
}));
vi.mock('../../../lib/services/immowelt/immoweltBff.js', () => ({
  fetchResultPageHtml: vi.fn(),
  searchClassifieds: vi.fn(async () => [{ id: 'from-bff' }]),
  fetchExposeHtml: vi.fn(async () => null),
  probeExpose: vi.fn(async () => -1),
}));

const { fetchResultPageHtml, searchClassifieds } = await import('../../../lib/services/immowelt/immoweltBff.js');
const { default: logger } = await import('../../../lib/services/logger.js');
const immowelt = await import('../../../lib/provider/immowelt.js');
const seloger = await import('../../../lib/provider/seloger.js');

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../testFixtures');
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

const BROWSER = {};

/**
 * The two portals, each with its recorded result page and a search url on page 2. Their pages hand
 * the cards over in different builds (immowelt packs them, SeLoger does not), which is why both are
 * run through every case.
 */
const PORTALS = [
  {
    name: 'immowelt',
    provider: immowelt,
    host: 'immowelt.de',
    recorded: fixture('immowelt_serp.html'),
    searchUrl:
      'https://www.immowelt.de/classified-search?distributionTypes=Rent&estateTypes=Apartment&locations=AD08DE6345&order=DateDesc&page=2',
    stateKey: 'classified-serp-init-data',
    pack: (props) => LZString.compressToBase64(JSON.stringify({ pageProps: props })),
  },
  {
    name: 'seloger',
    provider: seloger,
    host: 'seloger.com',
    recorded: fixture('seloger_serp.html'),
    searchUrl:
      'https://www.seloger.com/classified-search?distributionTypes=Rent&estateTypes=Apartment&locations=AD08FR31096&order=DateDesc&page=2',
    stateKey: 'classified-serp-data',
    pack: (props) => props,
  },
];

/**
 * A result page carrying the given search props, packed the way the portal packs them.
 *
 * @param {(typeof PORTALS)[number]} portal
 * @param {object} props
 * @returns {string}
 */
function resultPage(portal, props) {
  const state = { data: { [portal.stateKey]: portal.pack(props) } };
  return `<script id="__UFRN_FETCHER__">window["__UFRN_FETCHER__"]=JSON.parse(${JSON.stringify(
    JSON.stringify(state),
  )});</script>`;
}

describe.each(PORTALS)('#$name search', (portal) => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reads the listings off the result page and leaves the BFF alone', async () => {
    fetchResultPageHtml.mockResolvedValue(portal.recorded);

    const classifieds = await portal.provider.config.getListings(portal.searchUrl, BROWSER);

    expect(classifieds).toHaveLength(30);
    expect(fetchResultPageHtml).toHaveBeenCalledWith(
      BROWSER,
      portal.searchUrl,
      expect.objectContaining({ host: portal.host }),
    );
    expect(searchClassifieds).not.toHaveBeenCalled();
  });

  // Page N has to mean the same 30 cards on both paths, or a walk whose second page falls back would
  // skip cards 31 to 100.
  it('asks the BFF for the same page of 30 when the result page carries nothing readable', async () => {
    fetchResultPageHtml.mockResolvedValue(null);

    expect(await portal.provider.config.getListings(portal.searchUrl, BROWSER)).toEqual([{ id: 'from-bff' }]);

    const [, request, site] = searchClassifieds.mock.calls[0];
    expect(request.paging).toEqual({ page: 2, size: 30, order: 'DateDesc' });
    expect(site.host).toBe(portal.host);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining(`${portal.host} result page carried no listings Fredy can read; asking the search api`),
    );
  });

  it('falls back to the BFF for a search the platform says failed', async () => {
    fetchResultPageHtml.mockResolvedValue(resultPage(portal, { apiError: true, classifieds: [], classifiedsData: {} }));

    expect(await portal.provider.config.getListings(portal.searchUrl, BROWSER)).toEqual([{ id: 'from-bff' }]);
  });

  // A search without hits is an answer, not a failure: asking the BFF would only collect a 403.
  it('keeps a result page without hits as an empty search, without asking the BFF', async () => {
    fetchResultPageHtml.mockResolvedValue(resultPage(portal, { classifieds: [], classifiedsData: {} }));

    expect(await portal.provider.config.getListings(portal.searchUrl, BROWSER)).toEqual([]);
    expect(searchClassifieds).not.toHaveBeenCalled();
  });
});

describe('#seloger search refusals', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // A landing page is refused before anything is navigated to: its search sits in the path, and the
  // page would only be another scored navigation for a search Fredy cannot read anyway.
  it('refuses a landing page without opening it', async () => {
    await expect(
      seloger.config.getListings('https://www.seloger.com/recherche/location/appartement/france/ad02fr1', BROWSER),
    ).rejects.toThrow(/landing pages/);

    expect(fetchResultPageHtml).not.toHaveBeenCalled();
    expect(searchClassifieds).not.toHaveBeenCalled();
  });
});
