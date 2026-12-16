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
  isNewer,
  isRunning,
  formFromUrl,
  isWorthFollowing,
  secondsFor,
  sqliteFiles,
  targetBody,
  targetLabel,
  urlFromForm,
} from '../../ui/src/views/admin/pages/database/migrationView.js';
import { ADMIN_SETTINGS_PAGES, adminSettingsPagesFor } from '../../ui/src/views/settings/settingsPages.js';

describe('the database assistant', () => {
  const FORM = {
    host: 'db.lan',
    port: '5432',
    name: 'fredy',
    user: 'fredy',
    password: '',
    sslmode: 'require',
    sslCa: '',
    sslTouched: false,
  };
  const fieldsOf = ({ host, port, name, user, password, sslmode, sslCa, sslTouched }) => ({
    host,
    port,
    name,
    user,
    password,
    sslmode,
    sslCa,
    sslTouched,
  });

  it('fills every field from a URL, decoded, and empties those the URL leaves out', () => {
    expect(
      formFromUrl(
        'postgres://u%40x:p%40ss%3A%2F%23%25%27%22%20%C3%A4@db.example.org:5433/my%20db?sslmode=verify-full&sslrootcert=%2Fetc%2Fca.pem',
        FORM,
      ),
    ).toEqual({
      host: 'db.example.org',
      port: '5433',
      name: 'my db',
      user: 'u@x',
      password: 'p@ss:/#%\'" ä',
      sslmode: 'verify-full',
      sslCa: '/etc/ca.pem',
      sslTouched: true,
    });
    expect(formFromUrl('postgresql://localhost/fredy', { ...FORM, password: 'old' })).toEqual({
      ...FORM,
      host: 'localhost',
      user: '',
      sslmode: 'disable',
    });
  });

  it('keeps everything else of the form', () => {
    expect(formFromUrl('postgres://db.lan/fredy', { ...FORM, other: 1 }).other).toBe(1);
  });

  it('reads nothing from what is no PostgreSQL URL (yet)', () => {
    for (const text of ['postg', 'mysql://u@h/db', 'postgres://u:%zz@h/db', 'postgres://h/db?sslmode=prefer']) {
      expect({ text, form: formFromUrl(text, FORM) }).toEqual({ text, form: null });
    }
  });

  it('writes the URL from the fields, and reading it back gives the same fields', () => {
    const forms = [
      { ...FORM, user: 'u@x', password: 'p@ss:/#%\'" ä', name: 'my db', port: '5433' },
      { ...FORM, host: '::1', sslmode: 'disable' },
      { ...FORM, host: '/var/run/postgresql', sslmode: 'disable' },
      { ...FORM, sslmode: 'verify-full', sslCa: '/etc/ca.pem', sslTouched: true },
      { ...FORM, host: 'localhost', sslmode: 'require', sslTouched: true },
    ];
    for (const form of forms) {
      expect(fieldsOf(formFromUrl(urlFromForm(form), FORM))).toEqual(fieldsOf(form));
    }
  });

  it('names TLS in the URL only once someone picked it, so it keeps following the host', () => {
    expect(urlFromForm(FORM)).toBe('postgres://fredy@db.lan:5432/fredy');
    expect(urlFromForm({ ...FORM, password: 's3cret', sslTouched: true })).toBe(
      'postgres://fredy:s3cret@db.lan:5432/fredy?sslmode=require',
    );
  });

  it('has no URL for a form without host, user and password', () => {
    expect(urlFromForm({ ...FORM, host: '', user: '' })).toBe('');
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

  it('takes a state of the run only when it is newer than the one shown', () => {
    const shown = { id: 'r1', phase: 'copying', seq: 5 };

    expect(isNewer({ id: 'r1', phase: 'waiting-for-jobs', seq: 0 }, shown)).toBe(false);
    expect(isNewer({ id: 'r1', phase: 'copying', seq: 5 }, shown)).toBe(true);
    expect(isNewer({ id: 'r1', phase: 'done', seq: 9 }, shown)).toBe(true);
    expect(isNewer({ id: 'r2', phase: 'waiting-for-jobs', seq: 0 }, shown)).toBe(true);
    expect(isNewer(shown, null)).toBe(true);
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
