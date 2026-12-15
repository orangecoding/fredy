/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import logger from '../logger.js';
import { bus } from '../events/event-bus.js';
import * as jobStorage from '../storage/jobStorage.js';
import * as userStorage from '../storage/userStorage.js';
import { getUser } from '../storage/userStorage.js';
import { duringWorkingHoursOrNotSet } from '../../utils.js';
import FredyPipelineExecutioner from '../../FredyPipelineExecutioner.js';
import * as similarityCache from '../similarity-check/similarityCache.js';
import { isRunning, markFinished, markRunning } from './run-state.js';
import { isInMaintenance } from '../storage/migration/maintenance.js';
import { sendToUsers } from '../sse/sse-broker.js';
import * as puppeteerExtractor from '../extractor/puppeteerExtractor.js';
import { getSettings } from '../storage/settingsStorage.js';
import { isDemoJob } from '../demo/demoService.js';
import { isTourJob } from '../tour/tourService.js';
import { runConnectivity } from '../crons/connectivity-cron.js';

/**
 * Initializes the job execution service.
 * - Registers event-bus listeners for `jobs:runAll`, `jobs:runOne`, and `jobs:status`.
 * - Starts the periodic scheduler (if `intervalMs` > 0) and performs an initial run respecting working hours.
 * - Forwards job status updates to affected users via Server-Sent Events (SSE).
 *
 * This function is intentionally side-effectful and exposes no external API.
 *
 * @param {Object} deps - Dependencies required to initialize the service.
 * @param {Array<Object>} deps.providers - Loaded provider modules. Each module must expose `metaInformation.id` and `createConfig(sourceConfig, blacklist)`, which returns a fresh, run-scoped provider config.
 * @param {number} deps.intervalMs - Delay before the first scheduled run, in milliseconds. Every later delay is read live from the `interval` setting. If not finite or <= 0, the scheduler is not started.
 * @returns {void}
 */
