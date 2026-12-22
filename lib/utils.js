/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { dirname } from 'node:path';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFile } from 'fs/promises';
import { createHash } from 'crypto';
import { DEFAULT_CONFIG } from './defaultConfig.js';
import { compileBlacklist } from './utils/blacklist.js';
import fs, { readFileSync } from 'fs';
import logger from './services/logger.js';
import { packageUp } from 'package-up';

const RE_GT = />/g;
const RE_WEBP = /\/format\/webp/gi;
const RE_EXT = /\.(jpe?g|png|gif)(\?.*)?$/i;
const HTTPS_PREFIX = 'https://';
const providersDirectoryPath = `${getDirName()}/provider`;

/**
 * Lazily load all provider modules from the provider directory.
 * Caches the resolved array to avoid re-importing on subsequent calls.
 *
 * @returns {Promise<any[]>} A list of loaded provider modules.
 */
let cachedProvidersPromise = null;

export function getProviders() {
  if (!cachedProvidersPromise) {
    cachedProvidersPromise = loadPluginModules(providersDirectoryPath);
  }
  return cachedProvidersPromise;
}

/** @type {Promise<any[]>|null} */
let cachedAdaptersPromise = null;

/**
 * Lazily load all notification adapter modules, caching the result.
 *
 * @returns {Promise<any[]>}
 */
export function getNotificationAdapters() {
  if (!cachedAdaptersPromise) {
    cachedAdaptersPromise = loadPluginModules(path.join(getDirName(), 'notification', 'adapter'));
  }
  return cachedAdaptersPromise;
}

/**
 * Import every `.js` module in a directory, in a stable order.
 *
 * Resolves against this module's own location rather than `process.cwd()`. Three call sites used
 * to spell the directory out as a CWD-relative string (`'./lib/provider'`, `'./lib//notification/
 * adapter'`), so starting Fredy from anywhere but the repository root crashed at import time,
 * before a single route was registered.
 *
 * Sequential imports work around a Vite/Vitest module-runner initialization race when providers
 * initialize configuration from a shared module.
 *
 * @param {string} directory - Absolute path of the plugin directory.
 * @returns {Promise<any[]>} The loaded modules.
 */
export async function loadPluginModules(directory) {
  const fileNames = fs
    .readdirSync(directory)
    .filter((fileName) => fileName.endsWith('.js'))
    .sort();

  const modules = [];
  for (const fileName of fileNames) {
    modules.push(await import(pathToFileURL(path.join(directory, fileName)).href));
  }
  return modules;
}

/**
 * Safely stringify a value to JSON for storage.
 * - Returns null when the input is null or undefined.
 * - Uses JSON.stringify directly otherwise.
 *
 * @template T
 * @param {T} v - Any JSON-serializable value.
 * @returns {string|null} JSON string or null.
 */
const toJson = (v) => (v == null ? null : JSON.stringify(v));

/**
 * Safely parse JSON text coming from storage.
 * - Returns the provided fallback when input is null/undefined.
 * - Returns the fallback when parsing fails.
 *
 * @template T
 * @param {string|null|undefined} txt - JSON text from DB/storage.
 * @param {T} fallback - Value to return when txt is null/invalid.
 * @returns {T} Parsed value or fallback.
 */
const fromJson = (txt, fallback) => {
  if (txt == null) return fallback;
  try {
    return JSON.parse(txt);
  } catch {
    return fallback;
  }
};

/**
 * Determine if the current process runs in development mode.
 * Returns true when NODE_ENV is not 'production'.
 * @returns {boolean}
 */
function inDevMode() {
  return process.env.NODE_ENV == null || process.env.NODE_ENV !== 'production';
}

/**
 * Check if a text matches any entry of a blacklist, ignoring case. A plain entry matches as a
 * substring, `"word"` only as a whole word, and `!term` is an exception the other entries ignore
 * (see {@link compileBlacklist}).
 * @param {string} word
 * @param {string[]} arr
 * @returns {boolean}
 */
function isOneOf(word, arr) {
  if (!arr || arr.length === 0 || word == null) return false;
  return compileBlacklist(arr).test(word);
}

