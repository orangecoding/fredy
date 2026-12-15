/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import fs from 'node:fs';
import path from 'node:path';
import db, { resolveDbPath } from '../../services/storage/db.js';
import { describeTarget, parsePostgresUrl, readDatabaseConfig, sameDatabase } from '../../services/storage/dbConfig.js';
import { checkTarget, readTargetInput } from '../../services/storage/migration/checkTarget.js';
import { readMarker } from '../../services/storage/migration/marker.js';
import { tableOrder } from '../../services/storage/migration/copyDatabase.js';
import {
  BusyError,
  cancelMigration,
  CHOICE_SETTING,
  currentMigration,
  LAST_MIGRATION_SETTING,
  removeLeftovers,
  removeOldSource,
  startMigration,
} from '../../services/storage/migration/runMigration.js';
import { databaseLockHolder } from '../../services/storage/databaseLock.js';
import { confirmIdentity } from '../../services/security/confirmIdentity.js';
import { getSettings, upsertSettings } from '../../services/storage/settingsStorage.js';
import { readConfigFromStorage } from '../../utils.js';

/**
 * The Database page, under `/api/admin/database`, behind the admin hook. Not in demo mode.
 *
 * No response carries the PostgreSQL password: targets go out as describeTarget shows them, and
 * a URL pasted into the assistant comes back without its password.
 */

/** What earlier restores left next to listings.db (backupRestoreService). */
const BAK_FILE = /^listings\.db\.bak-(\d+)$/;

/**
 * @param {import('fastify').FastifyInstance} fastify
 */
export default async function databasePlugin(fastify) {
  fastify.addHook('preHandler', async (request, reply) => {
    if ((await getSettings()).demoMode) {
      return reply.code(403).send({ error: 'The database cannot be changed in demo mode.' });
    }
  });

  /** The database in use, the files earlier restores left, and what a killed migration left. */
  fastify.get('/', async () => {
    const config = await readConfigFromStorage();
    const target = readDatabaseConfig(config);
    const shown = describeTarget(target);
    const marker = readMarker();
    const markerOnCurrent = marker != null && sameDatabase(marker.target, shown);
    return {
      current: { ...shown, ...(await sizeOf(target)) },
      bakFiles: bakFiles(config),
      leftover: marker != null && !markerOnCurrent ? { target: marker.target, startedAt: marker.startedAt } : null,
      oldSourceLeft: markerOnCurrent,
      // Without its password: removing an old PostgreSQL database asks for it again.
      oldSource: markerOnCurrent ? (marker.source ?? null) : null,
      lastMigration: (await getSettings())[LAST_MIGRATION_SETTING] ?? null,
      run: currentMigration(),
    };
  });

  /** "Keep SQLite" on the first-run card. "Use PostgreSQL" is the assistant itself. */
  fastify.post('/choice', async (request, reply) => {
    if (request.body?.keep !== true)
      return reply.code(400).send({ error: 'The only choice to send is { keep: true }.' });
    await upsertSettings({ [CHOICE_SETTING]: true });
    return reply.code(204).send();
  });

  /** The fields of a PostgreSQL URL, for the assistant's form. The password stays with the page. */
  fastify.post('/parse-url', { bodyLimit: 4096 }, async (request, reply) => {
    let fields;
    try {
      fields = parsePostgresUrl(request.body?.url);
    } catch (error) {
      return reply.code(400).send({ error: error.message });
    }
    const { password, ...shown } = fields;
    return { ...shown, passwordSet: password != null && password !== '' };
  });

  /** The assistant's Check step. `emptyMisfits` is the admin's tick to store misfits as empty. */
  fastify.post('/check', { bodyLimit: 16384 }, async (request, reply) => {
    const config = await readConfigFromStorage();
    let target;
    try {
      target = readTargetInput(request.body?.target, config);
    } catch (error) {
      return reply.code(400).send({ error: error.message });
    }
    return checkTarget(target, {
      source: db,
      marker: readMarker(),
      emptyMisfits: request.body?.emptyMisfits === true,
    });
  });

  /**
   * Start the migration: the identity first, then the Check once more on the server, since the page's
   * answer may be old. Answers 202 with the run, whose progress goes to every admin over SSE.
   */
  fastify.post('/migrate', { bodyLimit: 65536 }, async (request, reply) => {
    if (!(await confirmIdentity(request, reply))) return reply;
    const config = await readConfigFromStorage();
    let target;
    try {
      target = readTargetInput(request.body?.target, config);
    } catch (error) {
      return reply.code(400).send({ error: error.message });
    }
    if (databaseLockHolder() != null) return reply.code(409).send({ code: 'busy' });
    const emptyMisfits = request.body?.emptyMisfits === true;
    const check = await checkTarget(target, { source: db, marker: readMarker(), emptyMisfits });
    if (!check.canContinue) return reply.code(409).send({ code: 'check-failed', items: check.items });
    try {
      return reply
        .code(202)
        .send(startMigration({ target, deleteBakFiles: request.body?.deleteBakFiles === true, emptyMisfits }));
    } catch (error) {
      if (error instanceof BusyError) return reply.code(409).send({ code: 'busy' });
      throw error;
    }
  });

  /** Stop the run, until the counts are compared. Let through while the database is being migrated. */
  fastify.post('/migrate/cancel', async () => ({ cancelled: cancelMigration() }));

  /** Remove what a killed run left on its target. `target` as for the Check, with its password. */
  fastify.post('/leftovers/remove', { bodyLimit: 16384 }, async (request, reply) => {
    let target;
    try {
      target = readTargetInput(request.body?.target, await readConfigFromStorage());
    } catch (error) {
      return reply.code(400).send({ error: error.message });
    }
    return answerOrRefuse(reply, async () => {
      await removeLeftovers({ target });
      return { removed: true };
    });
  });

  /**
   * Remove the old database once more after that failed at the end of a run. A PostgreSQL source
   * needs `source` with its password, which conf/config.json no longer holds.
   */
  fastify.post('/old-source/remove', { bodyLimit: 16384 }, async (request, reply) => {
    let source;
    if (request.body?.source != null) {
      try {
        source = readTargetInput(request.body.source, await readConfigFromStorage());
      } catch (error) {
        return reply.code(400).send({ error: error.message });
      }
    }
    return answerOrRefuse(reply, async () => ({
      removed: await removeOldSource({ source, deleteBakFiles: request.body?.deleteBakFiles === true }),
    }));
  });

  /** Delete one of the files earlier restores left. Only a name GET lists, so no path comes from the request. */
  fastify.delete('/bak-files/:name', async (request, reply) => {
    const config = await readConfigFromStorage();
    const file = bakFiles(config).find((entry) => entry.name === request.params.name);
    if (file == null) return reply.code(404).send({ error: 'No such file.' });
    fs.unlinkSync(path.join(resolveDbPath(config?.sqlitepath).dir, file.name));
    return { deleted: file.name };
  });
}

