/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import fs from 'node:fs';
import path from 'node:path';
import { configFilePath } from '../../../utils.js';
import { describeTarget } from '../dbConfig.js';

/**
 * `conf/.db-migration.json`: there while a database migration runs, and left over when one was
 * killed. The standalone MCP server refuses tool calls while it is there, and the Database page
 * offers to remove what a killed run left on its target.
 */

/** Owner read and write only, like conf/config.json. */
const MARKER_FILE_MODE = 0o600;

/** @returns {string} */
export function markerFilePath() {
  return path.join(path.dirname(configFilePath()), '.db-migration.json');
}

/**
 * Write the marker. Written to a temporary file and renamed into place, so a run killed mid-write
 * leaves either no marker or a whole one.
 *
 * @param {{ direction: 'to-postgres' | 'to-sqlite', source?: object, target: object, createdDatabase: boolean,
 *   startedAt: string }} data
 *   `source` and `target` as readDatabaseConfig gives them. They are stored as describeTarget shows them,
 *   without the password.
 * @param {string} [file] - Injectable so tests do not touch the real one.
 * @returns {void}
 */
export function writeMarker({ direction, source, target, createdDatabase, startedAt }, file = markerFilePath()) {
  const content = {
    direction,
    source: source == null ? undefined : describeTarget(source),
    target: describeTarget(target),
    createdDatabase,
    startedAt,
  };
  const tempPath = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(content, null, 2), { mode: MARKER_FILE_MODE });
  // A temporary file left over from a crash keeps its old mode, which `mode` above does not change.
  fs.chmodSync(tempPath, MARKER_FILE_MODE);
  fs.renameSync(tempPath, file);
}

/**
 * @param {string} [file]
 * @returns {object | null} the marker, null when there is none. One that cannot be read as JSON
 *   still counts as there, as `{}`.
 */
export function readMarker(file = markerFilePath()) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

/**
 * @param {string} [file]
 * @returns {void}
 */
export function removeMarker(file = markerFilePath()) {
  fs.rmSync(file, { force: true });
}