export function initJobExecutionService({ providers, intervalMs }) {
  // Forward job status via SSE to relevant recipients
  bus.on('jobs:status', async ({ jobId, running }) => {
    try {
      const recipients = await resolveRecipients(jobId);
      if (recipients.length > 0) {
        sendToUsers(recipients, 'jobStatus', { jobId, running });
      }
    } catch (err) {
      logger.warn('Failed to forward job status', jobId, err);
    }
  });

  // Listen for "run all" requests (admin = all, user = own)
  bus.on('jobs:runAll', async (payload) => {
    const userId = payload?.userId ?? null;
    let user = null;
    try {
      user = userId ? await getUser(userId) : null;
    } catch (err) {
      logger.error('Manual run failed', err);
      return;
    }
    const isAdmin = !!user?.isAdmin;
    if (isAdmin) {
      logger.debug('Running all jobs manually (admin request)');
    } else if (userId) {
      logger.debug(`Running all jobs manually for user ${userId}`);
    } else {
      logger.debug('Running all jobs manually (no user provided)');
    }
    runAll(false, { userId, isAdmin }).catch((err) => logger.error('Manual run failed', err));
  });

  // Listen for single job run requests
  bus.on('jobs:runOne', ({ jobId }) => {
    logger.debug(`Running single job manually: ${jobId}`);
    // fire and forget, do not block the bus - but never as an unhandled rejection, which ends the
    // process.
    runSingle(jobId).catch((err) => logger.error(`Manual run of job ${jobId} failed`, err));
  });

  // Start scheduler and initial run.
  //
  // Self-rescheduling rather than a fixed setInterval, so changing the interval in the settings UI
  // takes effect on the next tick instead of requiring a restart. `intervalMs` is only the first
  // delay; every one after it comes from the live setting.
  if (Number.isFinite(intervalMs) && intervalMs > 0) {
    let timer = setTimeout(async function tick() {
      try {
        await runAll(true);
      } catch (err) {
        logger.error('Scheduled run failed', err);
      } finally {
        // In `finally`, so nothing a run throws - not even reading the settings - can end the loop.
        let nextDelay = intervalMs;
        try {
          const minutes = Number((await getSettings())?.interval);
          if (Number.isFinite(minutes) && minutes > 0) nextDelay = minutes * 60_000;
        } catch (err) {
          logger.error('Could not read the interval, keeping the previous one', err);
        }
        timer = setTimeout(tick, nextDelay);
        // Do not hold the process open just for the next scan.
        timer.unref?.();
      }
    }, intervalMs);
    timer.unref?.();
  }
  // start once at startup, respecting working hours
  runAll(true).catch((err) => logger.error('Initial run failed', err));

  /**
   * Resolve all recipients who should receive SSE updates for a job.
   * Includes job owner, users with whom the job is shared, and all admins.
   *
   * @param {string} jobId
   * @returns {string[]} unique userIds
   */
  async function resolveRecipients(jobId) {
    const job = await jobStorage.getJob(jobId);
    if (!job) return [];
    const admins = (userStorage.getUsers && (await userStorage.getUsers())) || [];
    const adminIds = admins.filter((u) => u.isAdmin).map((u) => u.id);
    const shared = Array.isArray(job.shared_with_user) ? job.shared_with_user : [];
    const recipients = [job.userId, ...shared, ...adminIds].filter(Boolean);
    return Array.from(new Set(recipients));
  }

  /**
   * Execute all enabled jobs, optionally filtering by context (admin/owner) and respecting working hours.
   *
   * @param {boolean} [respectWorkingHours=true] - If true, skip execution when outside configured working hours.
   * @param {{userId?: string, isAdmin?: boolean}} [context] - Who requested the run; determines job filtering.
   * @returns {void}
   */
  async function runAll(respectWorkingHours = true, context = undefined) {
    const now = Date.now();
    // Read live rather than from the object handed in at startup, so working hours and demo mode
    // follow the settings UI without a restart.
    const liveSettings = await getSettings();
    const withinHours = duringWorkingHoursOrNotSet(liveSettings, now);
    if (respectWorkingHours && !withinHours) {
      logger.debug('Working hours set. Skipping as outside of working hours.');
      return;
    }
    const jobs = (await jobStorage.getJobs()).filter((job) => {
      // The onboarding tour's example job is stored disabled, but a user can switch it on from the
      // overview. It must still never search: its listings are invented and it vanishes on its own.
      if (isTourJob(job.id)) return false;
      // A demo instance runs exactly one job, no matter who asked. Anything a visitor created
      // stays inert and is removed again by the hourly demo cleanup.
      if (liveSettings.demoMode) return isDemoJob(job.id);
      if (!context) return true; // startup/cron → all
      if (context.isAdmin) return true; // admin → all
      return context.userId ? job.userId === context.userId : false; // user → own
    });

    // One job that throws must not end the round for every job after it.
    for (const job of jobs) {
      try {
        await executeJob(job);
      } catch (err) {
        logger.error(`Job ${job.id} failed`, err);
      }
    }
  }

  /**
   * Execute a single job by id.
   * Manual runs are allowed even if the job is disabled, but never duplicated when already running.
   *
   * @param {string} jobId
   * @returns {Promise<void>}
   */
  async function runSingle(jobId) {
    const liveSettings = await getSettings();
    if (liveSettings.demoMode && !isDemoJob(jobId)) return;
    // Manual runs ignore the enabled flag, so the tour's example job needs refusing here as well.
    if (isTourJob(jobId)) return;
    const job = await jobStorage.getJob(jobId);
    if (!job) return;
    // allow manual run even if disabled; keep guard to avoid duplicates
    await executeJob(job);
  }

  /**
   * Executes one job across all of its configured providers.
   * Emits SSE start/finish events via the bus and ensures the run-state guard is always cleared.
   * Provider errors are surfaced via logging but do not abort other providers.
   *
   * @param {Object} job
   * @param {string} job.id
   * @param {Array<{id:string}>} job.provider
   * @param {Array<string>} [job.blacklist]
   * @param {*} job.notificationAdapter
   * @returns {Promise<void>}
   */
  async function executeJob(job) {
    // While the database is being migrated no job starts. Checked right before markRunning, with no
    // await in between, so a job either counts as running for the migration to wait on or does not start.
    if (isInMaintenance()) {
      logger.debug(`Job ${job.id} not started, the database is being migrated.`);
      return;
    }
    if (isRunning(job.id)) {
      logger.debug(`Job ${job.id} is already running. Skipping.`);
      return;
    }
    const acquired = markRunning(job.id, job.name);
    if (!acquired) return;
    // Persist the trigger time so the dashboard "last search" KPI can be
    // derived per accessible user without an in-memory cache.
    try {
      await jobStorage.updateJobLastRunAt(job.id, Date.now());
    } catch (err) {
      logger.warn('Failed to persist last_run_at for job', job.id, err);
    }
    // notify listeners (SSE) that the job started
    try {
      bus.emit('jobs:status', { jobId: job.id, running: true });
    } catch (err) {
      logger.warn('Failed to emit start status for job', job.id, err);
    }
    let browser;
    try {
      // Read the proxy live (not from the startup snapshot) so changing it in the
      // UI takes effect on the next run without a backend restart. An empty value
      // disables the proxy. Routing the headless browser through a (German
      // residential) proxy avoids datacenter-IP based bot detection on the
      // Puppeteer-based providers (immowelt, immonet, kleinanzeigen, ...).
      const liveSettings = await getSettings();
      const proxyUrl = typeof liveSettings?.proxyUrl === 'string' ? liveSettings.proxyUrl.trim() : '';
      const browserCdpUrl = typeof liveSettings?.browserCdpUrl === 'string' ? liveSettings.browserCdpUrl.trim() : '';
      const browserOptions = {
        ...(proxyUrl ? { proxyUrl } : {}),
        ...(browserCdpUrl ? { browserCdpUrl } : {}),
      };

      const jobProviders = job.provider.filter(
        (p) => providers.find((loaded) => loaded.metaInformation.id === p.id) != null,
      );
      for (const prov of jobProviders) {
        try {
          const matchedProvider = providers.find((loaded) => loaded.metaInformation.id === prov.id);
          // A fresh config per run. The provider modules used to keep the URL and the blacklist in
          // module scope, so a second job starting while this one was mid-flight overwrote them and
          // its listings were stored under the wrong job.
          const providerConfig = matchedProvider.createConfig({ ...prov, userId: job.userId }, job.blacklist);

          if (browser && !browser.connected) {
            logger.debug('Browser is disconnected, nullifying to launch a new one.');
            await puppeteerExtractor.closeBrowser(browser);
            browser = null;
          }

          // Started for the first provider that needs one. A job of API-only providers used to cold
          // start Chromium on every run, and a Chromium that would not start failed all of them.
          if (!browser && providerConfig.needsBrowser !== false) {
            browser = await puppeteerExtractor.launchBrowser(providerConfig.url, browserOptions);
          }

          await new FredyPipelineExecutioner(providerConfig, job, prov.id, similarityCache, browser).execute();
        } catch (err) {
          logger.error(err);
        }
      }
    } finally {
      if (browser) {
        await puppeteerExtractor.closeBrowser(browser);
      }
      markFinished(job.id);
      try {
        bus.emit('jobs:status', { jobId: job.id, running: false });
      } catch (err) {
        logger.warn('Failed to emit finish status for job', job.id, err);
      }
      // A run is the only moment listings appear, and it geocodes them as it goes, so this is the
      // earliest point their connectivity can be looked up. Not awaited: the run is finished, and
      // the sweep talks to a throttled outside service that must not hold the job open. Its own
      // guard drops this trigger when a sweep is already under way.
      runConnectivity();
    }
  }
}
