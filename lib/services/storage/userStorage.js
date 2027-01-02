/*
 * Copyright (c) 2027 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import * as hasher from '../security/hash.js';
import { nanoid } from 'nanoid';
import crypto from 'crypto';
import db from './db.js';
import { jsonArrayAgg, jsonArrayHas, jsonArrayValues, jsonText, orderText } from './sqlDialect.js';
import { getSettings } from './settingsStorage.js';
import { inDevMode } from '../../utils.js';

/**
 * Generate a permanent, non-expiring MCP API token.
 * These tokens are secrets that never expire and are used for MCP authentication.
 * @returns {string}
 */
const generateMcpToken = () => `fredy_${crypto.randomBytes(32).toString('hex')}`;

/** Username of the built-in administrator account. */
export const ADMIN_USERNAME = 'admin';

/**
 * Password the administrator account is created with on a fresh install.
 *
 * Exported so the startup check that warns about an unchanged admin password compares against
 * the very value used to create it, instead of a second copy that could drift.
 */
export const DEFAULT_ADMIN_PASSWORD = 'admin';

/** Username of the visitor account a demo instance hands out. */
export const DEMO_USERNAME = 'demo';

/** Password of the demo account. Deliberately guessable - it only exists in demo mode. */
export const DEMO_PASSWORD = 'demo';

/**
 * The columns {@link getUsers} and {@link getUser} read, against `users u` joined with
 * `user_passkey p`. `signIn` says how the user signs in, for the administration's user list:
 * `password` (no passkey), `both` (passkey and password) or `passkey` (password sign-in locked).
 */
const USER_COLUMNS = `u.id, u.username, u.last_login AS "lastLogin", u.is_admin AS "isAdmin",
            (SELECT COUNT(1) FROM jobs j WHERE j.user_id = u.id) AS "numberOfJobs",
            CASE WHEN p.user_id IS NULL THEN 'password'
                 WHEN p.locks_password = 1 THEN 'passkey'
                 ELSE 'both' END AS "signIn"`;

/**
 * @param {Object} row - A row read with {@link USER_COLUMNS}.
 * @returns {User}
 */
const toUser = (row) => ({ ...row, isAdmin: !!row.isAdmin });

/**
 * Get all users, without credentials.
 *
 * `password` (the hash) and `mcp_token` (a permanent bearer credential) are left out of the
 * projection entirely rather than nulled afterwards, so there is no way to accidentally ask for
 * them: both used to travel to the browser with every user listing, ending up in memory, in
 * devtools and in any support bundle. Callers that genuinely need them use
 * {@link getUserWithSecretsByUsername} or {@link getMcpToken}.
 *
 * numberOfJobs is computed via a subquery for each user.
 *
 * @returns {User[]} Array of users ordered by username.
 */
export const getUsers = async () => {
  const rows = await db.query(
    `SELECT ${USER_COLUMNS}
       FROM users u
       LEFT JOIN user_passkey p ON p.user_id = u.id
       ORDER BY ${orderText(db.dialect, 'u.username')}`,
  );
  return rows.map(toUser);
};

/**
 * Look a user up by name, credentials included. Only for the login flow, which needs the stored
 * hash to verify against and to decide whether it should be upgraded.
 *
 * @param {string} username
 * @returns {Object|null} The raw row, or null when there is no such user.
 */
export const getUserWithSecretsByUsername = async (username) => {
  return (
    (
      await db.query(
        `SELECT u.id, u.username, u.password, u.is_admin AS "isAdmin"
         FROM users u
        WHERE u.username = @username
        LIMIT 1`,
        { username },
      )
    )[0] ?? null
  );
};

/**
 * Read a user's MCP API token. Separate from {@link getUser} so handing out a permanent bearer
 * credential is always a deliberate act rather than a side effect of loading a user.
 *
 * @param {string} id - User id.
 * @returns {string|null}
 */
export const getMcpToken = async (id) => {
  return (
    (await db.query(`SELECT mcp_token AS "mcpToken" FROM users WHERE id = @id LIMIT 1`, { id }))[0]?.mcpToken ?? null
  );
};

/**
 * Get a single user by id, without credentials.
 *
 * @param {string} id - User id (primary key).
 * @returns {User|null} The user when found; otherwise null.
 */
