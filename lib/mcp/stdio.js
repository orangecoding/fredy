/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */
/**
 * Fredy MCP Server - stdio transport
 *
 * Launches the MCP server over stdin/stdout so that local LLM clients
 * (e.g. Claude Desktop, llm-cli, mcp-cli) can connect directly.
 *
 * Usage:
 *   MCP_TOKEN=fredy_<your-token> node mcp/stdio.js
 *
 * The MCP_TOKEN environment variable must contain a valid Fredy MCP token.
 * Each user has a permanent, non-expiring token shown in the user management list.
 */
import { fileURLToPath } from 'url';
import path from 'path';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import db from '../services/storage/db.js';
import { runMigrationsIfSetUp } from '../services/storage/migrations/migrate.js';
import { applyMcpToolSettings, createMcpServer } from './mcpAdapter.js';
import { validateMcpToken } from '../services/storage/userStorage.js';
import { getMcpServerSettings, MCP_SERVER_OFF_MESSAGE } from './mcpUserSettings.js';
import { guardStdioMessage, shownTarget } from './stdioGuard.js';
import { readConfigFromStorage } from '../utils.js';

// Ensure cwd is the project root so that relative DB/config paths resolve correctly
// (LM Studio and other MCP hosts may spawn this process from an arbitrary directory)
const __dirname = path.dirname(fileURLToPath(import.meta.url));
process.chdir(path.resolve(__dirname, '..', '..'));

// Open the database Fredy itself uses, as conf/config.json names it. On PostgreSQL this process only
// brings an existing schema up to date: setting a database up is left to Fredy's own start, which
// first checks that Fredy's old SQLite data is not still sitting next to it.
let startedOn;
try {
  const config = await readConfigFromStorage();
  await db.init(config);
  await runMigrationsIfSetUp();
  startedOn = shownTarget(config);
} catch (error) {
  process.stderr.write(`Error: ${error.message}\n`);
  process.exit(1);
}

const token = process.env.MCP_TOKEN;
if (!token) {
  process.stderr.write('Error: MCP_TOKEN environment variable is required.\n');
  process.stderr.write('Each user has a permanent MCP token shown in the user management list.\n');
  process.exit(1);
}

const auth = await validateMcpToken(token);
if (!auth) {
  process.stderr.write('Error: Invalid MCP_TOKEN. Token not found or user no longer exists.\n');
  process.exit(1);
}

if (!(await getMcpServerSettings(auth.userId)).enabled) {
  process.stderr.write(`Error: ${MCP_SERVER_OFF_MESSAGE}\n`);
  process.exit(1);
}

const mcpServer = createMcpServer();

// Wrap the stdio transport to inject authInfo into every message
const transport = new StdioServerTransport();

// Patch: the MCP SDK passes authInfo through the transport's onmessage extra param.
// For stdio we inject the resolved user from the token.
const patchedTransport = new Proxy(transport, {
  set(target, prop, value) {
    if (prop === 'onmessage') {
      target.onmessage = async (message, extra) => {
        // A database migration in the server does not reach this process; see stdioGuard.js.
        const guard = await guardStdioMessage(message, { startedOn });
        if (guard?.exit) {
          process.stderr.write(`${guard.exit}\n`);
          process.exit(0);
        }
        if (guard?.reply) {
          await target.send(guard.reply);
          return;
        }
        // The settings page writes to the same database this process reads, so the tool list follows
        // it message by message. Calls are refused in `authenticateToolCall` either way.
        applyMcpToolSettings(mcpServer, await getMcpServerSettings(auth.userId));
        value(message, { ...extra, authInfo: { userId: auth.userId } });
      };
      return true;
    }
    target[prop] = value;
    return true;
  },
  get(target, prop) {
    return target[prop];
  },
});

await mcpServer.connect(patchedTransport);
process.stderr.write('Fredy MCP Server running on stdio\n');
