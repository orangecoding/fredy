/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import fs from 'fs';
import { download as downloadClearcote } from 'clearcote';
import { checkIfConfigIsAccessible, getProviders, refreshConfig } from './lib/utils.js';
import * as similarityCache from './lib/services/similarity-check/similarityCache.js';
import { ensureDemoUserExists, ensureAdminUserExists } from './lib/services/storage/userStorage.js';
import { initTrackerCron } from './lib/services/crons/tracker-cron.js';
import logger from './lib/services/logger.js';
import { reloadEnabledFromSettings } from './lib/services/debug/debugLogStorage.js';
import { initActiveCheckerCron } from './lib/services/crons/listing-alive-cron.js';
import { initGeocodingCron } from './lib/services/crons/geocoding-cron.js';
import { getSettings } from './lib/services/storage/settingsStorage.js';
import { computeDbPath } from './lib/services/storage/db.js';
import { openDatabase, startStatusServer } from './lib/services/storage/startup.js';
import { initJobExecutionService } from './lib/services/jobs/jobExecutionService.js';
import { removeObsoleteProviders } from './lib/services/providers/providerCleanup.js';
import { seedDemo, warnOnDefaultAdminPassword } from './lib/services/demo/demoService.js';
import { initDemoCleanupCron } from './lib/services/crons/demo-cleanup-cron.js';
import { initSessionCleanupCron } from './lib/services/crons/session-cleanup-cron.js';
import { initMcpOAuthCleanupCron } from './lib/services/crons/mcp-oauth-cleanup-cron.js';
import { initListingRetentionCron } from './lib/services/crons/listing-retention-cron.js';
import { initPriceTrackingCron } from './lib/services/crons/price-tracking-cron.js';
import { initTravelTimeCron } from './lib/services/crons/travel-time-cron.js';
import { initConnectivityCron } from './lib/services/crons/connectivity-cron.js';
import { initTourCleanupCron } from './lib/services/crons/tour-cleanup-cron.js';

// Ensure the stealth Chromium binary (Clearcote's open build) is present and complete before jobs
// run. download() checks the archive against the SHA-256 pinned in the SDK and the extracted tree
// against the file sizes it recorded at install time, and fetches it again when something is missing
// or damaged. On an Intel Mac, for which Clearcote publishes no build, it throws: Fredy has no
// browser to run there, and the Docker image is the way to go.
logger.info('Checking Clearcote binary...');
await downloadClearcote();
logger.info('Clearcote binary ready.');

// Configuration comes first, because everything below reads it - opening the database in
// particular, which takes SQLite's folder (`sqlitepath`) or the PostgreSQL `database` block from it.
//
// This used to run one step later, after the database was opened, which made a fresh Docker
// container unstartable: the image ships no conf/config.json (`.dockerignore` excludes `conf/`, the
// Dockerfile only creates an empty /conf volume), so the very first read threw ENOENT and the
// create-with-defaults below never got the chance to run. A source checkout has the file committed,
// which is why this only ever showed up in containers.
if (!(await checkIfConfigIsAccessible())) {
  logger.error('Configuration exists, but is not accessible. Please check the file permission');
  process.exit(1);
}

let config;
try {
  config = await refreshConfig();
} catch (error) {
  logger.error(error.message, error.cause ?? error);
  process.exit(1);
}

// PostgreSQL can be away when Fredy starts, so its port answers with a status page until the
// database is open (see startup.js). SQLite opens at once and needs none.
const statusServer = config.database?.client === 'postgres' ? await startStatusServer(config) : null;

// Open the database and run its migrations, blocking until finished. A failure here is fatal:
// continuing would start the API and the schedulers against a schema that is missing the failed
// migration and everything after it.
let opened;
try {
  opened = await openDatabase({ config });
} catch (err) {
  logger.error('Fredy could not open its database. Refusing to start.', err.cause ?? err);
  process.exit(1);
}
if (opened.status === 'refused') {
  // The status page says Fredy did not start, the log says why and what to do. Nothing else starts,
  // so Fredy writes into no database it should not use; the listening status server keeps the
  // process up and this await pending until Fredy is restarted. Without one (its port was taken)
  // Node ends the process here, which starts nothing either.
  await new Promise(() => {});
}
await statusServer?.close();

const settings = await getSettings();

// Restore the persisted on/off flag for opt-in DB log capture so it survives a
// Fredy restart. reloadEnabledFromSettings() also (un)wires the logger sink based
// on the restored flag, so the logger hot path stays cost-free when nobody enabled
// the feature.
await reloadEnabledFromSettings();

// Ensure the sqlite directory exists before loading anything else (based on config.sqlitepath)
const { dir: sqliteDir } = await computeDbPath();
if (!fs.existsSync(sqliteDir)) {
  fs.mkdirSync(sqliteDir, { recursive: true });
}

// Load provider modules once at startup
const providers = await getProviders();

// A provider that was deleted from lib/provider still lives on in the DB (in the provider config
// of existing jobs and in the listings it found). Those leftovers can never be scraped or
// re-checked again, so they are pruned before anything starts working with jobs or listings.
await removeObsoleteProviders(providers);

await similarityCache.initSimilarityCache();
similarityCache.startSimilarityCacheReloader();

//assuming interval is always in minutes
const INTERVAL = settings.interval * 60 * 1000;

// Initialize API only after migrations completed
await import('./lib/api/api.js');

if (settings.demoMode) {
  logger.info('Running in demo mode');
}

await ensureAdminUserExists();
await ensureDemoUserExists();

// A demo instance must always present a working Fredy: the demo job is created on the first
// start and repaired on every later one, so a drifted config can never leave the demo empty.
await seedDemo(providers);
await warnOnDefaultAdminPassword();

await initTrackerCron();
//do not wait for this to finish, let it run in the background
initActiveCheckerCron();
initGeocodingCron();
await initDemoCleanupCron();
await initSessionCleanupCron();
await initMcpOAuthCleanupCron();
await initListingRetentionCron();
// Runs on start as well: an onboarding tour abandoned while the process was down left example
// listings in somebody's account, and nothing but this sweep will ever take them away.
await initTourCleanupCron();
// Schedules only. Unlike the others this one is never run on start: it renders a browser page per
// listing, and a restart is the worst moment to begin doing that.
initPriceTrackingCron();
// Same reasoning: schedule only. The sweep talks to a community routing service, and hammering it
// every time an instance restarts is exactly the behaviour their usage policy asks projects to avoid.
initTravelTimeCron();
// This one does run on start, unlike the two above: it costs two small JSON requests per address
// and nothing at all for an address sharing a cell with one already looked up, so a restart is not
// a moment it needs holding back from.
initConnectivityCron();

logger.info(`Started Fredy successfully. Ui can be accessed via http://localhost:${settings.port}`);

// Initialize the lean Job Execution Service (schedules and bus listeners)
initJobExecutionService({ providers, intervalMs: INTERVAL });