export const getUser = async (id) => {
  const rows = await db.query(
    `SELECT ${USER_COLUMNS}
       FROM users u
       LEFT JOIN user_passkey p ON p.user_id = u.id
      WHERE u.id = @id
      LIMIT 1`,
    { id },
  );
  const u = rows[0];
  if (!u) return null;
  return toUser(u);
};

/**
 * Get a single user by name, without credentials. Used by proxy (forward) auth, which only ever
 * needs to know whether the name a trusted proxy vouches for belongs to an existing account.
 *
 * @param {string} username
 * @returns {{id: string, username: string, isAdmin: boolean}|null} The user when found; otherwise null.
 */
export const getUserByUsername = async (username) => {
  const user = await getUserWithSecretsByUsername(username);
  if (user == null) return null;
  return { id: user.id, username: user.username, isAdmin: !!user.isAdmin };
};

/**
 * Every account whose name equals `username` when upper and lower case are ignored.
 *
 * Compared in JavaScript rather than with SQLite's `NOCASE`, which folds ASCII only: "Jörg" and
 * "jörg" would have stayed two different names. The users table holds a handful of rows.
 *
 * @param {unknown} username
 * @returns {{id: string, username: string}[]} The matching accounts, the exact spelling among them.
 */
export const getUsersByUsernameIgnoringCase = async (username) => {
  if (typeof username !== 'string' || username === '') return [];
  const folded = username.toLowerCase();
  return (await db.query(`SELECT u.id, u.username FROM users u`)).filter(
    (user) => user.username.toLowerCase() === folded,
  );
};

/**
 * Look up the account a name typed into the login or the password reset form belongs to,
 * credentials included. Upper and lower case do not matter, so "Demo" signs in as "demo": visitors
 * of the demo kept typing it capitalised and were refused.
 *
 * An exact spelling wins. Names that differ only in case could be created before the user form
 * refused them, and each of those accounts stays reachable by its own spelling; any other spelling
 * of such a pair matches nobody rather than one of them at random.
 *
 * Proxy auth does not come through here: a trusted proxy names its account exactly, and folding
 * case there would hand an account to a different person of the identity provider.
 *
 * @param {unknown} username - As typed, already trimmed.
 * @returns {Object|null} The raw row as {@link getUserWithSecretsByUsername} returns it, or null.
 */
export const getUserWithSecretsForLogin = async (username) => {
  const matches = await getUsersByUsernameIgnoringCase(username);
  const match = matches.find((user) => user.username === username) ?? (matches.length === 1 ? matches[0] : null);
  return match == null ? null : await getUserWithSecretsByUsername(match.username);
};

/**
 * Insert a new user or update an existing one.
 *
 * Behavior:
 * - When userId is provided and exists: updates username and isAdmin. Password is only updated when a non-empty password is provided.
 * - When userId is missing or does not exist: inserts a new user with a freshly generated id. last_login is initialized to null.
 * - Passwords are hashed using the same hashing function used for login comparison.
 *
 * @param {Object} params
 * @param {string} params.username - Username (must be unique in DB).
 * @param {string} [params.password] - Plain text password to set; if omitted on update, existing hash is preserved.
 * @param {string} [params.userId] - Existing user id to update; if missing, a new id is generated.
 * @param {boolean} params.isAdmin - Whether the user should have admin privileges.
 * @param {string} [params.keepSessionId] - The session that survives a password change, the
 *   caller's own when somebody changes their own password. Every other session of the user ends.
 * @returns {Promise<void>}
 */
export const upsertUser = async ({ username, password, userId, isAdmin, keepSessionId }) => {
  const id = userId || nanoid();
  // Check if user exists
  const exists = (await db.query(`SELECT 1 FROM users WHERE id = @id LIMIT 1`, { id })).length > 0;
  if (exists) {
    // Update existing user. Update password only if provided (non-empty string)
    if (password && password.length > 0) {
      const passwordHash = await hasher.hash(password);
      // A new password is how an admin locks somebody out of an account that was taken over, so the
      // sessions signed in with the old one end with it.
      await db.withTransaction(async (tx) => {
        await tx.execute(
          `UPDATE users SET username = @username, password = @password, is_admin = @is_admin WHERE id = @id`,
          { id, username, password: passwordHash, is_admin: isAdmin ? 1 : 0 },
        );
        await endSessionsOfUser({ userId: id, keepSessionId });
      });
    } else {
      await db.execute(`UPDATE users SET username = @username, is_admin = @is_admin WHERE id = @id`, {
        id,
        username,
        is_admin: isAdmin ? 1 : 0,
      });
    }
  } else {
    await db.execute(
      `INSERT INTO users (id, username, password, last_login, is_admin, mcp_token)
       VALUES (@id, @username, @password, @last_login, @is_admin, @mcp_token)`,
      {
        id,
        username,
        password: await hasher.hash(password || ''),
        last_login: null,
        is_admin: isAdmin ? 1 : 0,
        mcp_token: generateMcpToken(),
      },
    );
  }
};

