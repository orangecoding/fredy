/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { applyPriceChange, recordPriceObservation } from '../storage/listingsStorage.js';
import { getSettings, getUserSettings } from '../storage/settingsStorage.js';
import { getJob } from '../storage/jobStorage.js';
import { formatPriceChange } from '../../utils/formatListing.js';
import { compileExcludedLocations, matchesExcludedLocation } from '../../utils/excludedLocations.js';
import * as notify from '../../notification/notify.js';
import logger from '../logger.js';

/** @import { PriceChange } from '../../utils/formatListing.js' */

/**
 * Fallback for the smallest change worth a notification, in percent.
 * @type {number}
 */
const DEFAULT_THRESHOLD_PERCENT = 1;

/**
 * Record one price reading and report whether it is worth telling the user about.
 *
 * Two separate decisions, deliberately not collapsed into one:
 *
 * - *Is this a new data point?* Every finite, changed reading is written to the history. The chart
 *   is a record of what happened, so filtering it by how interesting a move was would distort the
 *   shape it exists to show.
 * - *Is this worth interrupting somebody over?* Only moves at or above the configured threshold.
 *   Portals round, run pricing experiments, and flip between gross and net presentations; without a
 *   floor a single listing can generate a notification a day while its actual price never moves.
 *
 * Returns `null` for "nothing to notify", which covers an unreadable price, an unchanged price, and
 * a sub-threshold move. The caller cannot distinguish those and does not need to.
 *
 * The threshold is passed in rather than read here: the caller sweeps hundreds of listings per run
 * and has already loaded the settings once, and keeping this function free of I/O keeps it
 * synchronous and directly testable.
 *
 * @param {{id: string, price: number|null, job_id?: string, jobId?: string}} listing The stored listing, before the change.
 * @param {number|null|undefined} newPrice The freshly read price.
 * @param {Object} [options]
 * @param {string} [options.source] Which lane produced the reading, recorded for diagnosis.
 * @param {number} [options.now=Date.now()] Injectable for tests.
 * @param {number} [options.thresholdPercent=DEFAULT_THRESHOLD_PERCENT] Smallest change worth notifying about.
 * @returns {PriceChange|null} The change when it clears the threshold, otherwise null.
 */
export const recordPriceChange = async (
  listing,
  newPrice,
  { source = null, now = Date.now(), thresholdPercent = DEFAULT_THRESHOLD_PERCENT } = {},
) => {
  if (listing?.id == null) return null;
  // A price we could not read is not a price of zero. Treating it as one would wipe out the real
  // value and report a 100% drop.
  if (newPrice == null || !Number.isFinite(newPrice) || newPrice <= 0) return null;

  const oldPrice = Number(listing.price);
  const rounded = Math.round(newPrice);

  // Nothing moved. Not even a history row: a flat series of identical points grows without bound
  // and tells the chart nothing the previous point did not already say.
  if (Number.isFinite(oldPrice) && Math.round(oldPrice) === rounded) return null;

  await recordPriceObservation(listing.id, rounded, now, source);
  await applyPriceChange(listing.id, rounded, now);

  // A listing that never had a readable price has nothing to compare against. The reading is now
  // stored as its baseline, and the next one can produce a real change.
  if (!Number.isFinite(oldPrice) || oldPrice <= 0) return null;

  const changePercent = ((rounded - oldPrice) / oldPrice) * 100;
  const threshold =
    Number.isFinite(thresholdPercent) && thresholdPercent >= 0 ? thresholdPercent : DEFAULT_THRESHOLD_PERCENT;
  if (Math.abs(changePercent) < threshold) return null;

  return {
    listing: { ...listing, price: rounded },
    oldPrice: Math.round(oldPrice),
    newPrice: rounded,
    changePercent,
    direction: rounded < oldPrice ? 'down' : 'up',
  };
};

/**
 * Read the configured notification threshold, tolerating a missing or malformed setting.
 *
 * A threshold of 0 is meaningful ("tell me about every change"), so it must survive; only values
 * that are not numbers at all fall back.
 *
 * @returns {Promise<number>}
 */
export const getThresholdPercent = async () => {
  const settings = await getSettings();
  const configured = Number(settings?.priceChangeThresholdPercent);
  return Number.isFinite(configured) && configured >= 0 ? configured : DEFAULT_THRESHOLD_PERCENT;
};

/**
 * Notify the owners of the affected jobs about a batch of price changes.
 *
 * Changes arrive from a single sweep across every job, so the batch is regrouped before dispatch.
 * Grouping is by job *and* provider, not job alone: notification config and language come from the
 * job, but every adapter renders `serviceName` as the portal a listing came from, and a job may
 * search several. Grouping by job alone meant a whole batch was labelled with whichever provider
 * happened to sort first, so an Immowelt price drop could arrive announced as Kleinanzeigen. It
 * also matches the discovery pipeline, which already notifies once per provider.
 *
 * One group's broken adapter must not stop the others, hence the per-group try/catch.
 *
 * @param {PriceChange[]} changes
 * @returns {Promise<void>}
 */
export const notifyPriceChanges = async (changes) => {
  if (!Array.isArray(changes) || changes.length === 0) return;

  /** @type {Map<string, {jobId: string, provider: string, changes: PriceChange[]}>} */
  const groups = new Map();
  for (const change of changes) {
    const jobId = change?.listing?.job_id ?? change?.listing?.jobId;
    if (!jobId) continue;
    const provider = change?.listing?.provider ?? 'unknown';
    const key = `${jobId}\x1f${provider}`;
    const bucket = groups.get(key);
    if (bucket) bucket.changes.push(change);
    else groups.set(key, { jobId, provider, changes: [change] });
  }

  const baseUrl = (await getSettings())?.baseUrl;
  /** Jobs are looked up once each, not once per group, so a job with five providers reads once. */
  const jobCache = new Map();

  for (const { jobId, provider, changes: groupChanges } of groups.values()) {
    try {
      if (!jobCache.has(jobId)) jobCache.set(jobId, await getJob(jobId));
      const job = jobCache.get(jobId);
      if (job == null) {
        logger.warn(`Job '${jobId}' is gone, skipping ${groupChanges.length} price change notifications.`);
        continue;
      }
      const notificationConfig = job.notificationAdapter ?? [];
      if (notificationConfig.length === 0) continue;

      const language = (await getUserSettings(job.userId))?.language ?? 'en';
      // Both discovery and the scheduled tracker dispatch here. Respect the owning job's current
      // exclusions, including for historical adverts, without deleting their rows or price history.
      const excludedLocationMatchers = compileExcludedLocations(job.excludedLocations);
      const allowedChanges = groupChanges.filter(
        (change) => !matchesExcludedLocation(change.listing?.address, excludedLocationMatchers),
      );
      if (allowedChanges.length === 0) continue;

      const formatted = allowedChanges.map((change) => formatPriceChange(change, language));

      await Promise.all(notify.sendPriceChange(provider, formatted, notificationConfig, jobId, baseUrl));
    } catch (error) {
      logger.error(`Failed to send price change notifications for job '${jobId}' (${provider})`, error);
    }
  }
};
