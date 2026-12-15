/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A listing's pictures: the first one as bytes, the rest of the gallery as deflated urls, written
 * with the listing itself where the provider already had them.
 */
describe('listing media storage', () => {
  let db;
  let media;
  let listingsStorage;

  beforeEach(async () => {
    vi.resetModules();
    const { addJobs, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addJobs('job');

    vi.doMock('../../lib/services/similarity-check/similarityCache.js', () => ({ removeEntry: vi.fn() }));
    media = await import('../../lib/services/storage/listingMediaStorage.js');
    listingsStorage = await import('../../lib/services/storage/listingsStorage.js');
  });

  const addListing = async (id, imageUrl = `https://pics.test/${id}/0.jpg`) =>
    await db.execute(`INSERT INTO listings (id, hash, job_id, image_url) VALUES (?, ?, 'job', ?)`, [id, id, imageUrl]);

  const gallery = (count) =>
    Array.from({ length: count }, (_, index) => ({
      url: `https://pictures.immobilienscout24.de/listings/ba3969a3-72d1-4094-b026-ec9476786b82-20638873${index}.jpg/ORIG/resize/1500x1000/format/webp/quality/80`,
    }));

  describe('gallery', () => {
    it('round-trips, without the picture the listing already shows', async () => {
      await addListing('l1', 'https://pics.test/first.jpg');
      const images = [
        { url: 'https://pics.test/first.jpg' },
        { url: 'https://pics.test/second.jpg', caption: 'Küche' },
        { url: 'https://pics.test/plan.jpg', caption: 'Grundriss EG', floorPlan: true },
      ];

      expect(await media.storeListingGallery('l1', images, 'https://pics.test/first.jpg')).toBe(true);

      expect(await media.getListingGallery('l1')).toEqual([
        { url: 'https://pics.test/plan.jpg', caption: 'Grundriss EG', floorPlan: true },
        { url: 'https://pics.test/second.jpg', caption: 'Küche' },
      ]);
    });

    it('leaves out the first picture even when the detail page asks for another size of it', async () => {
      const search =
        'https://pictures.immobilienscout24.de/listings/ba3969a3-72d1-4094-b026-ec9476786b82-2063887398.jpg/ORIG/resize/800x600>/format/webp/quality/80';
      const expose = (id) =>
        `https://pictures.immobilienscout24.de/listings/${id}.jpg/ORIG/resize/1500x1000/format/webp/quality/80`;
      await addListing('l1', search);

      await media.storeListingGallery(
        'l1',
        [{ url: expose('ba3969a3-72d1-4094-b026-ec9476786b82-2063887398') }, { url: expose('second') }],
        search,
      );

      expect(await media.getListingGallery('l1', search)).toEqual([{ url: expose('second') }]);
    });

    it('reads a gallery stored with the first picture still in it without that picture', async () => {
      await addListing('l1', 'https://cdn.expose.vonovia.de/DeuWo-1.jpg?width=324&crop=4:3');
      await db.execute(`INSERT INTO listing_media (listing_id, gallery, created_at) VALUES ('l1', ?, 1)`, [
        media.encodeGallery([
          { url: 'https://cdn.expose.vonovia.de/DeuWo-1.jpg?width=960' },
          { url: 'https://cdn.expose.vonovia.de/DeuWo-2.jpg?width=960' },
        ]),
      ]);

      expect(
        await media.getListingGallery('l1', 'https://cdn.expose.vonovia.de/DeuWo-1.jpg?width=324&crop=4:3'),
      ).toEqual([{ url: 'https://cdn.expose.vonovia.de/DeuWo-2.jpg?width=960' }]);
      // A refetch rewrites it without the duplicate, so storage stops carrying it too.
      expect(
        await media.storeListingGallery(
          'l1',
          [
            { url: 'https://cdn.expose.vonovia.de/DeuWo-1.jpg?width=960' },
            { url: 'https://cdn.expose.vonovia.de/DeuWo-2.jpg?width=960' },
          ],
          'https://cdn.expose.vonovia.de/DeuWo-1.jpg?width=324&crop=4:3',
        ),
      ).toBe(false);
    });

    it('stores the urls in a fraction of their JSON', async () => {
      await addListing('l1');
      const images = gallery(16);
      await media.storeListingGallery('l1', images, null);

      const stored = (await db.get(`SELECT gallery FROM listing_media WHERE listing_id = 'l1'`)).gallery;
      expect(stored.length).toBeLessThan(JSON.stringify(images).length / 3);
    });

    it('never wipes a stored gallery with an empty one, and does not rewrite an unchanged one', async () => {
      await addListing('l1');
      await media.storeListingGallery('l1', gallery(3), null);

      expect(await media.storeListingGallery('l1', [], null)).toBe(false);
      expect(await media.storeListingGallery('l1', undefined, null)).toBe(false);
      expect(await media.storeListingGallery('l1', gallery(3), null)).toBe(false);
      expect(await media.getListingGallery('l1')).toHaveLength(3);

      expect(await media.storeListingGallery('l1', gallery(4), null)).toBe(true);
      expect(await media.getListingGallery('l1')).toHaveLength(4);
    });

    it('reads an unreadable gallery as none rather than failing the listing', async () => {
      await addListing('l1');
      await db.execute(`INSERT INTO listing_media (listing_id, gallery, created_at) VALUES ('l1', ?, 1)`, [
        Buffer.from('not deflated at all'),
      ]);

      expect(await media.getListingGallery('l1')).toEqual([]);
      expect(await media.getListingGallery('unknown')).toEqual([]);
      expect(media.decodeGallery(null)).toEqual([]);
    });
  });

  describe('first picture', () => {
    it('is served from the database once kept, and the portal url is still known', async () => {
      await addListing('l1', 'https://pics.test/first.jpg');
      const bytes = Buffer.from('RIFF\0\0\0\0WEBPVP8 ');

      await media.storeListingPreview('l1', bytes, 'image/webp');

      expect(await media.getListingPicture('l1')).toEqual({
        imageUrl: 'https://pics.test/first.jpg',
        content: bytes,
        mimeType: 'image/webp',
        failedAt: null,
      });
      expect(await media.getPreviewState('l1')).toEqual({ hasPreview: true, failedAt: null });
    });

    it('answers with the portal url for a listing whose picture is not kept yet', async () => {
      await addListing('l1', 'https://pics.test/first.jpg');

      expect(await media.getListingPicture('l1')).toEqual({
        imageUrl: 'https://pics.test/first.jpg',
        content: null,
        mimeType: null,
        failedAt: null,
      });
      expect(await media.getPreviewState('l1')).toEqual({ hasPreview: false, failedAt: null });
      expect(await media.getListingPicture('unknown')).toBeNull();
    });

    it('remembers a failure, and forgets it once the picture is kept', async () => {
      await addListing('l1');

      await media.markListingPreviewFailed('l1', 1234);
      expect(await media.getPreviewState('l1')).toEqual({ hasPreview: false, failedAt: 1234 });

      await media.storeListingPreview('l1', Buffer.from([0xff, 0xd8, 0xff]), 'image/jpeg');
      expect(await media.getPreviewState('l1')).toEqual({ hasPreview: true, failedAt: null });
    });

    it('keeps the gallery when the picture arrives, and the picture when the gallery does', async () => {
      await addListing('l1');
      await media.storeListingGallery('l1', gallery(2), null);
      await media.storeListingPreview('l1', Buffer.from([0xff, 0xd8, 0xff]), 'image/jpeg');
      await media.storeListingGallery('l1', gallery(5), null);

      expect(await media.getListingGallery('l1')).toHaveLength(5);
      expect((await media.getPreviewState('l1')).hasPreview).toBe(true);
    });

    it('refuses to keep anything for a listing that is gone', async () => {
      await expect(media.storeListingPreview('ghost', Buffer.from([1]), 'image/jpeg')).rejects.toThrow(/foreign key/i);
    });
  });

  describe('storeListings', () => {
    const listing = (hash, overrides = {}) => ({
      id: hash,
      price: 900,
      currency: 'EUR',
      size: 50,
      rooms: 2,
      title: `Flat ${hash}`,
      image: `https://pics.test/${hash}/0.jpg`,
      description: 'nice',
      address: 'Bahlenstraße 1, Düsseldorf',
      link: `https://example.com/${hash}`,
      ...overrides,
    });

    it('writes the gallery a provider already loaded together with the listing', async () => {
      const items = [
        listing('with', {
          images: [{ url: 'https://pics.test/with/0.jpg' }, { url: 'https://pics.test/with/1.jpg' }],
        }),
        listing('without'),
      ];

      await listingsStorage.storeListings('job', 'immoscout', items);

      const [withGallery, without] = items;
      expect(await media.getListingGallery(withGallery.id)).toEqual([{ url: 'https://pics.test/with/1.jpg' }]);
      expect(await media.getListingGallery(without.id)).toEqual([]);
      expect((await db.get(`SELECT COUNT(*) AS total FROM listing_media`)).total).toBe(1);
    });
  });
});
