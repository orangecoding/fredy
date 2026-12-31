/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { readFile } from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { EMPTY_PAGE, routeFixture } from '../tools/testFixtures/providers/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(__dirname, 'testFixtures');

const testProviderConfig = JSON.parse(
  await readFile(new URL('./provider/testProvider.json', import.meta.url), 'utf-8'),
);

// hostname → providerName, built from testProvider.json
const hostnameToProvider = {};
// providerName → list page pathname (for distinguishing list vs detail URLs)
const providerListPath = {};
// map search pathname per provider, for the portals that answer a map search with a page of their
// own. That page carries a different payload, so it needs a fixture of its own as well.
const providerMapPath = {};

for (const [name, cfg] of Object.entries(testProviderConfig)) {
  if (!cfg.url) continue;
  try {
    const parsed = new URL(cfg.url);
    hostnameToProvider[parsed.hostname] = name;
    providerListPath[name] = parsed.pathname;
  } catch {
    // skip malformed URLs
  }
  if (!cfg.mapSearchUrl) continue;
  try {
    providerMapPath[name] = new URL(cfg.mapSearchUrl).pathname;
  } catch {
    // skip malformed URLs
  }
}

/**
 * idealista is three national sites in one provider, and each of them is a recording of its own:
 * the Italian search page under the provider's plain name, the Spanish one beside it. Portugal has
 * no recording and reads the Spanish page - the markup of a card is identical on all three, and
 * what a fixture pins is the markup.
 */
const IDEALISTA_PAGES = {
  'www.idealista.it': 'idealista.html',
  'www.idealista.com': 'idealista_es.html',
  'www.idealista.pt': 'idealista_es.html',
};

/**
 * ImmoScout's two national sites are answered by one mobile API, so each needs a recording of its
 * own under the same host. Keyed by the country their geocodes name.
 */
const IMMOSCOUT_LIST_FIXTURES = { de: 'immoscout_list.json', at: 'immoscoutAt_list.json' };

/** The exposé counterpart of {@link IMMOSCOUT_LIST_FIXTURES}. */
const IMMOSCOUT_DETAIL_FIXTURES = { de: 'immoscout_detail.json', at: 'immoscoutAt_detail.json' };

/**
 * Which national site a mobile API search URL belongs to.
 *
 * @param {string} urlStr A mobile API `search/list` URL.
 * @returns {'de'|'at'}
 */
function immoscoutCountryOf(urlStr) {
  const geocodes = new URL(urlStr).searchParams.get('geocodes') ?? '';
  return geocodes === '/at' || geocodes.startsWith('/at/') ? 'at' : 'de';
}

/**
 * The exposé ids a recorded search result holds.
 *
 * @param {any} listFixture A parsed `search/list` recording, or null when there is none.
 * @returns {Set<string>}
 */
function exposeIdsOf(listFixture) {
  return new Set(
    (listFixture?.resultListItems ?? [])
      .filter((item) => item?.type === 'EXPOSE_RESULT')
      .map((item) => String(item?.item?.id))
      .filter((id) => id !== 'undefined'),
  );
}

async function tryReadFile(filepath) {
  try {
    return await readFile(filepath, 'utf-8');
  } catch {
    return null;
  }
}

function withRealEstateType(data, realEstateType) {
  if (!realEstateType?.length || !Array.isArray(data?.resultListItems)) {
    return data;
  }

  const cloned = typeof structuredClone === 'function' ? structuredClone(data) : JSON.parse(JSON.stringify(data));
  for (const item of cloned.resultListItems) {
    if (item?.type === 'EXPOSE_RESULT' && item?.item) {
      item.item.realEstateType = realEstateType;
    }
  }
  return cloned;
}

/**
 * Providers name their extractor runs `<provider>_details…` when they load a detail page. That
 * name is the only hint available for aggregators whose exposes live on a partner domain, so it
 * resolves the provider when the hostname alone cannot.
 *
 * @param {{name?: string}} [options] options the provider passed to the extractor
 * @returns {string|null} the provider name or null if the run was not a detail run
 */
function providerFromExtractorName(options) {
  const match = /^([A-Za-z0-9]+)_details?/.exec(options?.name ?? '');
  return match != null && testProviderConfig[match[1]] != null ? match[1] : null;
}