/**
 * Check if a value is null or an empty string/array.
 * @param {any} val
 * @returns {boolean}
 */
function nullOrEmpty(val) {
  return val == null || val.length === 0;
}

/**
 * Convert a day time string (HH:mm) to minutes since midnight.
 *
 * Deliberately not epoch milliseconds: an epoch value has to be built with `Date#setHours`, which
 * resolves against a calendar day in one fixed zone and lands on a time that does not exist (or
 * exists twice) on the two days a year the offset shifts. Minutes-since-midnight has no date and
 * no offset in it, so the comparison is the same on every day of the year.
 *
 * @param {string} timeString - Format HH:mm
 * @returns {number} Minutes since midnight, or NaN when the string is not a valid time.
 */
function timeStringToMinutes(timeString) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(timeString).trim());
  if (match == null) {
    return NaN;
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) {
    return NaN;
  }
  return hours * 60 + minutes;
}

/**
 * Whether a string is a time zone this runtime knows.
 *
 * Asking `Intl` to build a formatter is the check itself - it throws a RangeError on anything it
 * cannot resolve. `Intl.supportedValuesOf('timeZone')` would be the tempting alternative but is
 * the wrong gate: legacy names such as `US/Eastern` or `Etc/GMT+5` resolve fine and are what a
 * `TZ=` in a compose file often carries, yet the list does not contain them.
 *
 * @param {unknown} timeZone
 * @returns {boolean}
 */
function isValidTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || timeZone.length === 0) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * The IANA zone the Node process itself runs in, for use as a fallback.
 *
 * Falls back to UTC when the runtime cannot name its own zone, which keeps callers from having to
 * handle an undefined zone.
 *
 * @returns {string}
 */
function getProcessTimeZone() {
  const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return isValidTimeZone(resolved) ? resolved : 'UTC';
}

/**
 * Wall-clock minutes since midnight at `now`, as read in `timeZone`.
 *
 * `hourCycle: 'h23'` rather than `hour12: false`: the latter is specified to pair with the h24
 * cycle, where midnight formats as `24:00`, and runtimes have historically differed on it. h23
 * pins midnight to `00`.
 *
 * @param {number} now - Epoch milliseconds.
 * @param {string} timeZone - A valid IANA zone.
 * @returns {number} Minutes since midnight in that zone.
 */
function minutesOfDayIn(now, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(now);
  const hours = Number(parts.find((part) => part.type === 'hour')?.value);
  const minutes = Number(parts.find((part) => part.type === 'minute')?.value);
  return hours * 60 + minutes;
}

/**
 * Determine whether the given timestamp is within the configured working hours, or return true when the window is not set.
 * - If workingHours is missing or either 'from' or 'to' is empty/null, returns true.
 * - Supports windows that cross midnight (e.g., from '23:00' to '06:00').
 * - A malformed time is treated as "not configured" and allows the run, so a typo cannot silently
 *   stop every job.
 *
 * The window is read in `workingHours.timeZone`. Without it the process zone applies, which is
 * what every installation did before the setting existed - and the reason the same configuration
 * used to mean different hours on a German server than in a container running UTC. Migration 34
 * writes the process zone into existing configurations so their behaviour is pinned rather than
 * following whatever host they are moved to next.
 *
 * @param {{workingHours?: {from?: string|null, to?: string|null, timeZone?: string|null}}} config - Configuration object containing working hours in 'HH:mm' format.
 * @param {number} now - Epoch milliseconds to evaluate.
 * @returns {boolean} True when execution is allowed at 'now'.
 * @example
 * // Same-day window, explicit zone
 * duringWorkingHoursOrNotSet({ workingHours: { from: '08:00', to: '17:00', timeZone: 'Europe/Berlin' } }, someTime);
 * @example
 * // Window crossing midnight
 * // For { from: '05:00', to: '00:30' } → 23:00 => true, 01:00 => false, 06:00 => true
 * duringWorkingHoursOrNotSet({ workingHours: { from: '05:00', to: '00:30' } }, Date.now());
 */
