/*
 * Copyright (c) 2027 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import db from './db.js';

/**
 * Find the Fredy user attached to an OIDC issuer/subject pair.
 *
 * @param {string} issuer
 * @param {string} subject
 * @returns {Promise<string|null>}
 */
export async function getUserIdByIdentity(issuer, subject) {
  const row = await db.get(
    `SELECT user_id AS "userId" FROM user_oidc_identity WHERE issuer = @issuer AND subject = @subject LIMIT 1`,
    { issuer, subject },
  );
  return row?.userId ?? null;
}

/**
 * Attach an identity only if neither the external identity nor the Fredy user is already linked.
 *
 * @param {{ userId: string, issuer: string, subject: string }} identity
 * @returns {Promise<boolean>} True when this identity is now attached to this user.
 */
export async function linkIdentity({ userId, issuer, subject }) {
  await db.execute(
    `INSERT INTO user_oidc_identity (user_id, issuer, subject, created_at)
     VALUES (@userId, @issuer, @subject, @createdAt)
     ON CONFLICT DO NOTHING`,
    { userId, issuer, subject, createdAt: Date.now() },
  );
  return (await getUserIdByIdentity(issuer, subject)) === userId;
}
