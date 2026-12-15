/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import cron from 'node-cron';
import { skipInMaintenance } from '../storage/migration/maintenance.js';
import { inDevMode } from '../../utils.js';
import { trackMainEvent } from '../tracking/Tracker.js';
import { getSettings } from '../storage/settingsStorage.js';
import logger from '../logger.js';

/** Every 8 hours: 00:00, 08:00 and 16:00 on the clock of the machine Fredy runs on. */
const TRACKER_CRON = '0 */8 * * *';

/**
 * Every install fires the cron above in the same minute, mostly in UTC, so without a delay they all
 * reported in the same second and the tracking server's database timed out on part of them. Each
 * tick therefore waits a random time of up to 30 minutes before it sends.
 */
export const MAX_TRACKING_DELAY_MS = 30 * 60 * 1000;

async function runTask() {
  const settings = await getSettings();
  //make sure to only send tracking events if the user gave us the green light and we are not in dev mode
  if (settings.analyticsEnabled && !inDevMode()) {
    await trackMainEvent();
  }
}

function runTaskLater() {
  const delay = Math.floor(Math.random() * MAX_TRACKING_DELAY_MS);
  // unref: a report still waiting must not keep a shutting down process alive
  setTimeout(() => {
    runTask().catch((err) => logger.warn('Sending tracking data failed', err));
  }, delay).unref();
}

export async function initTrackerCron() {
  //run directly on start, restarts are spread out on their own
  await runTask();
  // then every 8 hours, each install at its own random point within the next 30 minutes
  cron.schedule(TRACKER_CRON, skipInMaintenance(runTaskLater));
}