function duringWorkingHoursOrNotSet(config, now) {
  const { workingHours } = config;
  if (workingHours == null || nullOrEmpty(workingHours.from) || nullOrEmpty(workingHours.to)) {
    return true;
  }
  const from = timeStringToMinutes(workingHours.from);
  const to = timeStringToMinutes(workingHours.to);

  // If parsing fails (e.g., malformed time), be lenient and allow.
  if (isNaN(from) || isNaN(to)) {
    return true;
  }

  // An unknown zone is treated like an unset one rather than rejected here: this runs on the
  // scheduler's path, where throwing would stop every job over a settings typo.
  const timeZone = isValidTimeZone(workingHours.timeZone) ? workingHours.timeZone : getProcessTimeZone();
  const current = minutesOfDayIn(now, timeZone);

  if (to >= from) {
    // Same-day window (e.g., 08:00 - 17:00)
    return current >= from && current <= to;
  }

  // Window crosses midnight (e.g., 05:00 -> 00:30 next day)
  // Accept if we are after 'from' today OR before 'to' today (which represents next day's cutoff).
  return current >= from || current <= to;
}

/** How far ahead a run inside the working hours is looked for. */
const NEXT_RUN_HORIZON_MS = 48 * 60 * 60 * 1000;
/** The working hours repeat every day, so a day back is enough to find when they last closed. */
const CLOSED_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const CLOSED_LOOKBACK_STEP_MS = 15 * 60 * 1000;

/**
 * When the scheduler searches next, counted from the last run.
 *
 * The scheduler keeps ticking outside of working hours and skips those ticks, so the next run is the
 * first tick that falls inside the window. The real tick is a bit later than counted here, because the
 * timer only starts once a run is over. A tick that has passed is therefore skipped if the window has
 * closed since then. Otherwise it is returned as it is: that is how a stopped scheduler shows.
 *
 * @param {{interval: number, workingHours?: {from?: string|null, to?: string|null, timeZone?: string|null}}} config
 * @param {number} lastRun - Epoch milliseconds of the last run.
 * @param {number} now - Epoch milliseconds of the current time.
 * @returns {number} Epoch milliseconds of the next run.
 */
function nextRunAfter(config, lastRun, now) {
  const intervalMs = config.interval * 60_000;
  const due = lastRun + intervalMs;
  if (!(intervalMs > 0)) {
    return due;
  }
  let first = due;
  for (let time = now; time >= Math.max(due, now - CLOSED_LOOKBACK_MS); time -= CLOSED_LOOKBACK_STEP_MS) {
    if (!duringWorkingHoursOrNotSet(config, time)) {
      first = due + Math.ceil((time - due) / intervalMs) * intervalMs;
      break;
    }
  }
  for (let tick = first; tick <= first + NEXT_RUN_HORIZON_MS; tick += intervalMs) {
    if (duringWorkingHoursOrNotSet(config, tick)) {
      return tick;
    }
  }
  // A window shorter than the interval can be missed for days. There is nothing better to promise.
  return due;
}

/**
 * Return the directory name of the current module (ESM equivalent of __dirname).
 * @returns {string}
 */
function getDirName() {
  return dirname(fileURLToPath(import.meta.url));
}

/**
 * Build a sha256 hash string from the provided inputs (ignores null/empty strings).
 * Returns null if there are no valid inputs.
 * @param {...(string|null|undefined)} inputs
 * @returns {string|null}
 */
function buildHash(...inputs) {
  if (inputs == null) {
    return null;
  }
  const cleaned = inputs.filter((i) => i != null && i.length > 0);
  if (cleaned.length === 0) {
    return null;
  }
  return createHash('sha256').update(cleaned.join(',')).digest('hex');
}

/**
 * Run `worker` over `items` with at most `limit` in flight at a time.
 *
 * Both listing sweeps hit external hosts in parallel and both have to stay well below "as fast as
 * the event loop allows", so the cap is the point of the helper rather than an afterthought. A
 * worker that throws does not abort the run - its rejection is stored in the corresponding slot, so
 * one unreachable listing cannot cost the caller every other result it already paid for.
 *
 * @template T, R
 * @param {T[]} items
 * @param {number} limit Maximum concurrent workers.
 * @param {(item: T, index: number) => Promise<R>} worker
 * @returns {Promise<R[]>} Results in input order; a failed slot holds the error.
 */
