/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';
import path from 'path';

/*
 * A price-tracked provider hashes the advert id with the price, so a cheaper advert arrives under a
 * hash nobody stored. Against a real schema, because what matters is what lands in the rows: one
 * row per advert, the new price on it, and one notification for the change, whichever of the scrape
 * and the price tracker sees it first.
 */

const root = path.resolve('.');
const JOB = { id: 'job-1', userId: 'user-1', notificationAdapter: [{ id: 'console' }] };
const LINK = 'https://www.kleinanzeigen.de/s-anzeige/flat/123';

let db;
let storage;
let notify;
let Fredy;
let NoNewListingsWarning;
let job;

beforeEach(async () => {
  job = { ...JOB };
  vi.resetModules();
  vi.doMock(root + '/lib/services/storage/settingsStorage.js', async (importOriginal) => ({
    ...(await importOriginal()),
    getSettings: async () => ({ priceChangeThresholdPercent: 0 }),
    getUserSettings: () => ({ language: 'en' }),
  }));
  vi.doMock(root + '/lib/services/storage/jobStorage.js', () => ({ getJob: () => job }));
  vi.doMock(root + '/lib/notification/notify.js', () => ({ send: vi.fn(() => []), sendPriceChange: vi.fn(() => []) }));
  vi.doMock(root + '/lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));

  storage = await import(root + '/lib/services/storage/listingsStorage.js');
  // The job and its user are not what is under test, but the schema wants them to exist.
  db = await (await import(root + '/test/helpers/testDb.js')).createTestDb();
  await db.execute(`INSERT INTO users (id, username, password) VALUES ('user-1', 'user-1', 'x')`);
  await db.execute(`INSERT INTO jobs (id, user_id, name) VALUES ('job-1', 'user-1', 'Job')`);

  notify = await import(root + '/lib/notification/notify.js');
  Fredy = (await import(root + '/lib/FredyPipelineExecutioner.js')).default;
  ({ NoNewListingsWarning } = await import(root + '/lib/errors.js'));
});

const advert = (hash, price, overrides = {}) => ({
  id: hash,
  price,
  currency: 'EUR',
  size: 60,
  rooms: 2,
  title: 'Flat',
  address: 'Hauptstrasse 1',
  link: LINK,
  ...overrides,
});
const pipeline = (providerConfig = { priceTracking: { selector: '.price' } }) =>
  new Fredy(providerConfig, job, 'kleinanzeigen', { checkAndAddEntry: () => false }, undefined);
const rows = async () => await db.query(`SELECT hash, price, previous_price FROM listings`);

describe('a stored advert at a new price', () => {
  it('keeps tracking an excluded advert while rejecting new adverts in the excluded location', async () => {
    job.excludedLocations = ['Neukölln'];
    await storage.storeListings(JOB.id, 'kleinanzeigen', [advert('hash-800', 800, { address: 'Berlin Neukölln' })]);
    await db.execute(`UPDATE listings SET last_price_check_at = 1`);
    const fetchDetails = vi.fn(async (item) => item);
    const execution = pipeline({
      url: 'https://www.kleinanzeigen.de/search',
      priceTracking: { selector: '.price' },
      getListings: async () => [
        advert('hash-750', 750, { address: 'Berlin Neukölln' }),
        advert('hash-new', 700, { address: 'Berlin Neukölln', link: LINK + '-new' }),
      ],
      normalize: (item) => item,
      filter: () => true,
      requiredFieldNames: ['id', 'title', 'link'],
      fetchDetails,
    });

    await execution.execute();

    expect(await rows()).toEqual([{ hash: 'hash-750', price: 750, previous_price: 800 }]);
    expect(await db.query(`SELECT price, source FROM listing_price_history WHERE source = 'scrape'`)).toEqual([
      { price: 750, source: 'scrape' },
    ]);
    expect((await db.get(`SELECT last_price_check_at FROM listings`)).last_price_check_at).toBeGreaterThan(1);
    expect(fetchDetails).not.toHaveBeenCalled();
    expect(notify.send).not.toHaveBeenCalled();
    expect(notify.sendPriceChange).not.toHaveBeenCalled();
  });

  it('is reported as a price change, not stored and announced a second time', async () => {
    await storage.storeListings(JOB.id, 'kleinanzeigen', [advert('hash-800', 800)]);

    await expect(pipeline()._splitOffPriceChanges([advert('hash-750', 750)])).rejects.toBeInstanceOf(
      NoNewListingsWarning,
    );

    expect(await rows()).toEqual([{ hash: 'hash-750', price: 750, previous_price: 800 }]);
    expect(notify.sendPriceChange).toHaveBeenCalledTimes(1);
    const [provider, [change]] = notify.sendPriceChange.mock.calls[0];
    expect(provider).toBe('kleinanzeigen');
    expect(change.direction).toBe('down');
  });

  it("records a change under the job's own threshold without announcing it", async () => {
    // The instance says every change counts; this job only wants to hear about ten percent and up.
    job.priceChangeThreshold = 10;
    await storage.storeListings(JOB.id, 'kleinanzeigen', [advert('hash-800', 800)]);

    await expect(pipeline()._splitOffPriceChanges([advert('hash-750', 750)])).rejects.toBeInstanceOf(
      NoNewListingsWarning,
    );

    expect(await rows()).toEqual([{ hash: 'hash-750', price: 750, previous_price: 800 }]);
    expect(await db.query(`SELECT price FROM listing_price_history WHERE source = 'scrape'`)).toEqual([{ price: 750 }]);
    expect(notify.sendPriceChange).not.toHaveBeenCalled();
  });

  it('announces the change in the currency stored on the row', async () => {
    await storage.storeListings(JOB.id, 'kleinanzeigen', [advert('hash-800', 800, { currency: 'CHF' })]);

    await expect(pipeline()._splitOffPriceChanges([advert('hash-750', 750)])).rejects.toBeInstanceOf(
      NoNewListingsWarning,
    );

    const [, [change]] = notify.sendPriceChange.mock.calls[0];
    expect(change).toMatchObject({ oldPrice: '800 CHF', newPrice: '750 CHF' });
  });

  it('stays silent when the price tracker already reported it', async () => {
    await storage.storeListings(JOB.id, 'kleinanzeigen', [advert('hash-800', 800)]);
    const [{ id }] = await db.query(`SELECT id FROM listings`);
    await storage.applyPriceChange(id, 750);

    await expect(pipeline()._splitOffPriceChanges([advert('hash-750', 750)])).rejects.toBeInstanceOf(
      NoNewListingsWarning,
    );

    expect(await rows()).toEqual([{ hash: 'hash-750', price: 750, previous_price: 800 }]);
    expect(notify.sendPriceChange).not.toHaveBeenCalled();
  });

  it('notices the price going back, because the row took the current hash', async () => {
    await storage.storeListings(JOB.id, 'kleinanzeigen', [advert('hash-800', 800)]);
    await pipeline()
      ._splitOffPriceChanges([advert('hash-750', 750)])
      .catch(() => {});
    // `_findNew` passes 'hash-800' on again: it is no longer a stored hash.
    await pipeline()
      ._splitOffPriceChanges([advert('hash-800', 800)])
      .catch(() => {});

    expect(await rows()).toEqual([{ hash: 'hash-800', price: 800, previous_price: 750 }]);
    expect(notify.sendPriceChange).toHaveBeenCalledTimes(2);
  });

  it('leaves an advert the user deleted deleted and unreported', async () => {
    await storage.storeListings(JOB.id, 'kleinanzeigen', [advert('hash-800', 800)]);
    await db.execute(`UPDATE listings SET manually_deleted = 1`);

    await expect(pipeline()._splitOffPriceChanges([advert('hash-750', 750)])).rejects.toBeInstanceOf(
      NoNewListingsWarning,
    );

    expect((await rows())[0].price).toBe(800);
    expect(notify.sendPriceChange).not.toHaveBeenCalled();
  });

  it('passes an advert with an unknown link on as new', async () => {
    await storage.storeListings(JOB.id, 'kleinanzeigen', [advert('hash-800', 800)]);
    const other = advert('hash-other', 500, { link: 'https://www.kleinanzeigen.de/s-anzeige/flat/456' });

    expect(await pipeline()._splitOffPriceChanges([advert('hash-750', 750), other])).toEqual([other]);
  });

  it('leaves providers without price tracking alone, whose links may be shared by several adverts', async () => {
    await storage.storeListings(JOB.id, 'kleinanzeigen', [advert('hash-800', 800)]);
    const listings = [advert('hash-750', 750)];

    expect(await pipeline({})._splitOffPriceChanges(listings)).toBe(listings);
    expect((await rows())[0].price).toBe(800);
  });
});