/**
 * End every session of a user except `keepSessionId`, the caller's own when somebody changes how
 * they sign in themselves. Used when a password or a passkey changes: whoever was signed in with
 * the old credential is signed out with it.
 *
 * `keepSessionId` is `request.session.sessionId`, and that is not the row's `sid` once the session
 * was regenerated, which every sign-in does (`startSession`): @fastify/session keeps the sid and
 * records the new id as the row's generation. So the session is found by its generation, read the
 * way `SqliteSessionStore.compareAndSet` reads it (a row without one counts as generation `sid`).
 * Matching on `sid` signed out the very session the change was made from.
 *
 * @param {{userId: string, keepSessionId?: string|null}} params
 * @returns {void}
 */
export const endSessionsOfUser = async ({ userId, keepSessionId }) => {
  await db.execute(
    `DELETE FROM sessions
      WHERE user_id = @id
        AND COALESCE(${jsonText(db.dialect, 'data', ['__fastifySessionMetadata', 'generation'])}, sid) IS DISTINCT FROM @keep`,
    {
      id: userId,
      keep: keepSessionId ?? null,
    },
  );
};

/**
 * Update the last_login timestamp to now for the given user.
 *
 * @param {{userId: string}} params - Parameters.
 * @param {string} params.userId - The user's id.
 * @returns {void}
 */
export const setLastLoginToNow = async ({ userId }) => {
  await db.execute(`UPDATE users SET last_login = @now WHERE id = @id`, { id: userId, now: Date.now() });
};

/**
 * Synchronize a user's administrator role from the configured identity provider.
 *
 * @param {string} userId
 * @param {boolean} isAdmin
 * @returns {Promise<void>}
 */
export const setUserAdmin = async (userId, isAdmin) => {
  await db.execute(`UPDATE users SET is_admin = @isAdmin WHERE id = @id`, { id: userId, isAdmin: isAdmin ? 1 : 0 });
};

/**
 * Remove a user by id, together with everything that belongs to them alone.
 *
 * Most of it the database does: jobs, the watch list, notification channels and the OAuth tables
 * all reference `users(id)` with ON DELETE CASCADE, and listings follow their job. Three things do
 * not, and all of them used to survive the account:
 *
 * - `settings` rows carry a `user_id` but no foreign key (see migration 6), so the finance
 *   profile, the home addresses and every other per-user setting stayed behind as rows nothing
 *   could ever read again.
 * - `jobs.shared_with_user` is a JSON array, which no foreign key can reach into. A deleted user's
 *   id lingered in the share list of every job they had been given access to.
 * - `sessions` rows name their user in `user_id` without a foreign key (see migration 50), so a
 *   deleted user's sessions stayed for up to 30 days.
 *
 * All of it in one transaction: a half-removed user is worse than either end state.
 *
 * @param {string} userId - The id of the user to remove.
 * @returns {void}
 */
export const removeUser = async (userId) => {
  await db.withTransaction(async (tx) => {
    await tx.execute(`DELETE FROM settings WHERE user_id = @id`, { id: userId });
    // A JSON array built over the filtered rows rebuilds the list without this id; an empty result
    // is '[]', which is exactly what an unshared job holds.
    await tx.execute(
      `UPDATE jobs
          SET shared_with_user = (SELECT ${jsonArrayAgg(tx.dialect, 'su.value')}
                                    FROM ${jsonArrayValues(tx.dialect, 'jobs.shared_with_user', 'su')}
                                   WHERE su.value <> @id)
        WHERE ${jsonArrayHas(tx.dialect, 'jobs.shared_with_user', '@id')}`,
      { id: userId },
    );
    await tx.execute(`DELETE FROM sessions WHERE user_id = @id`, { id: userId });
    await tx.execute(`DELETE FROM users WHERE id = @id`, { id: userId });
  });
};

