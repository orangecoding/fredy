/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';

let db;

/**
 * The point of hydration is that everything downstream of jobStorage - notify.js, the pipeline,
 * the tracker - keeps seeing the shape it always saw. These tests assert exactly that.
 */
describe('jobStorage notification adapter hydration', () => {
  let jobStorage;
  let channelStorage;
  let channelId;

  beforeEach(async () => {
    vi.resetModules();
    const { addUsers, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addUsers('u1');
    channelStorage = await import('../../lib/services/storage/configuredAdapterStorage.js');
    jobStorage = await import('../../lib/services/storage/jobStorage.js');

    channelId = await channelStorage.upsertChannel({
      userId: 'u1',
      adapterId: 'telegram',
      name: 'Family chat',
      fields: { token: 'tok', chatId: '123' },
    });
  });

  const addJob = async (id, refs) =>
    await jobStorage.upsertJob({
      jobId: id,
      userId: 'u1',
      name: `job ${id}`,
      provider: [],
      notificationAdapter: refs,
      enabled: true,
    });

  it('resolves a reference into the shape notify.js expects', async () => {
    await addJob('j1', [{ configuredAdapterId: channelId }]);

    const adapters = (await jobStorage.getJob('j1')).notificationAdapter;
    expect(adapters).toEqual([
      { id: 'telegram', name: 'Family chat', fields: { token: 'tok', chatId: '123' }, configuredAdapterId: channelId },
    ]);
  });

  it('hydrates on getJobs and queryJobs too', async () => {
    await addJob('j1', [{ configuredAdapterId: channelId }]);

    expect((await jobStorage.getJobs({ includeDisabled: true }))[0].notificationAdapter[0].id).toBe('telegram');
    expect((await jobStorage.queryJobs({ userId: 'u1' })).result[0].notificationAdapter[0].id).toBe('telegram');
  });

  it('shows the same channel to two jobs, and follows an edit', async () => {
    await addJob('j1', [{ configuredAdapterId: channelId }]);
    await addJob('j2', [{ configuredAdapterId: channelId }]);

    await channelStorage.upsertChannel({
      id: channelId,
      userId: 'u1',
      adapterId: 'telegram',
      name: 'Family chat',
      fields: { token: 'rotated', chatId: '123' },
    });

    for (const jobId of ['j1', 'j2']) {
      expect((await jobStorage.getJob(jobId)).notificationAdapter[0].fields.token).toBe('rotated');
    }
  });

  it('drops a reference whose channel was deleted instead of returning a hole', async () => {
    await addJob('j1', [{ configuredAdapterId: channelId }, { configuredAdapterId: 'gone' }]);
    expect((await jobStorage.getJob('j1')).notificationAdapter).toHaveLength(1);
  });

  it('lets one job hold two channels of the same adapter type', async () => {
    const second = await channelStorage.upsertChannel({
      userId: 'u1',
      adapterId: 'telegram',
      name: 'Work chat',
      fields: { token: 'tok', chatId: '999' },
    });
    await addJob('j1', [{ configuredAdapterId: channelId }, { configuredAdapterId: second }]);

    const adapters = (await jobStorage.getJob('j1')).notificationAdapter;
    expect(adapters).toHaveLength(2);
    expect(adapters.map((a) => a.id)).toEqual(['telegram', 'telegram']);
    expect(adapters.map((a) => a.name).sort()).toEqual(['Family chat', 'Work chat']);
  });

  it('returns an empty list for a job with no channels', async () => {
    await addJob('j1', []);
    expect((await jobStorage.getJob('j1')).notificationAdapter).toEqual([]);
  });

  it('stores exactly the references it was handed', async () => {
    await addJob('j1', [{ configuredAdapterId: channelId }]);
    const stored = (await db.get(`SELECT notification_adapter FROM jobs WHERE id = 'j1'`)).notification_adapter;
    expect(JSON.parse(stored)).toEqual([{ configuredAdapterId: channelId }]);
  });

  /**
   * `upsertJob` always serialises `notificationAdapter` into a valid JSON array, so these shapes
   * can only reach the column some other way (hand edit, a future writer, corruption). We write
   * them straight into the table with a prepared statement to simulate that, bypassing `upsertJob`
   * entirely.
   */
  describe('malformed notification_adapter column', () => {
    const insertRawJob = async (id, notificationAdapterRaw) =>
      await db.execute(
        `INSERT INTO jobs (id, user_id, enabled, name, blacklist, provider, notification_adapter, shared_with_user, spatial_filter, spec_filter, deal_type, last_run_at)
           VALUES (@id, @userId, 1, @name, '[]', '[]', @notificationAdapter, '[]', NULL, NULL, 'rent', NULL)`,
        { id, userId: 'u1', name: `job ${id}`, notificationAdapter: notificationAdapterRaw },
      );

    it.each([
      ['a JSON object', '{}'],
      ['an object that looks like a single reference', '{"configuredAdapterId":"c1"}'],
      ['a JSON string', '"a string"'],
      ['a JSON number', '123'],
      ['invalid JSON', '{not json'],
    ])('does not throw on %s, and hydrates to an empty list', async (_label, raw) => {
      await insertRawJob('bad', raw);
      await expect(jobStorage.getJob('bad')).resolves.toBeDefined();
      expect((await jobStorage.getJob('bad')).notificationAdapter).toEqual([]);
    });

    it('keeps the valid reference in a mixed array alongside null and a bare string', async () => {
      await insertRawJob('mixed', JSON.stringify([null, 'not-a-ref', { configuredAdapterId: channelId }]));

      await expect(jobStorage.getJob('mixed')).resolves.toBeDefined();
      expect((await jobStorage.getJob('mixed')).notificationAdapter).toEqual([
        {
          id: 'telegram',
          name: 'Family chat',
          fields: { token: 'tok', chatId: '123' },
          configuredAdapterId: channelId,
        },
      ]);
    });

    it('does not let one malformed row take down getJobs for the rest of the batch', async () => {
      await insertRawJob('bad', '{}');
      await addJob('good', [{ configuredAdapterId: channelId }]);

      await expect(jobStorage.getJobs({ includeDisabled: true })).resolves.toBeDefined();
      const jobs = await jobStorage.getJobs({ includeDisabled: true });
      expect(jobs.find((j) => j.id === 'bad').notificationAdapter).toEqual([]);
      expect(jobs.find((j) => j.id === 'good').notificationAdapter[0].id).toBe('telegram');
    });

    it('does not let one malformed row take down queryJobs for the rest of the batch', async () => {
      await insertRawJob('bad', '{}');
      await addJob('good', [{ configuredAdapterId: channelId }]);

      await expect(jobStorage.queryJobs({ userId: 'u1' })).resolves.toBeDefined();
      const { result } = await jobStorage.queryJobs({ userId: 'u1' });
      expect(result.find((j) => j.id === 'bad').notificationAdapter).toEqual([]);
      expect(result.find((j) => j.id === 'good').notificationAdapter[0].id).toBe('telegram');
    });
  });
});
