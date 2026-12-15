/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

/**
 * The cleanup runs plain SQL, so the test points the database facade at a real, migrated test
 * database. That keeps the assertions honest (transactions, ON DELETE CASCADE) without touching
 * the real listings.db.
 */
let db;

const provider = (id) => ({ metaInformation: { id } });

const addJob = async (id, name, providerConfig) =>
  await db.execute(`INSERT INTO jobs (id, user_id, name, provider) VALUES (?, 'job-owner', ?, ?)`, [
    id,
    name,
    JSON.stringify(providerConfig),
  ]);

const addListing = async (id, providerId, jobId = 'job-1') =>
  await db.execute(`INSERT INTO listings (id, provider, job_id) VALUES (?, ?, ?)`, [id, providerId, jobId]);

const providerConfigOf = async (id) =>
  JSON.parse((await db.get(`SELECT provider FROM jobs WHERE id = ?`, [id])).provider);

const listingIds = async () => (await db.query(`SELECT id FROM listings ORDER BY id`)).map((row) => row.id);

describe('providerCleanup', () => {
  let removeObsoleteProviders;

  beforeEach(async () => {
    vi.resetModules();
    const { addUsers, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addUsers('job-owner', 'u1');
    await addJob('job-1', 'Test', [{ id: 'immoscout', url: 'https://example.org' }]);

    ({ removeObsoleteProviders } = await import('../../lib/services/providers/providerCleanup.js'));
  });

  describe('job configs', () => {
    it('removes a provider that no longer exists and keeps the remaining ones', async () => {
      await addJob('job-2', 'Mixed', [{ id: 'immoscout' }, { id: 'immonet', url: 'https://immonet.de' }]);

      const result = await removeObsoleteProviders([provider('immoscout')]);

      expect(await providerConfigOf('job-2')).toEqual([{ id: 'immoscout' }]);
      expect(result.jobsUpdated).toBe(1);
      expect(result.providerConfigsRemoved).toBe(1);
      expect(result.obsoleteProviderIds).toEqual(['immonet']);
    });

    it('empties the config of a job that only used obsolete providers', async () => {
      await addJob('job-2', 'Dead', [{ id: 'immonet' }, { id: 'wohnungsboerse' }]);

      await removeObsoleteProviders([provider('immoscout')]);

      expect(await providerConfigOf('job-2')).toEqual([]);
    });

    it('leaves jobs untouched when every configured provider still exists', async () => {
      const result = await removeObsoleteProviders([provider('immoscout'), provider('immowelt')]);

      expect(await providerConfigOf('job-1')).toEqual([{ id: 'immoscout', url: 'https://example.org' }]);
      expect(result.jobsUpdated).toBe(0);
      expect(result.obsoleteProviderIds).toEqual([]);
    });
  });

  describe('listings', () => {
    it('removes listings of an obsolete provider and keeps the others', async () => {
      await addListing('keep-1', 'immoscout');
      await addListing('drop-1', 'immonet');
      await addListing('drop-2', 'immonet');

      const result = await removeObsoleteProviders([provider('immoscout')]);

      expect(await listingIds()).toEqual(['keep-1']);
      expect(result.listingsRemoved).toBe(2);
      expect(result.obsoleteProviderIds).toEqual(['immonet']);
    });

    it('removes listings that carry no provider at all', async () => {
      await addListing('keep-1', 'immoscout');
      await addListing('orphan-1', null);

      const result = await removeObsoleteProviders([provider('immoscout')]);

      expect(await listingIds()).toEqual(['keep-1']);
      expect(result.listingsRemoved).toBe(1);
      expect(result.obsoleteProviderIds).toEqual(['unknown']);
    });

    it('drops watch list entries of removed listings', async () => {
      await addListing('drop-1', 'immonet');
      await db.execute(`INSERT INTO watch_list (id, listing_id, user_id) VALUES ('w-1', 'drop-1', 'u1')`);

      await removeObsoleteProviders([provider('immoscout')]);

      expect((await db.get(`SELECT COUNT(1) AS c FROM watch_list`)).c).toBe(0);
    });
  });

  it('reports job and listing cleanup together', async () => {
    await addJob('job-2', 'Mixed', [{ id: 'immoscout' }, { id: 'immonet' }]);
    await addListing('drop-1', 'immonet');

    const result = await removeObsoleteProviders([provider('immoscout')]);

    expect(result).toEqual({
      obsoleteProviderIds: ['immonet'],
      jobsUpdated: 1,
      providerConfigsRemoved: 1,
      listingsRemoved: 1,
    });
  });

  it('does nothing when no provider module could be loaded', async () => {
    await addListing('keep-1', 'immoscout');

    const result = await removeObsoleteProviders([]);

    expect(await listingIds()).toEqual(['keep-1']);
    expect(await providerConfigOf('job-1')).toEqual([{ id: 'immoscout', url: 'https://example.org' }]);
    expect(result).toEqual({
      obsoleteProviderIds: [],
      jobsUpdated: 0,
      providerConfigsRemoved: 0,
      listingsRemoved: 0,
    });
  });
});
