/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * One thing at a time that takes the database as a whole: a migration, a backup or a restore. Each
 * would read or replace the database under another.
 */

/** Thrown when another of them runs; routes answer 409. */
export class BusyError extends Error {
  /** @param {string} holder - What runs: 'migration', 'backup' or 'restore'. */
  constructor(holder) {
    super(`Fredy is busy with a database ${holder}. Try again once it is done.`);
    this.holder = holder;
  }
}

/** @type {string | null} */
let holder = null;

/**
 * @param {'migration' | 'backup' | 'restore'} kind
 * @returns {() => void} releases the lock; calling it again does nothing
 * @throws {BusyError}
 */
export function acquireDatabaseLock(kind) {
  if (holder != null) throw new BusyError(holder);
  holder = kind;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holder = null;
  };
}

/** @returns {string | null} what holds the lock now */
export function databaseLockHolder() {
  return holder;
}
