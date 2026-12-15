/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * The passkey a user signs in with instead of their password.
 *
 * One per user, so `user_id` is the primary key: a second passkey cannot be stored by accident, and
 * removing it is one row.
 *
 * - `credential_id` is the base64url id the authenticator handed out. A passkey sign-in names no
 *   user, so this is how the server finds the account, and it is unique for that reason.
 * - `public_key` is the COSE public key the signatures are checked with, as bytes.
 * - `counter` is the authenticator's signature counter. Synced passkeys keep it at 0.
 * - `transports` is the JSON array the browser reported (`internal`, `hybrid`, `usb`, ...), handed
 *   back to the browser so it knows where to look for the key.
 * - `rp_id` is the host name the passkey was created on. A passkey only works there, so it is shown
 *   to the user and checked before every use.
 * - `locks_password` is the user's choice to refuse password sign-in. It lives on this row, so
 *   removing the passkey, by the user, an admin or the console reset code, removes the lock with it
 *   and nobody is ever left with neither.
 *
 * `ON DELETE CASCADE` disposes of the row with the user, like the other per-user tables.
 *
 * @param {import('better-sqlite3').Database} db
 * @returns {void}
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_passkey (
      user_id        TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      credential_id  TEXT NOT NULL UNIQUE,
      public_key     BLOB NOT NULL,
      counter        INTEGER NOT NULL DEFAULT 0,
      transports     TEXT,
      rp_id          TEXT NOT NULL,
      created_at     INTEGER NOT NULL,
      last_used_at   INTEGER,
      locks_password INTEGER NOT NULL DEFAULT 0
    );
  `);
}
