/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import fs from 'fs';
import { setTimeout as sleep } from 'node:timers/promises';
import Database from 'better-sqlite3';
import Fastify from 'fastify';
import db, { resolveDbPath } from './db.js';
import { readDatabaseConfig } from './dbConfig.js';
import { createPostgresDriver, sanitizePgError } from './drivers/postgresDriver.js';
import { runMigrations } from './migrations/migrate.js';
import logger from '../logger.js';

/**
 * Opening Fredy's database at startup, and what the HTTP port shows until it is open.
 *
 * SQLite opens at once. PostgreSQL can be away (a container that starts later, a network that is
 * not up yet), can be missing, or can be empty while Fredy's data still sits in `listings.db`.
 * While it is away Fredy waits and tries again; the other two it refuses, because carrying on would
 * either fail later or start Fredy empty and make the data look lost. Either way a plain status
 * page answers meanwhile, and the details go to the log only.
 */

/** @type {'waiting' | 'ready' | 'refused'} */
let state = 'waiting';
/** @type {'missing-create-right' | 'empty-next-to-sqlite-data' | null} */
let refusal = null;

/** @returns {'waiting' | 'ready' | 'refused'} */
export function databaseState() {
  return state;
}

/**
 * Open the database the config names and bring its schema up to date.
 *
 * @param {{ config: Record<string, any>, retryMs?: number, log?: Pick<typeof logger, 'info' | 'warn' | 'error'> }} options
 *   `config` is conf/config.json as a whole.
 * @returns {Promise<{ status: 'ready' } | { status: 'refused', reason: 'missing-create-right' | 'empty-next-to-sqlite-data' }>}
 * @throws {Error} When the `database` block is wrong, a migration fails, or `listings.db` cannot be read.
 */
export async function openDatabase({ config, retryMs = 10_000, log = logger }) {
  state = 'waiting';
  const target = readDatabaseConfig(config);
  await db.init(config);

  if (target.client === 'postgres') {
    const found = await reachPostgres(target, { retryMs, log });
    if (found === 'missing-create-right') {
      log.error(
        `The PostgreSQL database "${target.name}" does not exist, and the user "${target.user}" may not create databases. ` +
          `Create it for that user, or give the user the CREATEDB right, then restart Fredy.`,
      );
      return refuse(found);
    }
    const sqliteFile = resolveDbPath(config.sqlitepath).dbPath;
    if (found === 'empty' && sqliteHoldsData(sqliteFile)) {
      log.error(
        `conf/config.json points Fredy at the PostgreSQL database "${target.name}", which holds none of Fredy's tables, ` +
          `while ${sqliteFile} still holds Fredy's data. Fredy does not start empty next to it. ` +
          `To move the data over, take the database block out of conf/config.json, start Fredy and use the Database page in the admin settings. ` +
          `To start on PostgreSQL without it, move ${sqliteFile} away and restart Fredy.`,
      );
      return refuse('empty-next-to-sqlite-data');
    }
  }

  await runMigrations();
  state = 'ready';
  return { status: 'ready' };
}

/**
 * @param {'missing-create-right' | 'empty-next-to-sqlite-data'} reason
 * @returns {Promise<{ status: 'refused', reason: typeof reason }>}
 */
async function refuse(reason) {
  // Nothing else starts after a refusal, so the pool would only hold connections open.
  await db.close();
  state = 'refused';
  refusal = reason;
  return { status: 'refused', reason };
}

/**
 * Wait until PostgreSQL answers, creating the database when it is missing and the login may.
 *
 * @param {import('./dbConfig.js').PostgresTarget} target
 * @param {{ retryMs: number, log: Pick<typeof logger, 'info' | 'warn'> }} options
 * @returns {Promise<'set-up' | 'empty' | 'missing-create-right'>}
 */
