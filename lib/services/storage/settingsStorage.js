/*
 * Copyright (c) 2027 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { nanoid } from 'nanoid';
import db from './db.js';
import { fromJson, readConfigFromStorage, toJson } from '../../utils.js';

// In-memory cache for compiled settings config
/** @type {Record<string, any>|null} */
let cachedSettingsConfig = null;
/** @type {string[]} */
let cachedConfigFileSettingNames = [];

/**
 * Build a config object from DB rows of settings.
 * - Unwraps stored shape { value: any } into raw values.
 * - Values explicitly present in conf/config.json take precedence over database rows.
 * @param {{name:string, value:string|null}[]} rows
 * @param {Record<string, any>} configValues
 * @returns {Record<string, any>}
 */
function compileSettings(rows, configValues) {
  const config = {};
  for (const r of rows) {
    const parsed = fromJson(r.value, null);
    // unwrap { value: any } if present
    config[r.name] = parsed && typeof parsed === 'object' && 'value' in parsed ? parsed.value : parsed;
  }
  return {
    ...config,
    ...configValues,
  };
}

/** Bumped by every global write, so a refresh that raced one can tell. */
let settingsGeneration = 0;

/**
 * Force reload the settings config cache from DB and return it.
 * @returns {Record<string, any>}
 */
export async function refreshSettingsCache() {
  const generation = settingsGeneration;
  const rows = await db.query(`SELECT name, value FROM settings WHERE user_id IS NULL`);
  // The database block stays out: it holds the PostgreSQL password, and the settings travel to the
  // admin settings answer and the debug bundle. Whoever needs it reads conf/config.json itself.
  const { database: _database, ...configValues } = await readConfigFromStorage();
  const compiled = compileSettings(rows, configValues);
  // Only cached when nothing was written while config.json was being read. Otherwise the rows read
  // before that write would be cached after it, and a setting just saved (proxy auth switched off,
  // say) stayed in force until the next global write or a restart.
  if (generation === settingsGeneration) {
    cachedSettingsConfig = compiled;
    cachedConfigFileSettingNames = Object.keys(configValues).filter((name) => name !== 'sqlitepath');
  }
  return compiled;
}

/**
 * Get the names of settings explicitly supplied by conf/config.json.
 *
 * The database connection and SQLite data path are infrastructure, not editable global settings.
 * @returns {string[]}
 */
export function getConfigFileSettingNames() {
  return [...cachedConfigFileSettingNames];
}

/**
 * Retrieves user-specific settings from the database.
 * @param {string} userId
 * @returns {Record<string, any>}
 */
export async function getUserSettings(userId) {
  if (!userId || typeof userId !== 'string') {
    return {};
  }
  const userRows = await db.query(`SELECT name, value FROM settings WHERE user_id = @userId`, { userId });
  return compileSettings(userRows, {});
}

/**
 * Normalize the configured distance-check addresses to an array.
 *
 * @param {Record<string, any>} settings
 * @returns {import('../../types/listing.js').Address[]}
 */
export function getAddresses(settings) {
  return Array.isArray(settings?.home_addresses) ? settings.home_addresses : [];
}

/**
 * Get the compiled settings config. Loads it once and caches the result.
 *
 * Returns *everything* stored globally, secrets included, and is therefore only safe for
 * server-side callers. Anything that serializes settings into an HTTP response must use
 * {@link getPublicSettings} instead.
 * @returns {Record<string, any>}
 */
export async function getSettings() {
  if (cachedSettingsConfig == null) {
    return refreshSettingsCache();
  }
  return cachedSettingsConfig;
}

/**
 * Setting names that must never leave the process.
 *
 * The settings table is a flat key/value store that gets serialized wholesale by the settings
 * endpoint, so a secret stored in it is one forgotten filter away from being handed to every
 * logged-in user. Filtering at the source means a new secret only has to be listed here once,
 * rather than remembered at every call site that returns settings.
 * @type {Set<string>}
 */