async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;

  async function runOne() {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = await worker(items[i], i);
      } catch (err) {
        results[i] = /** @type {any} */ (err);
      }
    }
  }

  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, runOne);
  await Promise.all(runners);
  return results;
}

/**
 * If the config exists, but cannot be accessed, we quit Fredy as something is fishy here.
 * @returns {Promise<boolean>}
 */
export async function checkIfConfigIsAccessible() {
  const configPath = configFilePath();
  try {
    if (!fs.existsSync(configPath)) {
      return true;
    }
    fs.accessSync(configPath, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Read config JSON from disk (conf/config.json) and parse it.
 * @param {string} [targetPath] - Config file to read. Injectable so tests do not touch the real one.
 * @returns {Promise<any>} Parsed configuration object.
 */
export async function readConfigFromStorage(targetPath = configFilePath()) {
  return JSON.parse(await readFile(targetPath, 'utf8'));
}

/** Owner read and write only: conf/config.json can hold the PostgreSQL password. */
const CONFIG_FILE_MODE = 0o600;

/**
 * Absolute path of the single runtime config file.
 *
 * The location used to be spelled out three different ways (`new URL('../conf/config.json',
 * import.meta.url)` in one place, string concatenation on `getDirName()` in two others), so a
 * change to the layout had three chances to be missed.
 *
 * @returns {string}
 */
export function configFilePath() {
  return path.join(getDirName(), '..', 'conf', 'config.json');
}

/**
 * Merge changes into conf/config.json without losing keys the caller did not mention.
 *
 * Written to a temporary file and renamed into place, which is atomic on the same filesystem: a
 * crash mid-write would otherwise leave an empty or truncated config, and `refreshConfig()` treats
 * an unreadable config as "use the defaults" - silently pointing the database at `/db`.
 *
 * Written with mode 0600, also over a file that was readable by others: the file can hold the
 * PostgreSQL password. The rename hands the target the temporary file's mode.
 *
 * @param {Record<string, any>} changes - Keys to set. Everything else in the file is preserved.
 * @param {string} [targetPath] - Config file to update. Injectable so tests do not touch the real one.
 * @returns {Record<string, any>} The config as it now is on disk.
 */
export function updateConfigOnDisk(changes, targetPath = configFilePath()) {
  let current;
  try {
    current = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
  } catch {
    // No readable config yet - start from the defaults rather than from nothing, so a broken file
    // cannot silently drop sqlitepath and repoint the database.
    current = { ...DEFAULT_CONFIG };
  }
  const merged = { ...current, ...changes };
  const tempPath = `${targetPath}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(merged, null, 2), { mode: CONFIG_FILE_MODE });
  // A temporary file left over from a crash keeps its old mode, which `mode` above does not change.
  fs.chmodSync(tempPath, CONFIG_FILE_MODE);
  fs.renameSync(tempPath, targetPath);
  return merged;
}

/**
 * Ensure conf/config.json exists and is complete, creating or repairing it as needed.
 *
 * Called once from the entrypoint, before anything reads the config. It used to also keep a
 * module-level copy of the parsed config, but nothing ever read that copy - every consumer goes
 * through `readConfigFromStorage()` or the settings cache - so the copy was pure drift risk.
 *
 * @param {string} [targetPath] - Config file to use. Injectable so tests do not touch the real one.
 * @returns {Promise<Record<string, any>>} The config as it now stands on disk.
 * @throws {Error} When the file exists but cannot be read, parsed, or is not a JSON object.
 */
export async function refreshConfig(targetPath = configFilePath()) {
  checkIfConfigExistsAndWriteIfNot(targetPath);

  let stored;
  try {
    stored = await readConfigFromStorage(targetPath);
  } catch (error) {
    // Deliberately not repaired. This used to overwrite the file with the defaults, which meant a
    // config that was merely unreadable - a truncated write, a bad edit, wrong permissions - had
    // `sqlitepath` silently reset to `/db`. Fredy would then come up against an empty database
    // while the real one sat untouched somewhere else, which to the operator is indistinguishable
    // from having lost everything, and the config that pointed at it was gone too. A file that
    // exists but cannot be read is a question only the operator can answer.
    throw new Error(
      `The configuration at ${targetPath} exists but could not be read or parsed. Refusing to start rather than replacing it with defaults, which would repoint the database. Fix or delete the file - Fredy recreates it with defaults when it is absent.`,
      { cause: error },
    );
  }

  if (stored == null || typeof stored !== 'object' || Array.isArray(stored)) {
    throw new Error(
      `The configuration at ${targetPath} is not a JSON object. Refusing to start rather than replacing it with defaults, which would repoint the database.`,
    );
  }

  // Backfill anything a older install is missing, so later readers do not each need a fallback.
  const missing = Object.entries(DEFAULT_CONFIG).filter(([key]) => stored[key] == null);
  return missing.length > 0 ? updateConfigOnDisk(Object.fromEntries(missing), targetPath) : stored;
}

/**
 * If the config file does not exist, create it with DEFAULT_CONFIG.
 * @param {string} [configPath] - Config file to create. Injectable so tests do not touch the real one.
 * @returns {void}
 */
const checkIfConfigExistsAndWriteIfNot = (configPath = configFilePath()) => {
  if (fs.existsSync(configPath)) return;

  logger.info('Could not find config file. Will create one with default values now');
  try {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify({ ...DEFAULT_CONFIG }, null, 2), { mode: CONFIG_FILE_MODE });
  } catch (error) {
    // Named explicitly because the bare errno is unhelpful here: in a container this path is a
    // mounted volume, and "EACCES" alone does not tell the operator that the mount is what needs
    // fixing.
    throw new Error(`No configuration at ${configPath}, and it could not be created.`, { cause: error });
  }
};

/**
 * Normalize image URLs:
 * - Trim, remove stray '>' characters.
 * - Convert '/format/webp' segments to '/format/jpg'.
 * - Enforce HTTPS and ensure a valid image extension (jpg/png/gif). If URL contains '.jpg' without query, cut trailing parts.
 * - Return null for invalid inputs.
 * @param {string} url
 * @returns {string|null}
 */
const normalizeImageUrl = (url) => {
  if (typeof url !== 'string' || url.length === 0) return null;

  let u = url.trim().replace(RE_GT, '');
  if (RE_WEBP.test(u)) u = u.replace(RE_WEBP, '/format/jpg');
  if (!u.startsWith(HTTPS_PREFIX)) return null;
  if (!RE_EXT.test(u)) {
    const jpgIdx = u.toLowerCase().lastIndexOf('.jpg');
    if (jpgIdx > -1) u = u.slice(0, jpgIdx + 4);
  }
  return u;
};

/**
 * returns Fredy's version
 * @returns {Promise<*|string>}
 */
async function getPackageVersion() {
  try {
    const packagePath = await packageUp();
    const packageJson = readFileSync(packagePath, 'utf8');
    const json = JSON.parse(packageJson);
    return json.version;
  } catch (error) {
    logger.error('Error reading version from package.json', error);
  }
  return 'N/A';
}

/**
 * Sleep helper
 * @param {number} ms milliseconds to wait
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Return a random integer between min and max (inclusive).
 * @param {number} min - Minimum integer value.
 * @param {number} max - Maximum integer value.
 * @returns {number} A random integer N where min <= N <= max.
 */
function randomBetween(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

// The config is populated by index.js during startup. It used to also be refreshed by a top-level
// await here, which ran on every import of this module and duplicated the entrypoint's own call.

export {
  isOneOf,
  normalizeImageUrl,
  inDevMode,
  nullOrEmpty,
  duringWorkingHoursOrNotSet,
  nextRunAfter,
  isValidTimeZone,
  getProcessTimeZone,
  getDirName,
  sleep,
  randomBetween,
  mapLimit,
  buildHash,
  getPackageVersion,
  toJson,
  fromJson,
};
