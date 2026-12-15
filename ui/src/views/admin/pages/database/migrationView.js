/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * What the database assistant works out for itself, kept free of React so it can be tested alone.
 */

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

/** Rows a copy moves in a second, roughly, measured on a laptop. Only for "about 2 minutes". */
const ROWS_PER_SECOND = 1500;

const CANCELLABLE = new Set(['waiting-for-jobs', 'creating', 'migrating', 'copying']);
const ENDED = new Set(['done', 'failed', 'cancelled']);

/**
 * The password of a pasted `postgres://` URL, decoded. The server fills the other fields but never
 * sends a password back, so the page takes it from the URL itself.
 *
 * @param {string} url
 * @returns {string} Empty when the URL has none or is no URL.
 */
export function passwordFromUrl(url) {
  try {
    return decodeURIComponent(new URL(String(url).trim()).password);
  } catch {
    return '';
  }
}

/**
 * The TLS preset for a host, as the server picks it when the config names none: off on this machine
 * (a loopback address or a socket folder), required everywhere else.
 *
 * @param {string} host
 * @returns {'disable' | 'require'}
 */
export function defaultSslMode(host) {
  const trimmed = String(host ?? '').trim();
  return LOCAL_HOSTS.has(trimmed) || trimmed.startsWith('/') ? 'disable' : 'require';
}

/**
 * The PostgreSQL target as the server reads it, from the assistant's form.
 *
 * @param {{host: string, port: string|number, name: string, user: string, password: string,
 *   sslmode: string, sslCa?: string}} form
 * @returns {object}
 */
export function targetBody(form) {
  return {
    client: 'postgres',
    host: form.host.trim(),
    port: Number(form.port),
    name: form.name.trim(),
    user: form.user.trim(),
    password: form.password,
    sslmode: form.sslmode,
    ...(form.sslmode === 'verify-full' && { sslCa: form.sslCa?.trim() }),
  };
}

/**
 * @param {string} folder - `sqlitepath` as conf/config.json has it.
 * @returns {string[]} listings.db and its two sidecar files.
 */
export function sqliteFiles(folder) {
  const file = `${String(folder ?? '/db').replace(/\/+$/, '')}/listings.db`;
  return [file, `${file}-wal`, `${file}-shm`];
}

/**
 * A database the way the pages name it: `user@host:port/name`, or the SQLite file.
 *
 * @param {object} target - As describeTarget gives it.
 * @returns {string}
 */
export function targetLabel(target) {
  if (target?.client === 'sqlite') return sqliteFiles(target.path)[0];
  return `${target.user}@${target.host}:${target.port}/${target.name}`;
}

/**
 * @param {Record<string, number>} progress - Rows copied per table so far.
 * @returns {number}
 */
export function copiedRows(progress) {
  return Object.values(progress).reduce((sum, copied) => sum + copied, 0);
}

/** @param {string} phase */
export function isCancellable(phase) {
  return CANCELLABLE.has(phase);
}

/** @param {{phase: string} | null | undefined} run */
export function isRunning(run) {
  return run != null && !ENDED.has(run.phase);
}

/**
 * Whether the page shows `run`: one in progress, or the end of the run it followed, which it missed
 * while its event stream was down.
 *
 * @param {{id: string, phase: string} | null | undefined} run - As GET /api/admin/database gives it.
 * @param {string | null} followedId - The run the page followed, if any.
 */
export function isWorthFollowing(run, followedId) {
  return run != null && (isRunning(run) || run.id === followedId);
}

/**
 * @param {number} rows
 * @returns {number} Seconds a copy of that many rows takes, roughly.
 */
export function secondsFor(rows) {
  return Math.max(5, Math.round(rows / ROWS_PER_SECOND));
}

/**
 * @param {number} bytes
 * @returns {string} "412 MB", "1.5 KB".
 */
export function formatBytes(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = Number(bytes) || 0;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const shown = value >= 10 || unit === 0 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${shown} ${units[unit]}`;
}
