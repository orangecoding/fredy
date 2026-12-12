/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

const root = (await import('node:path')).resolve('.');
const loggerPath = root + '/lib/services/logger.js';
const { AbortError, FetchError } = await vi.importActual('node-fetch');

let state;

/**
 * The German client with the network replaced by a router over the requested path.
 *
 * Anything the router does not know answers 404, the way the Breitbandatlas' nginx does for a file
 * that moved.
 *
 * @returns {Promise<any>}
 */
async function loadClient() {
  vi.resetModules();
  vi.doMock('node-fetch', () => ({
    default: async (url) => {
      const { pathname } = new URL(String(url));
      state.requests.push(pathname);
      const answer = state.route?.(pathname) ?? state.answers[pathname];
      if (answer instanceof Error) {
        throw answer;
      }
      if (answer === undefined) {
        return { ok: false, status: 404, statusText: 'Not Found' };
      }
      if (answer === 'boom') {
        return { ok: false, status: 503, statusText: 'Service Unavailable' };
      }
      return { ok: true, status: 200, json: async () => answer };
    },
  }));
  vi.doMock('p-throttle', () => ({ default: () => (fn) => fn }));
  vi.doMock(loggerPath, () => ({
    default: {
      debug: () => {},
      info: (...args) => state.recovered.push(args),
      warn: () => {},
      error: (...args) => state.logged.push(args),
    },
  }));
  return import(root + '/lib/services/connectivity/client/breitbandatlasClient.js');
}

const SERVICES = '/server/rest/services/Hosted';
const CONFIG = '/app/config/configLayerList.json';
const FIXED = `${SERVICES}/festnetz_015/FeatureServer/0/query`;
const MOBILE = `${SERVICES}/mobilfunk_013/FeatureServer/0/query`;

const fixedCell = { features: [{ attributes: { down_fn_hh_alle_1000: 100 } }] };
const mobileCell = {
  features: [{ attributes: { beste_tech: '5g', verf_5g: 1 } }],
};

// What ArcGIS sends, inside a 200, for an edition that has been taken offline.
const serviceGone = {
  error: {
    code: 404,
    message: 'Service Hosted/mobilfunk_013/MapServer not found ',
    details: [],
  },
};