/**
 * The recording a provider's fixture module routes a url to (see
 * `tools/testFixtures/providers/index.js`): the file's content, an empty page for a page past the
 * end of the recording, or undefined for a provider without a module.
 *
 * @param {string|undefined} providerName The provider the url's host belongs to.
 * @param {URL} url Already parsed by the caller.
 * @returns {Promise<string|undefined>}
 */
async function readRoutedFixture(providerName, url) {
  const routed = routeFixture(providerName, url);
  if (routed === undefined) return undefined;
  if (routed === EMPTY_PAGE) return '';
  const content = await tryReadFile(path.join(FIXTURES_DIR, routed));
  if (content == null) throw new Error(`Missing fixture: ${routed}`);
  return content;
}

/**
 * Returns fixture HTML for the given URL by mapping hostname → provider name,
 * then distinguishing list vs detail pages by comparing the URL path against
 * the configured list URL path from testProvider.json.
 *
 * @param {string} url the url the provider asked the extractor for
 * @param {{name?: string}} [options] options the provider passed to the extractor
 * @returns {Promise<string|null>} the fixture content or null when none is available
 */
export async function readFixture(url, options) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const { hostname, pathname } = parsed;

  if (IDEALISTA_PAGES[hostname] != null) {
    return tryReadFile(path.join(FIXTURES_DIR, IDEALISTA_PAGES[hostname]));
  }

  const providerName = hostnameToProvider[hostname];
  const routed = await readRoutedFixture(providerName, parsed);
  if (routed !== undefined) return routed;
  if (!providerName) {
    // aggregators link to partner portals, so their detail fixture sits under an unknown hostname
    const detailProvider = providerFromExtractorName(options);
    return detailProvider == null ? null : tryReadFile(path.join(FIXTURES_DIR, `${detailProvider}_detail.html`));
  }

  // The tecnocasa group numbers its result pages in the path, so every page of a walk has to read
  // as the search page it is - otherwise page two is served the detail fixture and the walk ends on
  // the wrong reason.
  if (providerListPath[providerName] === pathname.replace(/\/pag-\d+$/, '')) {
    return tryReadFile(path.join(FIXTURES_DIR, `${providerName}.html`));
  }

  if (providerMapPath[providerName] === pathname) {
    return tryReadFile(path.join(FIXTURES_DIR, `${providerName}_map.html`));
  }

  // Detail page: prefer dedicated detail fixture, fall back to list fixture
  const detailHtml = await tryReadFile(path.join(FIXTURES_DIR, `${providerName}_detail.html`));
  if (detailHtml) return detailHtml;
  return tryReadFile(path.join(FIXTURES_DIR, `${providerName}.html`));
}

/**
 * Immowelt's and SeLoger's listings come from the result page and the search BFF they share, both
 * only reachable from inside a browser that holds a DataDome cookie. Offline mode therefore
 * replaces the whole transport module rather than a `fetch` or the extractor, and serves the
 * fixtures it would have produced - the ones of whichever provider the site belongs to, since both
 * run through the very same module. A provider without a result page recording gets null for it,
 * which is what production gets for a page that never carried its listings.
 *
 * @param {'immowelt'|'seloger'} [provider] the provider whose recording to serve
 * @returns {Promise<{classifieds: any[], detailHtml: string|null, resultPageHtml: string|null}>}
 *   the recorded responses
 */
export async function readClassifiedFixtures(provider = 'immowelt') {
  const [rawClassifieds, detailHtml, resultPageHtml] = await Promise.all([
    tryReadFile(path.join(FIXTURES_DIR, `${provider}_classifieds.json`)),
    tryReadFile(path.join(FIXTURES_DIR, `${provider}_detail.html`)),
    tryReadFile(path.join(FIXTURES_DIR, `${provider}_serp.html`)),
  ]);

  return {
    classifieds: rawClassifieds ? JSON.parse(rawClassifieds) : [],
    detailHtml,
    resultPageHtml,
  };
}

/**
 * leboncoin's adverts come from its finder endpoint, asked from inside a browser page for the same
 * reason immowelt's are, so offline mode replaces that transport module too.
 *
 * @returns {Promise<any[]>} the recorded adverts
 */
export async function readLeboncoinFixtures() {
  const raw = await tryReadFile(path.join(FIXTURES_DIR, 'leboncoin_list.json'));
  return raw ? JSON.parse(raw) : [];
}