async function reachPostgres(target, { retryMs, log }) {
  // A reason is logged when it first comes up and again only when it changes, like the other
  // outages Fredy waits out: a line every ten seconds for an hour says nothing more than one does.
  let lastReason = null;
  for (;;) {
    try {
      const found = await probe(target, log);
      if (lastReason != null) log.info('Fredy reached its PostgreSQL database.');
      return found;
    } catch (error) {
      // The real driver hands over sanitised errors already; this one also covers whatever else
      // failed on the way, since the log line is where a password would surface.
      const reason = sanitizePgError(error, target).message;
      if (reason !== lastReason) {
        log.warn(`Fredy cannot reach its PostgreSQL database: ${reason}. It tries again every ${retryMs / 1000} s.`);
        lastReason = reason;
      }
      await sleep(retryMs);
    }
  }
}

/**
 * @param {import('./dbConfig.js').PostgresTarget} target
 * @param {Pick<typeof logger, 'info'>} log
 * @returns {Promise<'set-up' | 'empty' | 'missing-create-right'>}
 */
async function probe(target, log) {
  try {
    return (await db.tableExists('schema_migrations')) ? 'set-up' : 'empty';
  } catch (error) {
    if (error?.code !== '3D000') throw error; // 3D000: the database does not exist.
  }
  if (!(await createDatabase(target))) return 'missing-create-right';
  log.info(`Created the PostgreSQL database "${target.name}".`);
  return 'empty';
}

/**
 * Create the target's database through the server's `postgres` database, when the login is a
 * superuser or has CREATEDB. It belongs to the login, so Fredy needs no other.
 *
 * @param {import('./dbConfig.js').PostgresTarget} target
 * @returns {Promise<boolean>} False when the login may not create it.
 */
export async function createDatabase(target) {
  const maintenance = createPostgresDriver({ ...target, name: 'postgres' }, { poolSize: 1 });
  try {
    if (!(await mayCreateDatabases(maintenance))) return false;
    try {
      await maintenance.execute(`CREATE DATABASE "${target.name.replaceAll('"', '""')}"`);
    } catch (error) {
      // 42P04: another Fredy created it in the meantime.
      if (error?.code !== '42P04') throw error;
    }
    return true;
  } finally {
    await maintenance.close();
  }
}

/**
 * Whether the login a PostgreSQL driver uses may create databases (CREATEDB, or superuser).
 *
 * @param {{ get: Function }} driver - Connected to any database of the server.
 * @returns {Promise<boolean>}
 */
export async function mayCreateDatabases(driver) {
  const role = await driver.get(
    'SELECT rolcreatedb OR rolsuper AS "canCreate" FROM pg_roles WHERE rolname = current_user',
  );
  return role?.canCreate === true;
}

/**
 * Whether `listings.db` has a table with at least one row. Any SQLite database Fredy ever started
 * on does (its migrations, settings and admin user at least).
 *
 * @param {string} file
 * @returns {boolean}
 */
export function sqliteHoldsData(file) {
  if (!fs.existsSync(file)) return false;
  const handle = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const tables = handle
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .pluck()
      .all();
    return tables.some((name) => handle.prepare(`SELECT 1 FROM "${name.replaceAll('"', '""')}" LIMIT 1`).get() != null);
  } finally {
    handle.close();
  }
}

/** Fredy's port when conf/config.json names none. The real one is a setting in the database. */
const DEFAULT_PORT = 9998;

/**
 * The port the status page answers on: the database, which holds Fredy's port setting, is the
 * thing that is away, so it is `port` in conf/config.json when set, else Fredy's default.
 *
 * @param {Record<string, any>} config
 * @returns {number}
 */
export function statusPort(config) {
  const port = Number(config?.port);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_PORT;
}

/**
 * The status page, listening on {@link statusPort}. A port that is taken costs only the status page:
 * Fredy's own port is a setting in the database, so the status page may sit on 9998 while another
 * program holds it, and Fredy still has to open its database and start.
 *
 * @param {Record<string, any>} config
 * @param {{ log?: Pick<typeof logger, 'warn'> }} [options]
 * @returns {Promise<import('fastify').FastifyInstance | null>} null when it could not listen
 */