/**
 * The second column of the unique index `idx_settings_name_user_id`, spelled as each database's
 * index was created: ON CONFLICT has to name the index expression exactly, and SQLite tells IFNULL
 * from COALESCE.
 */
const GLOBAL_SETTING_KEY = {
  sqlite: "IFNULL(user_id, 'GLOBAL_SETTING')",
  postgres: "COALESCE(user_id, 'GLOBAL_SETTING')",
};

const NON_SERIALIZABLE_SETTINGS = new Set(['session_secret', 'proxyAuthSecret', 'oidcClientSecret', 'web_push_vapid']);

/** Bookkeeping of the database choice and the last migration, which no settings page shows. */
const INTERNAL_SETTINGS = new Set(['allowLocalLoginOverride', 'databaseChoiceMade', 'databaseLastMigration']);

/**
 * Global settings with every secret removed - the only variant safe to put in an HTTP response.
 *
 * Note this still contains admin-level configuration (proxy URL, database path, port). Callers
 * serving non-admins have to narrow it further; see the general settings route.
 * @returns {Promise<Record<string, any>>}
 */
export async function getPublicSettings() {
  const all = await getSettings();
  return Object.fromEntries(
    Object.entries(all).filter(([name]) => !NON_SERIALIZABLE_SETTINGS.has(name) && !INTERNAL_SETTINGS.has(name)),
  );
}

/**
 * Get or create a persistent session signing secret.
 * Generated once and stored in the settings table under the key 'session_secret'.
 * @returns {Promise<string>}
 */
export async function getOrCreateSessionSecret() {
  const settings = await getSettings();
  if (settings.session_secret) return settings.session_secret;
  const secret = nanoid(64);
  await upsertSettings({ session_secret: secret });
  return secret;
}

/**
 * Upsert settings rows.
 * - Accepts an object map of name -> value, or an entry {name, value}.
 * - id: random string (nanoid) when inserting
 * - create_date: epoch ms when inserting
 * - name: unique key
 * - value: JSON string of the raw value (no wrapper)
 * @param {Record<string, any>|{name:string, value:any}|[string, any][]} settingsMapOrEntry
 * @returns {void}
 */
// Upsert one or more settings by name. Accepts either a single pair or an object map.
// Preferred usage: upsertSettings({ settingName: any, another: any })
export async function upsertSettings(settingsMapOrEntry, userId = null) {
  const entries = Array.isArray(settingsMapOrEntry)
    ? settingsMapOrEntry
    : typeof settingsMapOrEntry === 'object' &&
        settingsMapOrEntry != null &&
        'name' in settingsMapOrEntry &&
        'value' in settingsMapOrEntry
      ? [[settingsMapOrEntry.name, settingsMapOrEntry.value]]
      : Object.entries(settingsMapOrEntry || {});

  for (const [name, rawValue] of entries) {
    if (rawValue === null) {
      await db.execute(
        `DELETE FROM settings WHERE name = @name AND (user_id = @userId OR (user_id IS NULL AND @userId IS NULL))`,
        {
          name,
          userId,
        },
      );
    } else {
      const id = nanoid();
      const create_date = Date.now();
      const json = toJson(rawValue);
      await db.execute(
        `INSERT INTO settings (id, create_date, name, value, user_id)
       VALUES (@id, @create_date, @name, @value, @userId)
       ON CONFLICT(name, ${GLOBAL_SETTING_KEY[db.dialect]}) DO UPDATE SET value = excluded.value`,
        { id, create_date, name, value: json, userId },
      );
    }
  }
  // Invalidate cache synchronously so the next getSettings() call rebuilds it.
  // refreshSettingsCache() is async (reads config.json), so we cannot await it
  // here without making upsertSettings async everywhere. Nulling is safe because
  // getSettings() will call refreshSettingsCache() on the next invocation.
  if (userId == null) {
    settingsGeneration += 1;
    cachedSettingsConfig = null;
  }
}
