/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { configFilePath, readConfigFromStorage } from '../utils.js';
import { describeTarget, readDatabaseConfig } from '../services/storage/dbConfig.js';
import { markerFilePath, readMarker } from '../services/storage/migration/marker.js';

/**
 * The standalone MCP server is a process of its own with its own connection, which the server's
 * maintenance does not reach. So it looks before every message: while a migration runs it refuses
 * tool calls, and once Fredy uses another database it ends, rather than write into one that is being
 * copied or is already removed.
 */

export const MIGRATING_MESSAGE = 'Fredy is migrating its database, try again in a few minutes';
export const SWITCHED_MESSAGE = 'Fredy now uses another database. Restart your MCP client.';

/**
 * The database a config names, as text to compare, without the password.
 *
 * @param {object} config - conf/config.json as a whole.
 * @returns {string}
 */
export function shownTarget(config) {
  return JSON.stringify(describeTarget(readDatabaseConfig(config)));
}

/**
 * @param {{ id?: string|number, method?: string }} message - A JSON-RPC message from the client.
 * @param {{ startedOn: string, configPath?: string, markerPath?: string }} options
 *   `startedOn` is `shownTarget` of the config the process started with.
 * @returns {Promise<{ exit: string } | { reply: object } | null>} `exit`: end the process with this
 *   message; `reply`: send this instead of handling the message; null: handle it.
 */
export async function guardStdioMessage(
  message,
  { startedOn, configPath = configFilePath(), markerPath = markerFilePath() },
) {
  if (shownTarget(await readConfigFromStorage(configPath)) !== startedOn) {
    return { exit: SWITCHED_MESSAGE };
  }
  if (message?.method === 'tools/call' && readMarker(markerPath) !== null) {
    return {
      reply: {
        jsonrpc: '2.0',
        id: message.id,
        result: { content: [{ type: 'text', text: MIGRATING_MESSAGE }], isError: true },
      },
    };
  }
  return null;
}
