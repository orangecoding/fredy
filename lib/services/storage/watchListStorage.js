/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import db from './db.js';
import { nanoid } from 'nanoid';

/**
 * Create a watch entry. Idempotent due to unique index (listing_id, user_id).
 * @param {string} listingId
 * @param {string} userId
 * @returns {{created:boolean}}
 */
export const createWatch = async (listingId, userId) => {
  if (!listingId || !userId) return { created: false };
  try {
    await db.execute(
      `INSERT INTO watch_list (id, listing_id, user_id)
       VALUES (@id, @listing_id, @user_id)
       ON CONFLICT(listing_id, user_id) DO NOTHING`,
      { id: nanoid(), listing_id: listingId, user_id: userId },
    );
    // check whether it exists now
    const row = await db.query(
      `SELECT 1 AS ok FROM watch_list WHERE listing_id = @listing_id AND user_id = @user_id LIMIT 1`,
      { listing_id: listingId, user_id: userId },
    );
    return { created: row.length > 0 };
  } catch {
    return { created: false };
  }
};

/**
 * Delete a watch entry.
 * @param {string} listingId
 * @param {string} userId
 * @returns {{deleted:boolean}}
 */
export const deleteWatch = async (listingId, userId) => {
  if (!listingId || !userId) return { deleted: false };
  const res = await db.execute(`DELETE FROM watch_list WHERE listing_id = @listing_id AND user_id = @user_id`, {
    listing_id: listingId,
    user_id: userId,
  });
  return { deleted: Boolean(res?.changes) };
};

/**
 * Ensure a watch entry exists. Does not toggle; safe to call when row may already exist.
 * Used by the status endpoint to auto-watch a listing when a status is set.
 * @param {string} listingId
 * @param {string} userId
 * @returns {{watched:boolean}}
 */
export const ensureWatch = async (listingId, userId) => {
  if (!listingId || !userId) return { watched: false };
  const { created } = await createWatch(listingId, userId);
  if (created) return { watched: true };
  const exists =
    (
      await db.query(`SELECT 1 AS ok FROM watch_list WHERE listing_id = @listing_id AND user_id = @user_id LIMIT 1`, {
        listing_id: listingId,
        user_id: userId,
      })
    ).length > 0;
  return { watched: exists };
};

/**
 * Toggle a watch entry. If exists -> delete, otherwise create.
 * @param {string} listingId
 * @param {string} userId
 * @returns {{watched:boolean}}
 */
export const toggleWatch = async (listingId, userId) => {
  if (!listingId || !userId) return { watched: false };
  const exists =
    (
      await db.query(`SELECT 1 AS ok FROM watch_list WHERE listing_id = @listing_id AND user_id = @user_id LIMIT 1`, {
        listing_id: listingId,
        user_id: userId,
      })
    ).length > 0;
  if (exists) {
    await deleteWatch(listingId, userId);
    return { watched: false };
  }
  await createWatch(listingId, userId);
  return { watched: true };
};
