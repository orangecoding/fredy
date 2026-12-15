/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';
import path from 'path';

/*
 * A listing the user adds by URL goes through `ingest()`, the tail of a job run. Against a real
 * schema, because what matters is the row: stored under the job, marked as added by hand, not
 * announced, and still the one row after the job's next run finds the same advert, whether under
 * the same hash or a new one.
 */

const root = path.resolve('.');
const JOB = {
  id: 'job-1',
  userId: 'user-1',
  notificationAdapter: [{ id: 'console' }],
  // Would exclude the advert below on a run. A listing the user picked is not filtered.
  specFilter: { maxPrice: 100 },
};
const LINK = 'https://www.kleinanzeigen.de/s-anzeige/flat/123';

let db;
let notify;
let Fredy;
let NoNewListingsWarning;
let similarity;

beforeEach(async () => {
  vi.resetModules();
  vi.doMock(root + '/lib/services/storage/settingsStorage.js', async (importOriginal) => ({
    ...(await importOriginal()),
    getSettings: async () => ({ priceChangeThresholdPercent: 0 }),
    getUserSettings: () => ({ language: 'en' }),
  }));
  vi.doMock(root + '/lib/services/storage/jobStorage.js', () => ({ getJob: () => JOB }));
  vi.doMock(root + '/lib/notification/notify.js', () => ({ send: vi.fn(() => []), sendPriceChange: vi.fn(() => []) }));
  vi.doMock(root + '/lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));
  vi.doMock(root + '/lib/services/listings/previewCaptureQueue.js', () => ({ enqueuePreviewCapture: vi.fn() }));

  // The job and its user are not what is under test, but the schema wants them to exist.
  db = await (await import(root + '/test/helpers/testDb.js')).createTestDb();
  await db.execute(`INSERT INTO users (id, username, password) VALUES ('user-1', 'user-1', 'x')`);
  await db.execute(`INSERT INTO jobs (id, user_id, name) VALUES ('job-1', 'user-1', 'Job')`);

  notify = await import(root + '/lib/notification/notify.js');
  Fredy = (await import(root + '/lib/FredyPipelineExecutioner.js')).default;
  ({ NoNewListingsWarning } = await import(root + '/lib/errors.js'));
  similarity = { checkAndAddEntry: vi.fn(() => true) };
});

const advert = (hash, price, overrides = {}) => ({
  id: hash,
  price,
  size: 60,
  rooms: 2,
  title: 'Flat',
  address: 'Hauptstrasse 1',
  link: LINK,
  // Located already, so no geocode is attempted.
  latitude: 52.5,
  longitude: 13.4,
  ...overrides,
});
const pipeline = () =>
  new Fredy({ priceTracking: { selector: '.price' } }, JOB, 'kleinanzeigen', similarity, undefined);
const rows = async () => await db.query(`SELECT hash, price, added_manually, manually_deleted, job_id FROM listings`);

describe('the currency of a stored listing', () => {
  const ingestAs = (providerId, link) =>
    new Fredy({}, JOB, providerId, similarity, undefined).ingest([advert('hash-1', 1440, { link })]);
  const storedCurrency = async () => (await db.get(`SELECT currency FROM listings`)).currency;

  it('comes from the provider that found it', async () => {
    const [stored] = await ingestAs('flatfox', 'https://flatfox.ch/en/flat/1/');

    expect(stored.currency).toBe('CHF');
    expect(await storedCurrency()).toBe('CHF');
  });

  it('follows the site, for a provider that prices differently per country', async () => {
    await ingestAs('betterhomes', 'https://www.betterhomes.ch/de/immobilie-suchen/detail/objectId/1');

    expect(await storedCurrency()).toBe('CHF');
  });

  it('is the euro for everyone else', async () => {
    await ingestAs('kleinanzeigen', LINK);

    expect(await storedCurrency()).toBe('EUR');
  });
});

describe('ingest', () => {
  it('stores the listing under the job, marked, unfiltered and unannounced', async () => {
    const [stored] = await pipeline().ingest([advert('hash-800', 800, { addedManually: true })]);

    expect(await rows()).toEqual([
      { hash: 'hash-800', price: 800, added_manually: 1, manually_deleted: 0, job_id: 'job-1' },
    ]);
    expect((await db.get(`SELECT id FROM listings`)).id).toBe(stored.id);
    expect(notify.send).not.toHaveBeenCalled();
  });

  it('tells the similarity cache about it, and keeps it whatever the cache says', async () => {
    await pipeline().ingest([advert('hash-800', 800, { addedManually: true })]);

    expect(similarity.checkAndAddEntry).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: 'job-1', provider: 'kleinanzeigen', title: 'Flat', price: 800 }),
    );
    expect((await rows())[0].manually_deleted).toBe(0);
  });

  it('is not found again by the next run under the same hash', async () => {
    await pipeline().ingest([advert('hash-800', 800, { addedManually: true })]);

    await expect(pipeline()._findNew([advert('hash-800', 800)])).rejects.toThrow(NoNewListingsWarning);
  });

  it('is recognised by its link when the next run sees it at another price, and keeps its mark', async () => {
    await pipeline().ingest([advert('hash-800', 800, { addedManually: true })]);

    await expect(pipeline()._splitOffPriceChanges([advert('hash-750', 750)])).rejects.toBeInstanceOf(
      NoNewListingsWarning,
    );
    expect(await rows()).toEqual([
      { hash: 'hash-750', price: 750, added_manually: 1, manually_deleted: 0, job_id: 'job-1' },
    ]);
  });
});
