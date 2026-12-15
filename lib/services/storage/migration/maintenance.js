/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { setTimeout as sleep } from 'node:timers/promises';
import { runningJobNames } from '../../jobs/run-state.js';
import { holdDebugLog, releaseDebugLog } from '../../debug/debugLogStorage.js';
import db from '../db.js';

/**
 * Maintenance while the database is migrated: nothing writes to the database being copied.
 *
 * - The scheduler starts no job (jobExecutionService) and crons skip their ticks (skipInMaintenance).
 * - Requests that write answer 503 (maintenanceGate). Reads go on against the database being copied.
 * - Session writes are skipped rather than refused, so nobody is signed out (sessionStore).
 * - The debug log drops its lines and counts them (debugLogStorage).
 *
 * This holds in this process only. The standalone MCP server is a process of its own and learns of
 * the migration from the marker file (marker.js).
 */

let active = false;

/** The write requests let through before maintenance began and not answered yet. */
const writesInFlight = new Set();

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * The migration's own routes. Never waited for: the request that starts the migration is one of them
 * and is still open while it waits.
 */
const MIGRATION_ROUTES = '/api/admin/database/';

/** The writes that go on in maintenance: signing out, and stopping the migration. */
const WRITES_IN_MAINTENANCE = new Set(['/api/login/logout', '/api/admin/database/migrate/cancel']);

/** @returns {boolean} */
export function isInMaintenance() {
  return active;
}

/**
 * Enter maintenance, then wait until nothing writes anymore: no job runs, no write request let
 * through before is still open, and the debug log has stored what it was handed. Last, the
 * database holds every other write until `leaveMaintenance`: a cron, a sweep or a picture capture
 * that started before goes on, and what it writes lands on the database Fredy runs on afterwards.
 *
 * @param {{ onWaiting?: (jobNames: string[]) => void, pollMs?: number }} [options]
 *   `onWaiting` is told the names of the running jobs it waits for, again whenever they change.
 * @returns {Promise<void>}
 */
export async function enterMaintenance({ onWaiting, pollMs = 250 } = {}) {
  active = true;
  let reported = '[]';
  for (;;) {
    const names = runningJobNames();
    if (names.length === 0 && writesInFlight.size === 0) break;
    const shown = JSON.stringify(names);
    if (shown !== reported && names.length > 0) onWaiting?.(names);
    reported = shown;
    await sleep(pollMs);
  }
  await holdDebugLog();
  await db.holdWrites();
}

/**
 * Leave maintenance.
 *
 * @returns {{ droppedLogLines: number }} the debug log lines dropped meanwhile
 */
export function leaveMaintenance() {
  active = false;
  db.releaseWrites();
  return { droppedLogLines: releaseDebugLog() };
}

/**
 * A cron task that does nothing while the database is being migrated.
 *
 * @template {(...args: any[]) => any} T
 * @param {T} task
 * @returns {T}
 */
export function skipInMaintenance(task) {
  return (...args) => (active ? undefined : task(...args));
}

/**
 * Fastify onRequest hook: in maintenance every request that writes answers 503, except signing out
 * and stopping the migration. Outside it, it keeps count of the writes still open, for
 * `enterMaintenance` to wait on.
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} reply
 */
export async function maintenanceGate(request, reply) {
  if (READS.has(request.method)) return;
  const route = request.url.split('?')[0];
  if (active && !WRITES_IN_MAINTENANCE.has(route)) {
    return reply.code(503).send({ code: 'db-migration', error: 'Database migration in progress' });
  }
  if (route.startsWith(MIGRATION_ROUTES)) return;
  // 'close' comes once a response is sent and also when the client goes away first.
  writesInFlight.add(reply);
  reply.raw.once('close', () => writesInFlight.delete(reply));
}