/** Hosts whose providers request their pages themselves instead of going through the extractor. */
const FETCHED_PAGE_HOSTS = [
  'subito.it',
  'www.idealista.it',
  'www.idealista.com',
  'www.idealista.pt',
  'tecnocasa.it',
  'tecnorete.it',
  // Answered by its fixture module through readFixture, like the extractor-read providers.
  'kamernet.nl',
  'versteigerungspool.de',
];

/** The app's api, on any of its three national hosts. `<cc>` follows the version in every path. */
const IDEALISTA_API = /app\.idealista\.(it|com|pt)\/api/;
const IDEALISTA_TOKEN = /app\.idealista\.(it|com|pt)\/api\/oauth\/token/;
const IDEALISTA_LOCATIONS = /app\.idealista\.(it|com|pt)\/api\/3\.5\/(it|es|pt)\/search\/locations/;
const IDEALISTA_SEARCH = /app\.idealista\.(it|com|pt)\/api\/3\.5\/(it|es|pt)\/search/;

/**
 * Returns a fetch replacement that intercepts immoscout mobile API calls and
 * serves pre-downloaded JSON fixtures. Throws for any other URL to prevent
 * accidental live network traffic in offline mode.
 */
export function buildFetchMock() {
  let idealistaCatalogue = null;
  let idealistaListData = null;
  let casaPlaces = null;
  let casaListData = null;
  // One mobile API answers for both ImmoScout national sites, so each has a recording of its own
  // and the request says which one it wants. Keyed by country to keep that explicit.
  const immoscoutListData = { de: null, at: null };
  const immoscoutDetailData = { de: null, at: null };
  let austrianExposeIds = null;
  let deutscheWohnenListData = null;
  let willhabenHtml = null;
  let flatfoxPins = null;
  let flatfoxListings = null;
  let betterhomesList = null;
  let betterhomesDetail = null;
  let bieniciPlaces = null;
  let bieniciList = null;
  let bieniciDetail = null;

  return async (url, init) => {
    const urlStr = String(url);
    const requestBody = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');

    if (new URL(urlStr).hostname === 'gratka.pl') {
      const page = new URL(urlStr).searchParams.get('page') ?? '1';
      const file = page === '1' ? 'gratka.html' : page === '2' ? 'gratka_page2.html' : null;
      if (file == null) throw new Error(`No Gratka fixture for page ${page}`);
      const html = await tryReadFile(path.join(FIXTURES_DIR, file));
      if (html == null) throw new Error(`Missing Gratka fixture: ${file}`);
      return { ok: true, status: 200, text: async () => html };
    }

    if (new URL(urlStr).hostname === 'www.domiporta.pl') {
      const parsed = new URL(urlStr);
      if (/^\/(?:nieruchomosci\/[\w-]+\/\d+|nowe\/ogloszenie\/[\w-]+_\d+)$/.test(parsed.pathname)) {
        const html = await tryReadFile(path.join(FIXTURES_DIR, 'domiporta_detail.html'));
        if (html == null) throw new Error('Missing Domiporta detail fixture: domiporta_detail.html');
        return { ok: true, status: 200, text: async () => html };
      }
      const page = parsed.searchParams.get('PageNumber') ?? '1';
      const file = page === '1' ? 'domiporta.html' : page === '2' ? 'domiporta_page2.html' : null;
      if (file == null) throw new Error(`No Domiporta fixture for page ${page}`);
      const html = await tryReadFile(path.join(FIXTURES_DIR, file));
      if (html == null) throw new Error(`Missing Domiporta fixture: ${file}`);
      return { ok: true, status: 200, text: async () => html };
    }

    if (new URL(urlStr).hostname === 'www.otodom.pl') {
      const page = new URL(urlStr).searchParams.get('page') ?? '1';
      const file = page === '1' ? 'otodom.html' : page === '2' ? 'otodom_page2.html' : null;
      if (file == null) throw new Error(`No Otodom fixture for page ${page}`);
      const html = await tryReadFile(path.join(FIXTURES_DIR, file));
      if (html == null) throw new Error(`Missing Otodom fixture: ${file}`);
      return { ok: true, status: 200, text: async () => html };
    }

    // willhaben reads its results out of the page's __NEXT_DATA__, so this is the one fixture
    // served as text rather than json.
    if (urlStr.includes('willhaben.at/iad/')) {
      if (willhabenHtml == null) {
        willhabenHtml = (await tryReadFile(path.join(FIXTURES_DIR, 'willhaben.html'))) ?? '';
      }
      return { ok: true, status: 200, text: () => Promise.resolve(willhabenHtml) };
    }

    // Idealista is read through the api the android app talks to - one host per country, the same
    // answers - so its fixtures are what that api gives. The token is not one of them: it is minted
    // per install and says nothing about the search, so offline mode hands out one of its own. The
    // recorded catalogue is Italian, so a search on another country's api finds no location and the
    // run falls back to the recorded page, which is the flow that fixture is there to exercise.
    if (IDEALISTA_TOKEN.test(urlStr)) {
      return { ok: true, status: 200, json: () => Promise.resolve({ access_token: 'offline', expires_in: 3600 }) };
    }

    // The catalogue is read one location at a time, and which one is asked for is in the body.
    if (IDEALISTA_LOCATIONS.test(urlStr)) {
      if (idealistaCatalogue == null) {
        const raw = await tryReadFile(path.join(FIXTURES_DIR, 'idealista_locations.json'));
        idealistaCatalogue = raw ? JSON.parse(raw) : {};
      }
      const asked = requestBody.get('locationIds') ?? '';
      return { ok: true, status: 200, json: () => Promise.resolve(idealistaCatalogue[asked] ?? { provinces: [] }) };
    }

    // One recorded page stands for the whole search, so it answers as the only page there is and
    // every page after it comes back empty, which is what stops the walk.
    if (IDEALISTA_SEARCH.test(urlStr)) {
      if (idealistaListData == null) {
        const raw = await tryReadFile(path.join(FIXTURES_DIR, 'idealista_list.json'));
        idealistaListData = raw ? JSON.parse(raw) : { elementList: [] };
      }
      const page = Number(requestBody.get('numPage')) || 1;
      const data =
        page === 1
          ? { ...idealistaListData, actualPage: 1, totalPages: 1 }
          : { ...idealistaListData, elementList: [], actualPage: page, totalPages: page };
      return { ok: true, status: 200, json: () => Promise.resolve(data) };
    }

    // The outline of one of the areas a `/multi/` search names. A triangle is enough: what the
    // tests read is that the parser turns the encoding into a ring, not where the ring is.
    if (/mt1\.idealista\.(it|com|pt)/.test(urlStr)) {
      return { ok: true, status: 200, text: () => Promise.resolve('((_p~iF~ps|U_ulLnnqC_mqNvxq`@))') };
    }

    // Anything else the app's api is asked for - an advert's own detail, which is where the dates
    // live - is answered with nothing rather than blocked: the fixture run is about the search.
    if (IDEALISTA_API.test(urlStr)) {
      return { ok: true, status: 200, json: () => Promise.resolve({}) };
    }

    // Casa.it is read through the api its android app talks to, on hosts of its own. The place
    // lookup turns the words a url spells a town with into the key that api searches by.
    if (urlStr.includes('smartsuggest.casa.it')) {
      if (casaPlaces == null) {
        const raw = await tryReadFile(path.join(FIXTURES_DIR, 'casa_places.json'));
        casaPlaces = raw ? JSON.parse(raw) : {};
      }
      const asked = new URL(urlStr).searchParams.get('query') ?? '';
      const found = casaPlaces[asked] ?? { data: { results: [] } };
      return { ok: true, status: 200, json: () => Promise.resolve(found) };
    }

    // One recorded page stands for the whole search, so it answers as the only page there is and
    // every page after it comes back empty, which is what stops the walk.
    if (urlStr.includes('esapi.casa.it/listings/v2/search')) {
      if (casaListData == null) {
        const raw = await tryReadFile(path.join(FIXTURES_DIR, 'casa_list.json'));
        casaListData = raw ? JSON.parse(raw) : { total: 0, results: [] };
      }
      const page = Number(JSON.parse(init?.body ?? '{}')?.page) || 1;
      const results = page === 1 ? casaListData.results : [];
      return {
        ok: true,
        status: 200,
        json: () => Promise.resolve({ data: { total: results.length, tiers: [{ tier: 'listings', results }] } }),
      };
    }

    // The providers that read a page over plain `fetch` because their portal serves one without a
    // fight. `readFixture` tells a search page from a detail page by its path, which is the same
    // answer the extractor mock above gives the providers that go through a browser.
    if (FETCHED_PAGE_HOSTS.some((host) => urlStr.includes(host))) {
      const html = (await readFixture(urlStr)) ?? '';
      return { ok: true, status: 200, text: () => Promise.resolve(html) };
    }

    // The ZVG-Portal answers a search form POST with a server-rendered table; one recording stands for any search.
    if (urlStr.includes('zvg-portal.de/')) {
      const html = (await tryReadFile(path.join(FIXTURES_DIR, 'zvgPortal.html'))) ?? '';
      return { ok: true, status: 200, text: () => Promise.resolve(html) };
    }

    // Flatfox answers a search in two calls - the pins, then the listings those keys belong to -
    // and both have to be served for the provider to get through its own flow.
    if (urlStr.includes('flatfox.ch/api/v1/pin/')) {
      if (flatfoxPins == null) {
        const raw = await tryReadFile(path.join(FIXTURES_DIR, 'flatfox_pins.json'));
        flatfoxPins = raw ? JSON.parse(raw) : [];
      }
      return { ok: true, status: 200, json: () => Promise.resolve(flatfoxPins) };
    }

    if (urlStr.includes('flatfox.ch/api/v1/public-listing/')) {
      if (flatfoxListings == null) {
        const raw = await tryReadFile(path.join(FIXTURES_DIR, 'flatfox_listings.json'));
        flatfoxListings = raw ? JSON.parse(raw) : { results: [] };
      }
      return { ok: true, status: 200, json: () => Promise.resolve(flatfoxListings) };
    }

    // BETTERHOMES answers everything from one endpoint, so the action in the body is what says
    // which fixture is being asked for. The detail is served for the advert it was recorded from
    // and refused for any other id, exactly as the portal refuses one that has been taken down -
    // which is what makes the activity probe's "gone" answer reachable offline.
    if (/betterhomes\.(de|at|ch)\/apirequest/.test(urlStr)) {
      if (betterhomesList == null) {
        const raw = await tryReadFile(path.join(FIXTURES_DIR, 'betterhomes_list.json'));
        betterhomesList = raw ? JSON.parse(raw) : [];
      }
      if (betterhomesDetail == null) {
        const raw = await tryReadFile(path.join(FIXTURES_DIR, 'betterhomes_detail.json'));
        betterhomesDetail = raw ? JSON.parse(raw) : { responseCode: 1000, responseData: null };
      }

      const request = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
      if (request.action === 'Object/search') {
        return { ok: true, status: 200, json: () => Promise.resolve(betterhomesList) };
      }
      const known = betterhomesDetail?.responseData?.id;
      const body =
        request.data?.id === known
          ? betterhomesDetail
          : { responseMessage: '', responseCode: 1000, responseData: null };
      return { ok: true, status: 200, json: () => Promise.resolve(body) };
    }

    // Bien'ici answers a search in two steps: the place lookup the url's slugs are resolved with,
    // keyed by what was asked, then the adverts. An advert's own endpoint answers for the one it was
    // recorded from and 404s for any other id, exactly as it does for an advert taken down - which
    // is what makes the activity probe's "gone" answer reachable offline.
    if (urlStr.startsWith('https://res.bienici.com/place.json')) {
      if (bieniciPlaces == null) {
        const raw = await tryReadFile(path.join(FIXTURES_DIR, 'bienici_places.json'));
        bieniciPlaces = raw ? JSON.parse(raw) : {};
      }
      const asked = new URL(urlStr).searchParams.get('q') ?? '';
      const place = bieniciPlaces[asked] ?? { name: 'Nulle Part', zoneIds: ['-1'] };
      return { ok: true, status: 200, json: () => Promise.resolve(place) };
    }

    if (urlStr.startsWith('https://www.bienici.com/realEstateAds.json')) {
      if (bieniciList == null) {
        const raw = await tryReadFile(path.join(FIXTURES_DIR, 'bienici_list.json'));
        bieniciList = raw ? JSON.parse(raw) : { total: 0, realEstateAds: [] };
      }
      return { ok: true, status: 200, json: () => Promise.resolve(bieniciList) };
    }

    if (urlStr.startsWith('https://www.bienici.com/realEstateAd.json')) {
      if (bieniciDetail == null) {
        const raw = await tryReadFile(path.join(FIXTURES_DIR, 'bienici_detail.json'));
        bieniciDetail = raw ? JSON.parse(raw) : {};
      }
      const asked = new URL(urlStr).searchParams.get('id');
      if (asked !== bieniciDetail.id) {
        return { ok: false, status: 404, json: () => Promise.reject(new Error('Not Found')) };
      }
      return { ok: true, status: 200, json: () => Promise.resolve(bieniciDetail) };
    }

    // The one thing in a search request that says which national site it belongs to is its
    // geocode: Austrian adverts live in the German index under `/at/...`, everything else is
    // Germany's own.
    if (urlStr.includes('api.mobile.immobilienscout24.de/search/list')) {
      const country = immoscoutCountryOf(urlStr);
      if (!immoscoutListData[country]) {
        const raw = await tryReadFile(path.join(FIXTURES_DIR, IMMOSCOUT_LIST_FIXTURES[country]));
        immoscoutListData[country] = raw ? JSON.parse(raw) : { resultListItems: [] };
      }

      const requestedType = new URL(urlStr).searchParams.get('realestatetype');
      const responseData = withRealEstateType(immoscoutListData[country], requestedType);
      return { ok: true, status: 200, json: () => Promise.resolve(responseData) };
    }

    // The exposé endpoint carries no geocode - both sites' adverts share one identifier space -
    // so the recording is picked by whether the id is one the Austrian list fixture holds. An id
    // from neither reads the German exposé, which is what keeps the German suites untouched.
    if (urlStr.includes('api.mobile.immobilienscout24.de/expose/')) {
      if (austrianExposeIds == null) {
        const raw = await tryReadFile(path.join(FIXTURES_DIR, IMMOSCOUT_LIST_FIXTURES.at));
        austrianExposeIds = exposeIdsOf(raw ? JSON.parse(raw) : null);
      }
      const exposeId = urlStr.split('/expose/').pop().split(/[?#]/)[0];
      const country = austrianExposeIds.has(exposeId) ? 'at' : 'de';

      if (!immoscoutDetailData[country]) {
        const raw = await tryReadFile(path.join(FIXTURES_DIR, IMMOSCOUT_DETAIL_FIXTURES[country]));
        immoscoutDetailData[country] = raw ? JSON.parse(raw) : { sections: [], contact: {} };
      }
      return { ok: true, status: 200, json: () => Promise.resolve(immoscoutDetailData[country]) };
    }

    // The token is minted per request and says nothing about the search, so like idealista's it is
    // not recorded: offline mode hands out one of its own.
    if (urlStr.includes('deutsche-wohnen.com/api/real-estate/search-token')) {
      return { ok: true, status: 200, json: () => Promise.resolve({ token: 'offline', ttl: 900 }) };
    }

    if (urlStr.includes('deutsche-wohnen.com/api/deuwo-real-estate/list')) {
      // Refused the way the endpoint refuses it, so a provider that stops sending the token fails
      // here instead of passing against a recording that never asks for one.
      if (new Headers(init?.headers).get('X-VON-Search-Token') !== 'offline') {
        return {
          ok: false,
          status: 401,
          statusText: 'Unauthorized',
          json: () => Promise.resolve({ error: 'Unauthorized' }),
        };
      }
      if (!deutscheWohnenListData) {
        const raw = await tryReadFile(path.join(FIXTURES_DIR, 'deutscheWohnen_list.json'));
        deutscheWohnenListData = raw ? JSON.parse(raw) : { results: [] };
      }
      // The endpoint caps a page at 50 and the provider walks the rest with `offset`, so serving
      // the whole fixture to every request would hand the same listings back on each page and
      // never let the walk end. Slicing is what makes the fixture behave like the endpoint.
      const params = new URL(urlStr).searchParams;
      const offset = Number.parseInt(params.get('offset') ?? '0', 10) || 0;
      const limit = Number.parseInt(params.get('limit') ?? '', 10) || (deutscheWohnenListData.results ?? []).length;
      const page = {
        ...deutscheWohnenListData,
        results: (deutscheWohnenListData.results ?? []).slice(offset, offset + limit),
      };
      return { ok: true, status: 200, json: () => Promise.resolve(page) };
    }

    throw new Error(`Network request blocked in offline mode: ${urlStr}`);
  };
}
