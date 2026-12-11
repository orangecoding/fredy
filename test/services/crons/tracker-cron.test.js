/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

const root = (await import('node:path')).resolve('.');
const trackerPath = root + '/lib/services/tracking/Tracker.js';
const settingsStoragePath = root + '/lib/services/storage/settingsStorage.js';
const utilsPath = root + '/lib/utils.js';
const loggerPath = root + '/lib/services/logger.js';

let state;

async function loadCron() {
  vi.resetModules();
  vi.doMock(trackerPath, () => ({
    trackMainEvent: async () => {
      state.sent += 1;
    },
  }));
  vi.doMock(settingsStoragePath, () => ({
    getSettings: async () => state.settings,
  }));
  vi.doMock(utilsPath, () => ({
    inDevMode: () => false,
  }));
  vi.doMock(loggerPath, () => ({
    default: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  }));
  vi.doMock('node-cron', () => ({
    default: {
      schedule: (expression, handler) => {
        state.scheduled.push({ expression, handler });
      },
    },
  }));
  return import(root + '/lib/services/crons/tracker-cron.js');
}

describe('services/crons/tracker-cron', () => {
  beforeEach(() => {
    state = { settings: { analyticsEnabled: true }, scheduled: [], sent: 0 };
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('sends once on start and schedules the next reports every 8 hours', async () => {
    const { initTrackerCron } = await loadCron();

    await initTrackerCron();

    expect(state.sent).toBe(1);
    expect(state.scheduled).toHaveLength(1);
    expect(state.scheduled[0].expression).toBe('0 */8 * * *');
  });

  it('waits a random time before a scheduled report instead of sending on the tick', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const { initTrackerCron, MAX_TRACKING_DELAY_MS } = await loadCron();
    await initTrackerCron();

    state.scheduled[0].handler();
    await vi.advanceTimersByTimeAsync(MAX_TRACKING_DELAY_MS / 2 - 1);
    expect(state.sent).toBe(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(state.sent).toBe(2);
  });

  it('never waits longer than the maximum delay', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999999);
    const { initTrackerCron, MAX_TRACKING_DELAY_MS } = await loadCron();
    await initTrackerCron();

    state.scheduled[0].handler();
    await vi.advanceTimersByTimeAsync(MAX_TRACKING_DELAY_MS);

    expect(state.sent).toBe(2);
  });

  it('sends nothing when analytics are switched off', async () => {
    state.settings.analyticsEnabled = false;
    const { initTrackerCron, MAX_TRACKING_DELAY_MS } = await loadCron();
    await initTrackerCron();

    state.scheduled[0].handler();
    await vi.advanceTimersByTimeAsync(MAX_TRACKING_DELAY_MS);

    expect(state.sent).toBe(0);
  });
});
