/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { nanoid } from 'nanoid';

/**
 * Every setting without an id gets one.
 *
 * Migration 14 stored provider_details without an id, and SQLite lets a TEXT primary key be NULL,
 * so every SQLite database that ran it holds that row. PostgreSQL does not take it, and a copy of
 * such a database there stopped at it. On PostgreSQL there is nothing to do.
 *
 * The unique index on name and user_id makes each pair below one row.
 */
export async function up(tx) {
  const rows = await tx.query('SELECT name, user_id AS "userId" FROM settings WHERE id IS NULL');
  for (const { name, userId } of rows) {
    if (userId == null) {
      await tx.execute('UPDATE settings SET id = @id WHERE id IS NULL AND name = @name AND user_id IS NULL', {
        id: nanoid(),
        name,
      });
    } else {
      await tx.execute('UPDATE settings SET id = @id WHERE id IS NULL AND name = @name AND user_id = @userId', {
        id: nanoid(),
        name,
        userId,
      });
    }
  }
}
