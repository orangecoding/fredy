/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import cron from 'node-cron';
import { skipInMaintenance } from '../storage/migration/maintenance.js';
import { getListingsToGeocode, updateListingGeocoordinates } from '../storage/listingsStorage.js';
import { geocodeAddress, isGeocodingPaused } from '../geocoding/geoCodingService.js';
import { getCountriesForListing } from '../providers/providerCountries.js';
import { getJobs } from '../storage/jobStorage.js';
import { calculateDistanceForJob } from '../geocoding/distanceService.js';
import logger from '../logger.js';

/**
 * Guards against overlapping sweeps.
 *
 * The 6-hourly cron is not the only trigger: saving a home address kicks off a sweep too, and does
 * not await it. Two sweeps running at once do the same work twice and burn through the shared
 * Nominatim rate limit against each other, which then stalls both.
 * @type {boolean}
 */
let sweepRunning = false;

/**
 * Geocode every listing that still lacks coordinates, then refresh the per-job distances.
 *
 * A no-op while another sweep is in flight - the running one will pick up anything this call would
 * have processed, because it reads the work list from the database as it goes.
 *
 * @returns {Promise<boolean>} True when this call did the work, false when it was skipped.
 */
export async function runGeoCordTask() {
  if (sweepRunning) {
    logger.debug('Geocoding sweep already running. Skipping this trigger.');
    return false;
  }
  sweepRunning = true;
  try {
    const listings = await getListingsToGeocode();
    if (listings.length > 0) {
      for (const listing of listings) {
        if (isGeocodingPaused()) {
          break;
        }

        // The listing itself, not just its provider: idealista serves three countries, and the
        // row's own link is what says which of them this address is in. A provider with one
        // country, or a row whose link says nothing, resolves exactly as it did before.
        const coords = await geocodeAddress(listing.address, await getCountriesForListing(listing.provider, listing));
        if (coords) {
          await updateListingGeocoordinates(listing.id, coords.lat, coords.lng);
        }
      }
    }

    //additional run
    const jobs = await getJobs();
    for (const job of jobs) {
      await calculateDistanceForJob(job.id, job.userId);
    }

    return true;
  } finally {
    sweepRunning = false;
  }
}

export async function initGeocodingCron() {
  // run directly on start
  await runGeoCordTask();
  // then every 6 hours
  cron.schedule('0 */6 * * *', skipInMaintenance(runGeoCordTask));
}
