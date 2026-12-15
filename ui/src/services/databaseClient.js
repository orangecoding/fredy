/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { xhrDelete, xhrGet, xhrPost } from './xhr.js';

/**
 * The Database page's calls. Each rejects as the xhr helpers do, with `{ status, json }`.
 */

const BASE = '/api/admin/database';

/** The database in use, the files of earlier restores, the last migration and a run going on. */
export async function getDatabase() {
  return (await xhrGet(BASE)).json;
}

/**
 * The fields of a PostgreSQL URL. The server sends no password back; see passwordFromUrl.
 *
 * @param {string} url
 */
export async function parseUrl(url) {
  return (await xhrPost(`${BASE}/parse-url`, { url })).json;
}

/**
 * @param {object} target - `{ client: 'sqlite' }`, or the PostgreSQL fields with the password.
 * @param {boolean} emptyMisfits - Store values PostgreSQL refuses as empty.
 * @returns {Promise<{items: Array<{id: string, status: string, params: object}>, canContinue: boolean,
 *   misfits: Array<{table: string, column: string, rowId: string, value: string}>}>}
 */
export async function checkTarget(target, emptyMisfits) {
  return (await xhrPost(`${BASE}/check`, { target, emptyMisfits })).json;
}

/**
 * Start the migration. The identity goes along: `password`, or `passkeyResponse`.
 *
 * @param {{target: object, deleteBakFiles: boolean, emptyMisfits: boolean, password?: string,
 *   passkeyResponse?: object}} body
 * @returns {Promise<object>} The run, as the server sends it over SSE afterwards.
 */
export async function startMigration(body) {
  return (await xhrPost(`${BASE}/migrate`, body)).json;
}

/** @returns {Promise<boolean>} whether there was a run to stop */
export async function cancelMigration() {
  return (await xhrPost(`${BASE}/migrate/cancel`)).json.cancelled === true;
}

/** @param {object} target - What the interrupted run went to, with the password for PostgreSQL. */
export async function removeLeftovers(target) {
  return (await xhrPost(`${BASE}/leftovers/remove`, { target })).json;
}

/** @param {object|undefined} source - The old PostgreSQL database with its password; none for SQLite. */
export async function removeOldSource(source) {
  return (await xhrPost(`${BASE}/old-source/remove`, { source })).json;
}

/** @param {string} name - A file name GET listed. */
export async function deleteBakFile(name) {
  return (await xhrDelete(`${BASE}/bak-files/${encodeURIComponent(name)}`)).json;
}

/** "Keep SQLite" on the first-run card. */
export async function keepSqlite() {
  await xhrPost(`${BASE}/choice`, { keep: true });
}