/** Busy and nothing-to-do answer 409, everything else is an error of the server. */
async function answerOrRefuse(reply, work) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof BusyError) return reply.code(409).send({ code: 'busy' });
    if (error.statusCode === 409) return reply.code(409).send({ error: error.message });
    throw error;
  }
}

/**
 * Rows per table and the size on disk, and for PostgreSQL the server's version and whether the login
 * is superuser. The tables are the ones a migration copies, so these counts match its overview.
 */
async function sizeOf(target) {
  const tables = [];
  for (const name of await tableOrder(db)) {
    const { rows } = await db.get(`SELECT COUNT(*) AS "rows" FROM "${name.replaceAll('"', '""')}"`);
    tables.push({ name, rows: Number(rows) });
  }
  const rows = tables.reduce((sum, table) => sum + table.rows, 0);
  if (target.client === 'sqlite') {
    const { dbPath } = resolveDbPath(target.path);
    return { sizeBytes: fileSize(dbPath) + fileSize(`${dbPath}-wal`), tables, rows };
  }
  const info = await db.get(
    `SELECT pg_database_size(current_database()) AS "sizeBytes", current_setting('server_version') AS "serverVersion",
            (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser`,
  );
  return {
    sizeBytes: Number(info.sizeBytes),
    tables,
    rows,
    serverVersion: info.serverVersion,
    superuser: info.superuser,
  };
}

function fileSize(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

/** @returns {Array<{ name: string, sizeBytes: number, createdAt: number }>} newest first */
function bakFiles(config) {
  const { dir } = resolveDbPath(config?.sqlitepath);
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .map((name) => ({ name, match: BAK_FILE.exec(name) }))
    .filter(({ match }) => match != null)
    .map(({ name, match }) => ({ name, sizeBytes: fileSize(path.join(dir, name)), createdAt: Number(match[1]) }))
    .sort((a, b) => b.createdAt - a.createdAt);
}