describe('services/connectivity/breitbandatlasClient', () => {
  beforeEach(() => {
    state = {
      requests: [],
      answers: {},
      route: null,
      logged: [],
      recovered: [],
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // The data set moved its configuration from app/shared/config to app/config in November 2026.
  // The old path answers 404, which paused the client on every run and left it on stale editions.
  it('reads the current editions from where the Breitbandatlas publishes them', async () => {
    const client = await loadClient();
    state.answers = {
      '/app/config/configLayerList.json': {
        stationaryVersion: '015',
        mobileVersion: '013',
      },
      [`${SERVICES}/festnetz_015/FeatureServer/0/query`]: {
        features: [{ attributes: { down_fn_hh_alle_1000: 100 } }],
      },
      [`${SERVICES}/mobilfunk_013/FeatureServer/0/query`]: {
        features: [{ attributes: { beste_tech: '5g', verf_5g: 1 } }],
      },
    };

    const result = await client.fetchGermanConnectivity(52.52, 13.4);

    expect(client.isBreitbandatlasPaused()).toBe(false);
    expect(state.requests).toEqual([
      '/app/config/configLayerList.json',
      `${SERVICES}/festnetz_015/FeatureServer/0/query`,
      `${SERVICES}/mobilfunk_013/FeatureServer/0/query`,
    ]);
    expect(result).not.toBeNull();
  });

  // Half an answer would be stamped as the listing's answer for the whole retry interval: "no
  // mobile data" for a place whose mobile request merely failed. Austria and Spain refuse it too.
  it('returns nothing rather than half an answer when the mobile request fails', async () => {
    const client = await loadClient();
    state.answers = {
      [CONFIG]: { stationaryVersion: '015', mobileVersion: '013' },
      [FIXED]: fixedCell,
      [MOBILE]: 'boom',
    };

    const result = await client.fetchGermanConnectivity(52.52, 13.4);

    expect(result).toBeNull();
    expect(client.isBreitbandatlasPaused()).toBe(true);
  });

  // Read as an answer, the error has no features, so the cell came back "nothing known here" and
  // the sweep stamped the listing empty instead of trying again once the edition is sorted out.
  it('takes an ArcGIS error inside a 200 as a failure, not as an empty cell', async () => {
    const client = await loadClient();
    state.answers = {
      [CONFIG]: { stationaryVersion: '015', mobileVersion: '013' },
      [FIXED]: fixedCell,
      [MOBILE]: serviceGone,
    };

    const result = await client.fetchGermanConnectivity(52.52, 13.4);

    expect(result).toBeNull();
    expect(client.isBreitbandatlasPaused()).toBe(true);
  });

  // The configuration lives on the map's static host, not on the register. Failing to read it says
  // nothing about whether the register answers, which is what the built-in editions are there for.
  it('looks up with the built-in editions when the configuration cannot be read', async () => {
    const client = await loadClient();
    state.route = (pathname) => {
      if (pathname.includes('/festnetz_')) return fixedCell;
      if (pathname.includes('/mobilfunk_')) return mobileCell;
      return undefined;
    };

    const first = await client.fetchGermanConnectivity(52.52, 13.4);
    const second = await client.fetchGermanConnectivity(52.52, 13.4);

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(client.isBreitbandatlasPaused()).toBe(false);
    // Asked again later, but not once per listing: a sweep of a few hundred would otherwise log
    // the same 404 a few hundred times.
    expect(state.requests.filter((p) => p === CONFIG)).toHaveLength(1);
  });

  // A register that drops every connection logged node-fetch's error as is, once an hour on every
  // instance: twenty lines of stack and the whole URL, the listing's coordinates included.
  it('logs a failed request as one line with the path and the error code', async () => {
    const client = await loadClient();
    state.answers = {
      [CONFIG]: { stationaryVersion: '015', mobileVersion: '013' },
      [FIXED]: new FetchError(
        `request to https://brgp.prod.gigabit-grundbuch.online${FIXED}?f=json&geometry=%7B%22xmin%22%3A13.4 failed, reason: Client network socket disconnected before secure TLS connection was established`,
        'system',
        { code: 'ECONNRESET' },
      ),
    };

    await client.fetchGermanConnectivity(52.52, 13.4);

    expect(state.logged).toEqual([[`Error during Breitbandatlas request for ${FIXED}: ECONNRESET`]]);
  });

  // The timeout carries no code, and node-fetch's "The operation was aborted." does not say why.
  it('logs a request that hit the timeout as no answer', async () => {
    const client = await loadClient();
    state.answers = {
      [CONFIG]: { stationaryVersion: '015', mobileVersion: '013' },
      [FIXED]: new AbortError('The operation was aborted.'),
    };

    await client.fetchGermanConnectivity(52.52, 13.4);

    expect(state.logged).toEqual([[`Error during Breitbandatlas request for ${FIXED}: no answer within 15s`]]);
  });

  describe('a register that stays down', () => {
    const reset = () =>
      new FetchError(`request to https://brgp.prod.gigabit-grundbuch.online${FIXED} failed`, 'system', {
        code: 'ECONNRESET',
      });

    /** The next hourly sweep, well past the stand-off. */
    const nextSweep = () => vi.setSystemTime(Date.now() + 60 * 60 * 1000);

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      state.answers = {
        [CONFIG]: { stationaryVersion: '015', mobileVersion: '013' },
      };
    });

    // December 2026: the register dropped every connection for more than a day, and every hourly
    // sweep logged the same error again, which the process monitor raised as a new alert each time.
    it('logs the failure when it starts, not once per sweep for as long as it lasts', async () => {
      const client = await loadClient();
      state.answers[FIXED] = reset();

      for (let sweep = 0; sweep < 3; sweep++) {
        await client.fetchGermanConnectivity(52.52, 13.4);
        nextSweep();
      }

      expect(state.requests.filter((p) => p === FIXED)).toHaveLength(3);
      expect(state.logged).toEqual([[`Error during Breitbandatlas request for ${FIXED}: ECONNRESET`]]);
    });

    // A register that comes back with its data moved elsewhere needs a code change, the way the 404
    // of November 2026 did. Swallowed as "still the same outage" nobody would find out.
    it('logs again when the failure changes', async () => {
      const client = await loadClient();
      state.answers[FIXED] = reset();
      await client.fetchGermanConnectivity(52.52, 13.4);
      nextSweep();

      delete state.answers[FIXED];
      await client.fetchGermanConnectivity(52.52, 13.4);

      expect(state.logged).toEqual([
        [`Error during Breitbandatlas request for ${FIXED}: ECONNRESET`],
        [`Breitbandatlas responded with 404 Not Found for ${FIXED}`],
      ]);
    });

    it('says when the register answers again, and logs the next outage anew', async () => {
      const client = await loadClient();
      state.answers[FIXED] = reset();
      await client.fetchGermanConnectivity(52.52, 13.4);
      nextSweep();

      state.answers[FIXED] = fixedCell;
      state.answers[MOBILE] = mobileCell;
      const result = await client.fetchGermanConnectivity(52.52, 13.4);
      nextSweep();

      state.answers[FIXED] = reset();
      await client.fetchGermanConnectivity(52.52, 13.4);

      expect(result).not.toBeNull();
      expect(state.recovered).toEqual([[`Breitbandatlas answers again for ${FIXED}.`]]);
      expect(state.logged).toHaveLength(2);
    });
  });
});