/**
 * Update just the stored password hash for a given user.
 * Used to transparently re-hash legacy (unsalted SHA-256) password digests
 * after a successful login, without requiring the user to change their password.
 *
 * @param {{userId: string, passwordHash: string}} params
 * @returns {void}
 */
export const updatePasswordHash = async ({ userId, passwordHash }) => {
  await db.execute(`UPDATE users SET password = @password WHERE id = @id`, {
    id: userId,
    password: passwordHash,
  });
};

/**
 * Ensure the demo user matches the demo mode setting.
 *
 * Behavior:
 * - When config.demoMode is false: remove the demo user (and its cascading data via FKs).
 * - When config.demoMode is true: ensure a 'demo' user exists with password 'demo' and NO admin
 *   rights, demoting it when an older Fredy created it as an admin. The demo guards throughout the
 *   API are written as `demoMode && !isAdmin(request)`, so an admin demo user bypasses all of them -
 *   including the protection of the demo job itself.
 *
 * Security: The demo user's password is set to a known value ('demo') and should only be enabled in demoMode.
 * @returns {Promise<void>}
 */
export const ensureDemoUserExists = async () => {
  const settings = await getSettings();
  if (!settings.demoMode) {
    if (!inDevMode()) {
      // Through removeUser rather than a DELETE of its own: the demo account collects settings,
      // jobs and shares like any other, and a second deletion path is a second place to forget
      // what a user leaves behind.
      const demo = await db.query(`SELECT id FROM users WHERE username = @username`, {
        username: DEMO_USERNAME,
      });
      for (const user of demo) {
        await removeUser(user.id);
      }
    }
    return;
  }
  // Ensure demo user exists when demo mode is on
  const existing = await db.query(`SELECT id FROM users WHERE username = @username LIMIT 1`, {
    username: DEMO_USERNAME,
  });
  if (existing.length === 0) {
    await db.execute(
      `INSERT INTO users (id, username, password, last_login, is_admin, mcp_token)
       VALUES (@id, @username, @password, NULL, 0, @mcp_token)`,
      {
        id: nanoid(),
        username: DEMO_USERNAME,
        password: await hasher.hash(DEMO_PASSWORD),
        mcp_token: generateMcpToken(),
      },
    );
    return;
  }
  await db.execute(`UPDATE users SET is_admin = 0 WHERE username = @username AND is_admin <> 0`, {
    username: DEMO_USERNAME,
  });
};

/**
 * Ensure there is at least one administrator in the system.
 *
 * Behavior:
 * - If there are no users at all, create default 'admin' user with password 'admin'.
 * - If users exist but none is admin, promote the first existing user to admin.
 *
 * Security: On a fresh instance, a default admin/admin is created; change this password immediately.
 * @returns {Promise<void>}
 */
/**
 * Validate an MCP API token and return the associated user id.
 * MCP tokens are permanent secrets stored in the users table that never expire.
 * @param {string} token - The raw token string (e.g. fredy_...).
 * @returns {{ userId: string } | null} The user id or null if invalid.
 */
export const validateMcpToken = async (token) => {
  if (!token) return null;
  const row = (await db.query(`SELECT id FROM users WHERE mcp_token = @token LIMIT 1`, { token }))[0];
  return row ? { userId: row.id } : null;
};

export const ensureAdminUserExists = async () => {
  const anyUser = (await db.query(`SELECT id FROM users LIMIT 1`)).length > 0;
  if (!anyUser) {
    await db.execute(
      `INSERT INTO users (id, username, password, last_login, is_admin, mcp_token)
       VALUES (@id, @username, @password, @last_login, 1, @mcp_token)`,
      {
        id: nanoid(),
        username: ADMIN_USERNAME,
        password: await hasher.hash(DEFAULT_ADMIN_PASSWORD),
        last_login: Date.now(),
        mcp_token: generateMcpToken(),
      },
    );
    return;
  }
  const adminCount = (await db.query(`SELECT COUNT(1) AS c FROM users WHERE is_admin = 1`))[0]?.c ?? 0;
  if (adminCount === 0) {
    const firstUser = (await db.query(`SELECT id FROM users LIMIT 1`))[0];
    if (firstUser) {
      await db.execute(`UPDATE users SET is_admin = 1 WHERE id = @id`, { id: firstUser.id });
    }
  }
};
