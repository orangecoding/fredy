/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, expect, it } from 'vitest';
import {
  copiedRows,
  defaultSslMode,
  formatBytes,
  isCancellable,
  isRunning,
  isWorthFollowing,
  passwordFromUrl,
  secondsFor,
  sqliteFiles,
  targetBody,
  targetLabel,
} from '../../ui/src/views/admin/pages/database/migrationView.js';
import { ADMIN_SETTINGS_PAGES, adminSettingsPagesFor } from '../../ui/src/views/settings/settingsPages.js';

describe('the database assistant', () => {
  it('takes the password from a pasted URL itself, decoded, since the server never echoes it', () => {
    expect(passwordFromUrl('postgres://fredy:p%40ss%3Aword@db.lan:5432/fredy')).toBe('p@ss:word');
    expect(passwordFromUrl('postgresql://fredy@db.lan/fredy')).toBe('');
    expect(passwordFromUrl('not a url')).toBe('');
  });

  it('presets TLS the way the server does: off on this machine, required elsewhere', () => {
    expect(defaultSslMode('localhost')).toBe('disable');
    expect(defaultSslMode('127.0.0.1')).toBe('disable');
    expect(defaultSslMode('/var/run/postgresql')).toBe('disable');
    expect(defaultSslMode('db.lan')).toBe('require');
    expect(defaultSslMode('')).toBe('require');
  });

  it('sends the fields of the form and nothing else, the CA path only with a checked certificate', () => {
    const form = {
      url: 'postgres://x',
      host: ' db.lan ',
      port: '5433',
      name: 'fredy',
      user: 'fredy',
      password: 'secret',
      sslmode: 'require',
      sslCa: '/etc/ca.pem',
    };

    expect(targetBody(form)).toEqual({
      client: 'postgres',
      host: 'db.lan',
      port: 5433,
      name: 'fredy',
      user: 'fredy',
      password: 'secret',
      sslmode: 'require',
    });
    expect(targetBody({ ...form, sslmode: 'verify-full' }).sslCa).toBe('/etc/ca.pem');
  });

  it('names a database the way the pages show it', () => {
    expect(targetLabel({ client: 'postgres', host: 'db.lan', port: 5432, name: 'fredy', user: 'fredy' })).toBe(
      'fredy@db.lan:5432/fredy',
    );
    expect(targetLabel({ client: 'sqlite', path: '/db' })).toBe('/db/listings.db');
    expect(sqliteFiles('/db')).toEqual(['/db/listings.db', '/db/listings.db-wal', '/db/listings.db-shm']);
    expect(sqliteFiles('data/')).toEqual(['data/listings.db', 'data/listings.db-wal', 'data/listings.db-shm']);
  });

  it('adds up the progress of every table it heard of', () => {
    expect(copiedRows({ users: 3, jobs: 20, listings: 1500 })).toBe(1523);
    expect(copiedRows({})).toBe(0);
  });

  it('can be cancelled until the counts are compared, and runs until it ended', () => {
    expect(['waiting-for-jobs', 'creating', 'migrating', 'copying'].every(isCancellable)).toBe(true);
    expect(['comparing', 'switching', 'removing', 'done'].some(isCancellable)).toBe(false);
    expect(isRunning({ phase: 'removing' })).toBe(true);
    expect(['done', 'failed', 'cancelled'].some((phase) => isRunning({ phase }))).toBe(false);
    expect(isRunning(null)).toBe(false);
  });

  it('follows a run in progress, and the end of the run it followed, which a stream that was down missed', () => {
    expect(isWorthFollowing({ id: 'a', phase: 'copying' }, null)).toBe(true);
    expect(isWorthFollowing({ id: 'a', phase: 'done' }, 'a')).toBe(true);
    expect(isWorthFollowing({ id: 'a', phase: 'failed' }, 'b')).toBe(false);
    expect(isWorthFollowing({ id: 'a', phase: 'done' }, null)).toBe(false);
    expect(isWorthFollowing(null, 'a')).toBe(false);
  });

  it('gives a rough duration, never less than a few seconds', () => {
    expect(secondsFor(0)).toBe(5);
    expect(secondsFor(184_203)).toBeGreaterThan(60);
    expect(secondsFor(184_203)).toBeLessThan(240);
  });

  it('writes sizes the short way', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(412 * 1024 * 1024)).toBe('412 MB');
  });
});

describe('the Database page in the administration', () => {
  it('sits right after Backup', () => {
    const paths = ADMIN_SETTINGS_PAGES.map((page) => page.path);
    expect(paths.indexOf('/admin/database')).toBe(paths.indexOf('/admin/backup') + 1);
  });

  it('is left out in demo mode, where the database cannot be changed', () => {
    expect(adminSettingsPagesFor({ demoMode: true }).map((page) => page.path)).not.toContain('/admin/database');
    expect(adminSettingsPagesFor({ demoMode: false }).map((page) => page.path)).toContain('/admin/database');
  });
});
