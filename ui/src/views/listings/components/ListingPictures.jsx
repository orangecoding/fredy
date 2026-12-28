/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Image, ImagePreview, Typography } from '@douyinfe/semi-ui-19';
import { IconMaximize } from '@douyinfe/semi-icons';

import ListingPhoto from '../../../components/listings/ListingPhoto.jsx';
import {
  galleryPictures,
  galleryOwnsArrowKeys,
  pictureIndexForKey,
} from '../../../services/listings/listingPictures.js';
import { useTranslation } from '../../../services/i18n/i18n.jsx';

import './ListingPictures.less';

const { Text } = Typography;

/**
 * The pictures of a listing: the selected one large, every one of them as a thumbnail underneath,
 * and all of them in a full-screen viewer.
 *
 * The first picture comes from Fredy's own route and is the copy kept in the database; the rest are
 * the portal's urls the provider had already loaded. A listing with a single picture, which is every
 * listing found before galleries were kept, looks exactly as the page did before: one picture, no
 * strip.
 *
 * @param {Object} props
 * @param {Object} props.listing A listing as the detail route returns it, `images` included.
 * @returns {JSX.Element}
 */
export default function ListingPictures({ listing }) {
  const t = useTranslation();
  const pictures = useMemo(() => galleryPictures(listing), [listing]);
  const [active, setActive] = useState(0);
  const [viewerOpen, setViewerOpen] = useState(false);
  const gallery = useRef(null);
  const strip = useRef(null);

  // Another listing opens on its own first picture, not on whichever index the last one was left at.
  useEffect(() => {
    setActive(0);
    setViewerOpen(false);
  }, [listing.id]);

  // Scroll only the strip. scrollIntoView would also move the detail page.
  useEffect(() => {
    const row = strip.current;
    const thumb = row?.children[active];
    if (!thumb) return;
    const bounds = row.getBoundingClientRect();
    const item = thumb.getBoundingClientRect();
    if (item.left < bounds.left || item.right > bounds.right) {
      row.scrollLeft += item.left - bounds.left - (bounds.width - item.width) / 2;
    }
  }, [active, pictures.length]);

  useEffect(() => {
    if (pictures.length < 2) return undefined;
    const onKeyDown = (event) => {
      const next = pictureIndexForKey(event, active, pictures.length);
      if (next == null || event.defaultPrevented) return;
      const ownsKeys = galleryOwnsArrowKeys({
        viewerOpen,
        dialogOpen: document.querySelector('.semi-modal-wrap, .semi-sidesheet') != null,
        pageFocused: event.target === document.body,
        galleryFocused: gallery.current.contains(event.target),
      });
      if (!ownsKeys) return;
      event.preventDefault();
      setActive(next);
      if (!viewerOpen && strip.current.contains(event.target)) {
        strip.current.children[next].focus({ preventScroll: true });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewerOpen, active, pictures.length]);

  const current = pictures[active] ?? pictures[0] ?? null;
  const showStrip = pictures.length > 1;

  return (
    <section ref={gallery} className="listing-detail__media listing-detail__sec--media">
      <div className={`listing-detail__image${current == null ? ' listing-detail__image--placeholder' : ''}`}>
        {/* Without a picture, or with one that fails to load, the drawn house every other listing
            view falls back to. The old bitmap said "No image available" in English on a near-white
            card, whatever the language and the theme. */}
        {current == null ? (
          <ListingPhoto src={null} className="listingPictures__placeholder" />
        ) : (
          <Image
            key={current.src}
            src={current.src}
            fallback={<ListingPhoto src={null} className="listingPictures__placeholder" />}
            alt={current.caption || listing.title || t('listing.detail.defaultTitle')}
            style={{ width: '100%', height: '100%' }}
            preview={false}
            onClick={() => setViewerOpen(true)}
          />
        )}
        {/* A plain button rather than a Semi one: it sits on a photograph, so its colours
            are the scrim's and not the theme's, and fighting a component's own palette with
            `!important` to get there is the worse trade. */}
        {current != null && (
          <button
            type="button"
            className="listing-detail__image-expand"
            aria-label={t('listing.detail.expandImage')}
            onClick={() => setViewerOpen(true)}
          >
            <IconMaximize aria-hidden="true" />
          </button>
        )}
        {showStrip && (
          <span className="listingPictures__count" aria-hidden="true">
            {t('listing.detail.pictureCount', { current: String(active + 1), total: String(pictures.length) })}
          </span>
        )}
      </div>
      {current == null && (
        <Text type="tertiary" size="small" className="listing-detail__image-note">
          {t('listing.detail.noImageAlt')}
        </Text>
      )}

      {showStrip && (
        <div ref={strip} className="listingPictures__strip" role="group" aria-label={t('listing.detail.picturesLabel')}>
          {pictures.map((picture, index) => (
            <button
              type="button"
              key={picture.src}
              className={`listingPictures__thumb${index === active ? ' listingPictures__thumb--active' : ''}`}
              aria-label={t('listing.detail.showPicture', { number: String(index + 1) })}
              aria-pressed={index === active}
              onClick={() => setActive(index)}
            >
              <ListingPhoto src={picture.src} className="listingPictures__thumbPhoto" />
              {picture.floorPlan && <span className="listingPictures__badge">{t('listing.detail.floorPlan')}</span>}
            </button>
          ))}
        </div>
      )}

      {current != null && (
        <ImagePreview
          src={pictures.map((picture) => picture.src)}
          visible={viewerOpen}
          currentIndex={active}
          onChange={setActive}
          onVisibleChange={setViewerOpen}
          infinite={pictures.length > 1}
        />
      )}
    </section>
  );
}
