/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

// Migration: Adding a settings table to store important (config) settings instead of using config file
import fs from 'fs';
import { nanoid } from 'nanoid';
import logger from '../../../logger.js';
import { configFilePath, updateConfigOnDisk } from '../../../../utils.js';

const MOVED_SETTINGS = ['interval', 'port', 'workingHours', 'demoMode', 'analyticsEnabled'];

export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings
    (
      id           TEXT PRIMARY KEY,
      create_date  INTEGER NOT NULL,
      user_id      TEXT,
      name         TEXT    NOT NULL,
      value        jsonb   NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_settings_name ON settings (name);
  `);

  // Helper to insert one setting row
  const insertSetting = (name, rawValue) => {
    try {
      const id = nanoid();
      const createDate = Date.now();
      const value = JSON.stringify(rawValue);
      db.prepare(
        `INSERT INTO settings (id, create_date, name, value)
         VALUES (@id, @create_date, @name, @value)`,
      ).run({ id, create_date: createDate, name, value });
    } catch {
      // Ignore duplicate inserts if any (unique by name)
    }
  };

  // Migrate currently existing config.json into settings
  try {
    const configPath = configFilePath();

    // Defaults
    const defaults = {
      interval: '60',
      port: 9998,
      workingHours: { from: '', to: '' },
      demoMode: false,
      analyticsEnabled: true,
    };

    let config = {};
    if (fs.existsSync(configPath)) {
      const file = fs.readFileSync(configPath, 'utf8');
      try {
        config = JSON.parse(file) || {};
      } catch (parseErr) {
        // If parsing fails, still proceed with defaults
        logger.error(parseErr);
        config = {};
      }
    }

    // Insert each known setting, using the value from config when present, otherwise default
    insertSetting('interval', config.interval != null ? config.interval : defaults.interval);
    insertSetting('port', config.port != null ? config.port : defaults.port);
    insertSetting('workingHours', config.workingHours != null ? config.workingHours : defaults.workingHours);
    insertSetting('demoMode', config.demoMode != null ? config.demoMode : defaults.demoMode);
    insertSetting(
      'analyticsEnabled',
      config.analyticsEnabled != null ? config.analyticsEnabled : defaults.analyticsEnabled,
    );

    // Only the moved settings leave the file. This migration also runs on every fresh SQLite file -
    // a backup on PostgreSQL, the target of a move back to SQLite - while conf/config.json holds
    // the database block, and rewriting the file as `{ sqlitepath }` dropped it: Fredy then came up
    // on an empty SQLite after its next restart. A file with none of them is not written at all.
    const moved = MOVED_SETTINGS.filter((name) => name in config);
    if (moved.length > 0) {
      // JSON drops keys whose value is undefined, so this removes them and keeps the rest.
      updateConfigOnDisk(Object.fromEntries(moved.map((name) => [name, undefined])), configPath);
    }
  } catch (e) {
    logger.error(e);
  }
}
