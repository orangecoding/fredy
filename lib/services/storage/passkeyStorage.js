/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import db from './db.js';

/**
 * A user's passkey as the server keeps it (see migration 63).
 *
 * @typedef {Object} Passkey
 * @property {string} userId
 * @property {string} credentialId - base64url, as the browser reports it.
 * @property {Uint8Array} publicKey - COSE public key.
 * @property {number} counter
 * @property {string[]} transports
 * @property {string} rpId - Host name the passkey was created on and only works on.
 * @property {number} createdAt
 * @property {number|null} lastUsedAt
 * @property {boolean} locksPassword - Whether password sign-in is refused for this user.
 */

const COLUMNS = `user_id AS "userId", credential_id AS "credentialId", public_key AS "publicKey", counter,
                 transports, rp_id AS "rpId", created_at AS "createdAt", last_used_at AS "lastUsedAt",
                 locks_password AS "locksPassword"`;

/**
 * @param {Object|undefined} row
 * @returns {Passkey|null}
 */
function toPasskey(row) {
  if (row == null) return null;
  let transports = [];
  try {
    transports = row.transports ? JSON.parse(row.transports) : [];
  } catch {
    transports = [];
  }
  return {
    ...row,
    publicKey: new Uint8Array(row.publicKey),
    transports: Array.isArray(transports) ? transports : [],
    locksPassword: !!row.locksPassword,
  };
}

/**
 * The passkey of a user.
 *
 * @param {string} userId
 * @returns {Passkey|null}
 */
export const getPasskeyOfUser = async (userId) =>
  toPasskey((await db.query(`SELECT ${COLUMNS} FROM user_passkey WHERE user_id = @userId`, { userId }))[0]);

/**
 * The passkey a browser presented at sign-in, which names no user.
 *
 * @param {string} credentialId
 * @returns {Passkey|null}
 */
export const getPasskeyByCredentialId = async (credentialId) =>
  toPasskey(
    (
      await db.query(`SELECT ${COLUMNS} FROM user_passkey WHERE credential_id = @credentialId`, {
        credentialId,
      })
    )[0],
  );

/**
 * Store a user's passkey. Refused when they already have one: there is one per user, and the
 * existing one has to be removed first, which needs its own confirmation. Refused as well when
 * another account has this credential id, which only a crafted request can name.
 *
 * @param {string} userId
 * @param {{credentialId: string, publicKey: Uint8Array, counter: number, transports?: string[], rpId: string}} passkey
 * @param {number} [now]
 * @returns {boolean} Whether it was stored.
 */
export const savePasskey = async (
  userId,
  { credentialId, publicKey, counter, transports = [], rpId },
  now = Date.now(),
) =>
  (
    await db.execute(
      `INSERT INTO user_passkey (user_id, credential_id, public_key, counter, transports, rp_id, created_at)
     VALUES (@userId, @credentialId, @publicKey, @counter, @transports, @rpId, @now)
     ON CONFLICT DO NOTHING`,
      {
        userId,
        credentialId,
        publicKey: Buffer.from(publicKey),
        counter,
        transports: JSON.stringify(transports),
        rpId,
        now,
      },
    )
  ).changes === 1;

/**
 * Record a successful use: the authenticator's new signature counter and the time.
 *
 * @param {string} credentialId
 * @param {number} counter
 * @param {number} [now]
 * @returns {void}
 */
export const markPasskeyUsed = async (credentialId, counter, now = Date.now()) => {
  await db.execute(
    `UPDATE user_passkey SET counter = @counter, last_used_at = @now WHERE credential_id = @credentialId`,
    { credentialId, counter, now },
  );
};

/**
 * Turn the refusal of password sign-in on or off. Only possible while the user has a passkey.
 *
 * @param {string} userId
 * @param {boolean} locked
 * @returns {boolean} Whether the user has a passkey, i.e. whether anything was set.
 */
export const setPasswordLock = async (userId, locked) =>
  (
    await db.execute(`UPDATE user_passkey SET locks_password = @locked WHERE user_id = @userId`, {
      userId,
      locked: locked ? 1 : 0,
    })
  ).changes === 1;

/**
 * Whether the user has refused password sign-in.
 *
 * @param {string} userId
 * @returns {boolean}
 */
export const isPasswordLocked = async (userId) =>
  (await db.query(`SELECT 1 FROM user_passkey WHERE user_id = @userId AND locks_password = 1`, { userId })).length > 0;

/**
 * Remove a user's passkey, and with it the lock on password sign-in.
 *
 * @param {string} userId
 * @returns {boolean} Whether there was one.
 */
export const removePasskey = async (userId) =>
  (await db.execute(`DELETE FROM user_passkey WHERE user_id = @userId`, { userId })).changes === 1;
