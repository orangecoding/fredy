/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import fs from 'fs';

/**
 * Which database Fredy uses, read from the `database` block of conf/config.json. No block, or
 * `client: "sqlite"`, is SQLite in the `sqlitepath` folder, as Fredy always was.
 *
 * Every error here names the field that is wrong and never its value: the block holds the
 * PostgreSQL password, and these messages end up in the log and on the screen.
 *
 * @typedef {{ client: 'sqlite', path: string }} SqliteTarget
 * @typedef {{
 *   client: 'postgres',
 *   host: string,
 *   port: number,
 *   name: string,
 *   user: string,
 *   password: string,
 *   sslmode: 'disable' | 'require' | 'verify-full',
 *   sslCa?: string,
 * }} PostgresTarget
 */

const SSL_MODES = ['disable', 'require', 'verify-full'];
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const DEFAULT_PORT = 5432;

/**
 * The SSL mode when the block names none: no encryption on this machine (a loopback address or a
 * socket folder), encryption everywhere else.
 *
 * @param {string} host
 * @returns {'disable' | 'require'}
 */
export function defaultSslMode(host) {
  return isLocalHost(host) ? 'disable' : 'require';
}

/**
 * Whether the host is this machine: a loopback address or a socket folder.
 *
 * @param {string} host
 * @returns {boolean}
 */
export function isLocalHost(host) {
  return LOCAL_HOSTS.has(host) || host.startsWith('/');
}

/**
 * @param {unknown} value
 * @returns {number | null} The port, or null when it is not one.
 */
function toPort(value) {
  const port = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

/**
 * @param {Record<string, any>} config - conf/config.json as a whole.
 * @returns {SqliteTarget | PostgresTarget}
 * @throws {Error} Naming the first field that is missing or wrong.
 */
export function readDatabaseConfig(config) {
  const block = config?.database;
  if (block == null || block.client === 'sqlite') {
    return { client: 'sqlite', path: config?.sqlitepath };
  }
  if (block.client !== 'postgres') {
    throw new Error('database.client in conf/config.json must be "sqlite" or "postgres".');
  }

  for (const field of ['host', 'name', 'user']) {
    if (typeof block[field] !== 'string' || block[field].trim() === '') {
      throw new Error(`database.${field} in conf/config.json is missing or empty.`);
    }
  }
  const port = block.port == null ? DEFAULT_PORT : toPort(block.port);
  if (port == null) {
    throw new Error('database.port in conf/config.json must be a number between 1 and 65535.');
  }
  if (block.password != null && typeof block.password !== 'string') {
    throw new Error('database.password in conf/config.json must be text.');
  }
  const sslmode = block.sslmode ?? defaultSslMode(block.host);
  if (!SSL_MODES.includes(sslmode)) {
    throw new Error(`database.sslmode in conf/config.json must be one of ${SSL_MODES.join(', ')}.`);
  }
  // Refused rather than ignored: a CA file next to "require" reads as a checked certificate, and
  // "require" checks none.
  if (block.sslCa != null && sslmode !== 'verify-full') {
    throw new Error('database.sslCa in conf/config.json is only used with sslmode "verify-full".');
  }
  if (block.sslCa != null && (typeof block.sslCa !== 'string' || block.sslCa.trim() === '')) {
    throw new Error('database.sslCa in conf/config.json must be the path of a CA file.');
  }

  return {
    client: 'postgres',
    host: block.host,
    port,
    name: block.name,
    user: block.user,
    password: block.password ?? '',
    sslmode,
    ...(block.sslCa != null && { sslCa: block.sslCa }),
  };
}

/**
 * Whether two targets name the same database: the same file folder, or the same database on the
 * same server. Takes targets as readDatabaseConfig gives them or as describeTarget shows them.
 *
 * @param {object | null | undefined} a
 * @param {object | null | undefined} b
 * @returns {boolean}
 */
export function sameDatabase(a, b) {
  if (a == null || b == null || a.client !== b.client) return false;
  if (a.client === 'sqlite') return a.path === b.path;
  return a.host === b.host && a.port === b.port && a.name === b.name;
}

/**
 * The target as it may be shown: everything but the password, and whether one is set.
 *
 * @param {SqliteTarget | PostgresTarget} target
 * @returns {{ client: string, path?: string, host?: string, port?: number, name?: string, user?: string,
 *   sslmode?: string, sslCa?: string, passwordSet?: boolean }}
 */
export function describeTarget(target) {
  if (target.client === 'sqlite') {
    return { client: 'sqlite', path: target.path };
  }
  const { password, ...shown } = target;
  return { ...shown, passwordSet: password !== '' };
}

/**
 * The fields of a `postgres://` or `postgresql://` URL, decoded, for the "Paste a URL" field.
 * Only what the URL says is returned.
 *
 * @param {string} url
 * @returns {Partial<PostgresTarget>}
 * @throws {Error} Without repeating the URL, which carries the password.
 */
export function parsePostgresUrl(url) {
  let parsed;
  try {
    parsed = new URL(String(url).trim());
  } catch {
    throw new Error('This is not a PostgreSQL URL. It looks like postgres://user:password@host:5432/database.');
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('A PostgreSQL URL starts with postgres:// or postgresql://.');
  }

  const fields = {};
  const host = parsed.hostname.replace(/^\[(.*)\]$/, '$1');
  if (host !== '') fields.host = decodeURIComponent(host);
  if (parsed.port !== '') fields.port = Number(parsed.port);
  const name = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (name !== '') fields.name = name;
  if (parsed.username !== '') fields.user = decodeURIComponent(parsed.username);
  if (parsed.password !== '') fields.password = decodeURIComponent(parsed.password);
  const sslmode = parsed.searchParams.get('sslmode');
  if (sslmode != null) {
    if (!SSL_MODES.includes(sslmode)) {
      throw new Error(`Fredy connects with sslmode ${SSL_MODES.join(', ')}.`);
    }
    fields.sslmode = sslmode;
  }
  return fields;
}

/**
 * The connection settings for `pg`.
 *
 * `require` encrypts without checking who answers, which is what libpq's "require" does too;
 * `verify-full` checks the certificate and the host name, against the CA file when one is given
 * and the system's CAs otherwise.
 *
 * @param {PostgresTarget} target
 * @returns {import('pg').PoolConfig}
 * @throws {Error} When the CA file cannot be read.
 */
export function toPgClientConfig(target) {
  let ssl = false;
  if (target.sslmode === 'require') {
    ssl = { rejectUnauthorized: false };
  } else if (target.sslmode === 'verify-full') {
    ssl = { rejectUnauthorized: true };
    if (target.sslCa != null) {
      try {
        ssl = { ca: fs.readFileSync(target.sslCa, 'utf8'), rejectUnauthorized: true };
      } catch (error) {
        throw new Error(`database.sslCa: the CA file ${target.sslCa} could not be read.`, { cause: error });
      }
    }
  }
  return {
    host: target.host,
    port: target.port,
    database: target.name,
    user: target.user,
    password: target.password,
    ssl,
  };
}