export async function startStatusServer(config, { log = logger } = {}) {
  const app = createStatusServer();
  const port = statusPort(config);
  try {
    await app.listen({ port, host: '0.0.0.0' });
    return app;
  } catch (error) {
    log.warn(
      `The status page could not use port ${port} (${error.code ?? error.message}). Fredy opens its database without it.`,
    );
    await app.close();
    return null;
  }
}

/**
 * The HTTP server for while the database is not open: every API call answers 503
 * `database-unavailable`, every other path the status page. It shows no host, login or error, needs
 * no sign-in and offers no action, so anyone who reaches the port learns nothing from it.
 *
 * @returns {import('fastify').FastifyInstance} Not listening yet.
 */
export function createStatusServer() {
  const app = Fastify({ logger: false });
  app.addHook('onRequest', async (request, reply) => {
    reply.code(503).header('Cache-Control', 'no-store');
    if (state === 'waiting') reply.header('Retry-After', '10');
    if (request.url.startsWith('/api/')) {
      return reply.send({ code: 'database-unavailable' });
    }
    return reply
      .header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer')
      .type('text/html; charset=utf-8')
      .send(statusPage());
  });
  return app;
}

const REFUSALS = {
  'empty-next-to-sqlite-data':
    "Its configuration points at an empty database, while its data is still somewhere else. Fredy will not start empty and make your data look lost. What to do is in Fredy's log.",
  'missing-create-right':
    "Its database does not exist yet, and the database user in its configuration may not create one. What to do is in Fredy's log.",
};

/** @returns {string} */
function startedAgo() {
  const minutes = Math.floor(process.uptime() / 60);
  if (minutes < 1) return 'Started less than a minute ago';
  if (minutes < 120) return `Started ${minutes} min ago`;
  return `Started ${Math.floor(minutes / 60)} h ago`;
}

/** @returns {string} The status page, as the `Waiting` artboard draws it. Nothing in it comes from the config. */
function statusPage() {
  const waiting = state !== 'refused';
  const icon = waiting
    ? '<svg class="spin" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#dba650" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.22-8.56"/></svg>'
    : '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#e0705f" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/></svg>';
  const title = waiting ? 'Fredy is waiting for its database' : 'Fredy did not start';
  const body = waiting
    ? "It tries again every 10 seconds and opens by itself once the database answers. Why it cannot connect is in Fredy's log."
    : REFUSALS[refusal];
  const footer = waiting ? startedAgo() : 'No sign-in on this page. It shows no addresses or names.';
  // The page reloads itself while Fredy waits, which is how it "opens by itself": the first reload
  // after the database answered gets Fredy instead.
  const refresh = waiting ? '<meta http-equiv="refresh" content="10">' : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${refresh}
<title>Fredy</title>
<style>
body{margin:0;min-height:100vh;box-sizing:border-box;padding:64px 24px;background:#11110f;color:#f2f0ec;font-family:'Schibsted Grotesk',system-ui,sans-serif}
section{max-width:500px;margin:0 auto;display:flex;flex-direction:column;gap:16px;padding:32px;background:#181816;border:1px solid #363632;border-radius:8px}
.eyebrow{margin:0;font-size:13px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:#a9a59e}
.head{display:flex;gap:12px;align-items:center}
.head svg{flex:none}
h1{margin:0;font-size:22px;font-weight:600}
.body{margin:0;font-size:14px;line-height:1.55;color:#a9a59e}
.foot{margin:0;padding-top:12px;border-top:1px solid #262624;font-size:12px;color:#a9a59e}
.spin{animation:spin 1.2s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.spin{animation:none}}
</style>
</head>
<body>
<section aria-labelledby="title">
<p class="eyebrow">Fredy</p>
<div class="head">${icon}<h1 id="title">${title}</h1></div>
<p class="body">${body}</p>
<p class="foot">${footer}</p>
</section>
</body>
</html>
`;
}
