/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

/**
 * Every listing the alive-checker looks at costs one outbound HTTP request. It used to take every
 * active listing on every nightly run, which on a large instance is a long stream of traffic at a
 * handful of hosts - and a blocked address there breaks scraping too. These tests pin the two
 * bounds that replaced that: a per-run cap, and a staleness window.
 */
describe('alive checker throttling', () => {
  let db;
  let listingsStorage;

  const DAY = 24 * 60 * 60 * 1000;
  const NOW = 1_800_000_000_000;

  beforeEach(async () => {
    vi.resetModules();
    const { addJobs, createTestDb } = await import('../../helpers/testDb.js');
    db = await createTestDb();
    await addJobs('job-1');

    vi.doMock('../../../lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));
    listingsStorage = await import('../../../lib/services/storage/listingsStorage.js');
  });

  const addListing = async (
    id,
    { isActive = 1, lastCheckedAt = null, deleted = 0, failures = 0, manual = 0, provider = 'immowelt' } = {},
  ) =>
    await db.execute(
      'INSERT INTO listings (id, link, provider, job_id, is_active, manually_deleted, last_checked_at, active_check_failures, activity_is_manual) VALUES (?,?,?,?,?,?,?,?,?)',
      [id, `https://example.com/${id}`, provider, 'job-1', isActive, deleted, lastCheckedAt, failures, manual],
    );

  const rowOf = async (id) => await db.get('SELECT * FROM listings WHERE id = ?', [id]);

  const dueIds = async (opts = {}) =>
    (await listingsStorage.getListingsDueForActiveCheck({ providers: ['immowelt'], now: NOW, ...opts })).map(
      (row) => row.id,
    );

  it('includes listings that were never checked', async () => {
    await addListing('never-checked');
    expect(await dueIds()).toEqual(['never-checked']);
  });

  it('excludes a listing checked inside the staleness window', async () => {
    await addListing('fresh', { lastCheckedAt: NOW - DAY });
    expect(await dueIds()).toEqual([]);
  });

  it('includes a listing checked longer ago than the window', async () => {
    await addListing('stale', { lastCheckedAt: NOW - 8 * DAY });
    expect(await dueIds()).toEqual(['stale']);
  });

  it('honours a custom staleness window', async () => {
    await addListing('two-days-old', { lastCheckedAt: NOW - 2 * DAY });
    expect(await dueIds({ staleAfterMs: 7 * DAY })).toEqual([]);
    expect(await dueIds({ staleAfterMs: DAY })).toEqual(['two-days-old']);
  });

  it('caps how many listings one run takes', async () => {
    for (let i = 0; i < 50; i++) await addListing(`id-${i}`);
    expect(await dueIds({ limit: 10 })).toHaveLength(10);
  });

  it('keeps other providers moving when a refused provider stays due across runs', async () => {
    for (let i = 0; i < 501; i++) await addListing(`blocked-${i}`);
    const opts = { providers: ['immowelt', 'kleinanzeigen'] };
    for (const id of ['first', 'second']) {
      await addListing(id, { provider: 'kleinanzeigen', lastCheckedAt: NOW - 8 * DAY });
      const batch = await dueIds(opts);
      expect(batch).toHaveLength(500);
      expect(batch.includes(id)).toBe(true);
      // Only the other portal answered. All Immowelt rows remain due.
      await listingsStorage.markListingsChecked([id], NOW);
    }
    expect(await dueIds(opts)).toHaveLength(500);
  });

  it('takes the oldest due listing from each provider before taking seconds', async () => {
    await addListing('never');
    await addListing('older', { lastCheckedAt: NOW - 30 * DAY });
    await addListing('recent', { provider: 'kleinanzeigen', lastCheckedAt: NOW - 8 * DAY });
    await addListing('old', { provider: 'kleinanzeigen', lastCheckedAt: NOW - 10 * DAY });
    expect(await dueIds({ providers: ['immowelt', 'kleinanzeigen'], limit: 3 })).toEqual(['never', 'old', 'older']);
  });

  it('serves never-checked listings before the least recently checked ones', async () => {
    await addListing('checked-long-ago', { lastCheckedAt: NOW - 30 * DAY });
    await addListing('never');
    await addListing('checked-a-while-ago', { lastCheckedAt: NOW - 10 * DAY });

    // Never checked first, then oldest first - so nothing is starved by a large backlog.
    expect(await dueIds()).toEqual(['never', 'checked-long-ago', 'checked-a-while-ago']);
  });

  it('ignores inactive and hidden listings', async () => {
    await addListing('gone', { isActive: 0 });
    await addListing('hidden', { deleted: 1 });
    await addListing('unknown', { isActive: null });
    expect(await dueIds()).toEqual(['unknown']);
  });

  it('never hands over a listing a human marked as available', async () => {
    await addListing('normal');
    await addListing('corrected', { manual: 1 });
    // The probe is what got this row wrong. Running it again would just undo the correction on the
    // next nightly sweep, which is the whole failure `activity_is_manual` exists to stop.
    expect(await dueIds()).toEqual(['normal']);
  });

  it('only selects the columns the checker needs', async () => {
    await addListing('lean');
    expect(
      Object.keys(
        (await listingsStorage.getListingsDueForActiveCheck({ providers: ['immowelt'], now: NOW }))[0],
      ).sort(),
    ).toEqual(['id', 'link', 'provider']);
  });

  /**
   * flatfox has no probe. Its listings used to be handed over first, skipped without a record, and
   * so handed over first again on every run: once they filled a batch, nothing else got checked.
   */
  it('still checks a probe-able listing behind more probe-less listings than one run takes', async () => {
    vi.resetModules();
    vi.doMock('../../../lib/utils.js', async (importOriginal) => ({
      ...(await importOriginal()),
      getProviders: async () => [
        { metaInformation: { id: 'immowelt' }, config: { activityProbe: async () => 1 } },
        { metaInformation: { id: 'flatfox' }, config: {} },
      ],
    }));
    vi.doMock('../../../lib/services/storage/settingsStorage.js', () => ({ getSettings: async () => ({}) }));
    vi.doMock('../../../lib/services/extractor/puppeteerExtractor.js', () => ({
      launchBrowser: vi.fn(),
      closeBrowser: vi.fn(),
    }));
    vi.doMock('../../../lib/services/logger.js', () => ({
      default: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    }));
    // The reset above gave the checker a fresh database module: point it at a database of its own.
    const { addJobs, createTestDb } = await import('../../helpers/testDb.js');
    db = await createTestDb();
    await addJobs('job-1');
    const runActiveChecker = (await import('../../../lib/services/listings/listingActiveService.js')).default;

    for (let i = 0; i < 20; i++) await addListing(`flatfox-${i}`, { provider: 'flatfox' });
    await addListing('immowelt-1');

    await runActiveChecker({ limit: 10, hostGapMs: 0 });

    expect((await rowOf('immowelt-1')).last_checked_at).not.toBeNull();
  });

  describe('failure streaks', () => {
    it('re-probes a listing with a failure streak after a day instead of a week', async () => {
      await addListing('flaky', { lastCheckedAt: NOW - 2 * DAY, failures: 3 });
      await addListing('healthy', { lastCheckedAt: NOW - 2 * DAY });
      // The streak has to reach the limit in days, otherwise a blocked portal keeps a dead listing
      // alive for months. A listing nobody had trouble with stays on the seven-day window.
      expect(await dueIds()).toEqual(['flaky']);
    });

    it('leaves a freshly failed listing alone until the retry window passes', async () => {
      await addListing('failed-an-hour-ago', { lastCheckedAt: NOW - 60 * 60 * 1000, failures: 1 });
      expect(await dueIds()).toEqual([]);
    });

    it('stops probing a listing that already reached the failure limit', async () => {
      // The checker deactivates those, so seeing one here means something went wrong - it must not
      // keep costing requests either way.
      await addListing('exhausted', { lastCheckedAt: NOW - 30 * DAY, failures: 10 });
      expect(await dueIds()).toEqual([]);
    });

    it('honours a custom retry window', async () => {
      await addListing('flaky', { lastCheckedAt: NOW - 2 * DAY, failures: 1 });
      expect(await dueIds({ failureRetryMs: 7 * DAY })).toEqual([]);
      expect(await dueIds({ failureRetryMs: DAY })).toEqual(['flaky']);
    });
  });

  describe('recordActiveCheckFailures', () => {
    it('counts one more failure and stops the listing from being due again today', async () => {
      await addListing('flaky');
      expect(await listingsStorage.recordActiveCheckFailures(['flaky'], { checkedAt: NOW })).toEqual([]);
      expect((await rowOf('flaky')).active_check_failures).toBe(1);
      expect(await dueIds()).toEqual([]);
    });

    it('reports a listing whose streak reached the limit', async () => {
      await addListing('done-for', { failures: 9 });
      expect(await listingsStorage.recordActiveCheckFailures(['done-for'], { checkedAt: NOW })).toEqual(['done-for']);
    });

    it('honours a custom limit', async () => {
      await addListing('flaky', { failures: 1 });
      expect(await listingsStorage.recordActiveCheckFailures(['flaky'], { checkedAt: NOW, failureLimit: 2 })).toEqual([
        'flaky',
      ]);
    });

    it('handles a batch beyond the SQLite parameter limit', async () => {
      const ids = [];
      for (let i = 0; i < 1500; i++) {
        await addListing(`bulk-${i}`, { failures: 9 });
        ids.push(`bulk-${i}`);
      }
      expect(await listingsStorage.recordActiveCheckFailures(ids, { checkedAt: NOW })).toHaveLength(1500);
    });

    it('is a no-op for an empty list', async () => {
      expect(await listingsStorage.recordActiveCheckFailures([])).toEqual([]);
    });
  });

  describe('deactivateListings', () => {
    it('stamps when the listing went offline, which starts the retention period', async () => {
      await addListing('gone');
      await listingsStorage.deactivateListings(['gone'], NOW);
      expect(await rowOf('gone')).toMatchObject({ is_active: 0, inactive_since: NOW, active_check_failures: 0 });
    });

    it('keeps the original timestamp when a listing is deactivated again', async () => {
      await addListing('gone');
      await listingsStorage.deactivateListings(['gone'], NOW - 10 * DAY);
      await listingsStorage.deactivateListings(['gone'], NOW);
      // Otherwise a second sighting would hand an already-expired listing a fresh grace period.
      expect((await rowOf('gone')).inactive_since).toBe(NOW - 10 * DAY);
    });
  });

  describe('markListingsChecked', () => {
    it('stops a listing from coming back as due', async () => {
      await addListing('probed');
      await listingsStorage.markListingsChecked(['probed'], NOW);
      expect(await dueIds()).toEqual([]);
    });

    it('clears the failure streak, because the probe answered this time', async () => {
      await addListing('recovered', { failures: 4 });
      await listingsStorage.markListingsChecked(['recovered'], NOW);
      expect((await rowOf('recovered')).active_check_failures).toBe(0);
    });

    it('handles a batch beyond the SQLite parameter limit', async () => {
      const ids = [];
      for (let i = 0; i < 1500; i++) {
        await addListing(`bulk-${i}`);
        ids.push(`bulk-${i}`);
      }
      await listingsStorage.markListingsChecked(ids, NOW);
      expect(await dueIds({ limit: 5000 })).toEqual([]);
    });

    it('is a no-op for an empty list', async () => {
      expect(await listingsStorage.markListingsChecked([])).toBeUndefined();
    });
  });
});
