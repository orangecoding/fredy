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

/** The TLS modes Fredy connects with, as the server reads them. */
const SSL_MODES = ['disable', 'require', 'verify-full'];

/**
 * The form with the fields a `postgres://` URL names, decoded; a field the URL leaves out is
 * emptied (the port goes back to 5432, TLS back to following the host), since the URL and the
 * fields follow each other. libpq's query parameters `host`, `port`, `user`, `password` and
 * `sslrootcert` are read too: a socket folder can only be written there.
 *
 * @param {string} url
 * @param {object} form
 * @returns {object | null} Null for what is no PostgreSQL URL, or not yet while it is typed.
 */
export function formFromUrl(url, form) {
  let parsed;
  try {
    parsed = new URL(String(url).trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') return null;
  const query = (name) => parsed.searchParams.get(name);
  const sslmode = query('sslmode');
  if (sslmode != null && !SSL_MODES.includes(sslmode)) return null;
  try {
    const host = query('host') ?? decodeURIComponent(parsed.hostname.replace(/^\[(.*)\]$/, '$1'));
    return {
      ...form,
      host,
      port: query('port') ?? (parsed.port || '5432'),
      name: decodeURIComponent(parsed.pathname.replace(/^\//, '')),
      user: query('user') ?? decodeURIComponent(parsed.username),
      password: query('password') ?? decodeURIComponent(parsed.password),
      sslmode: sslmode ?? defaultSslMode(host),
      sslCa: query('sslrootcert') ?? '',
      sslTouched: sslmode != null,
    };
  } catch {
    // A % that starts no escape.
    return null;
  }
}

/**
 * The `postgres://` URL of the form's fields, for the URL field to follow them. TLS is named only
 * once someone picked it, so that a URL read back keeps it following the host.
 *
 * @param {{host: string, port: string, name: string, user: string, password: string,
 *   sslmode: string, sslCa: string, sslTouched: boolean}} form
 * @returns {string} Empty while host, user and password are.
 */
export function urlFromForm(form) {
  const host = String(form.host ?? '').trim();
  const port = String(form.port ?? '').trim();
  if (host === '' && form.user === '' && form.password === '') return '';
  const params = new URLSearchParams();
  let authority = '';
  if (host.startsWith('/')) {
    // A socket folder cannot stand where a host does; libpq reads it, and what goes with it, here.
    params.set('host', host);
    if (port !== '') params.set('port', port);
    if (form.user !== '') params.set('user', form.user);
    if (form.password !== '') params.set('password', form.password);
  } else {
    const password = form.password === '' ? '' : `:${encodeURIComponent(form.password)}`;
    const credentials = form.user === '' && password === '' ? '' : `${encodeURIComponent(form.user)}${password}@`;
    authority = `${credentials}${host.includes(':') ? `[${host}]` : host}${port === '' ? '' : `:${port}`}`;
  }
  if (form.sslTouched) params.set('sslmode', form.sslmode);
  if (form.sslmode === 'verify-full' && form.sslCa.trim() !== '') params.set('sslrootcert', form.sslCa.trim());
  const search = params.toString();
  return `postgres://${authority}/${encodeURIComponent(form.name)}${search === '' ? '' : `?${search}`}`;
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
 * Whether `next` is newer than the state of the run shown: another run, or a later state of the
 * same one. The start's answer and a re-read come over other connections than the events and can
 * arrive after newer ones; taken as they come, they put a finished run back to its start.
 *
 * @param {{id: string, seq?: number}} next
 * @param {{id: string, seq?: number} | null} shown
 * @returns {boolean}
 */
export function isNewer(next, shown) {
  return shown == null || next.id !== shown.id || (next.seq ?? 0) >= (shown.seq ?? 0);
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
