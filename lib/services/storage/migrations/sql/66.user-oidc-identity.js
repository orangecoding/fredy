/*
 * Copyright (c) 2027 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * One external OIDC identity per Fredy user. The issuer and subject are the stable identity key;
 * usernames are only used for optional, explicitly enabled account linking.
 *
 * @param {{ execute: Function }} tx
 * @returns {Promise<void>}
 */
export async function up(tx) {
  await tx.execute(`
    CREATE TABLE user_oidc_identity (
      user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      issuer     TEXT NOT NULL,
      subject    TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      UNIQUE (issuer, subject)
    )
  `);
}
