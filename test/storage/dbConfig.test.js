/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  defaultSslMode,
  describeTarget,
  parsePostgresUrl,
  readDatabaseConfig,
  toPgClientConfig,
} from '../../lib/services/storage/dbConfig.js';

const PASSWORD = `p@:/#%'" ä`;

const postgres = (overrides = {}) => ({
  sqlitepath: '/db',
  database: { client: 'postgres', host: 'db.lan', name: 'fredy', user: 'fredy', password: PASSWORD, ...overrides },
});

/** The message of what `fn` throws, so a test can check what it names and what it leaves out. */
function thrownBy(fn) {
  try {
    fn();
  } catch (error) {
    return error.message;
  }
  throw new Error('Expected the call to throw');
}

describe('readDatabaseConfig', () => {
  it('stays on SQLite in sqlitepath when there is no database block', () => {
    expect(readDatabaseConfig({ sqlitepath: '/db' })).toEqual({ client: 'sqlite', path: '/db' });
  });

  it('stays on SQLite when the block says so', () => {
    expect(readDatabaseConfig({ sqlitepath: '/data', database: { client: 'sqlite' } })).toEqual({
      client: 'sqlite',
      path: '/data',
    });
  });

  it('fills in the default port and an encrypted connection to a server elsewhere', () => {
    expect(readDatabaseConfig(postgres())).toEqual({
      client: 'postgres',
      host: 'db.lan',
      port: 5432,
      name: 'fredy',
      user: 'fredy',
      password: PASSWORD,
      sslmode: 'require',
    });
  });

  it('does without encryption on this machine', () => {
    expect(readDatabaseConfig(postgres({ host: 'localhost' })).sslmode).toBe('disable');
  });

  it('takes a port written as text, as a hand edit easily does', () => {
    expect(readDatabaseConfig(postgres({ port: '5433' })).port).toBe(5433);
  });

  it('keeps the CA file for a verified connection', () => {
    const target = readDatabaseConfig(postgres({ sslmode: 'verify-full', sslCa: '/conf/ca.pem' }));
    expect(target).toMatchObject({ sslmode: 'verify-full', sslCa: '/conf/ca.pem' });
  });

  it('takes a missing password as an empty one, for servers that trust the network', () => {
    const config = postgres();
    delete config.database.password;
    expect(readDatabaseConfig(config).password).toBe('');
  });

  it.each([
    ['host', { host: '' }],
    ['name', { name: undefined }],
    ['user', { user: 7 }],
    ['port', { port: 70000 }],
    ['port', { port: 'five' }],
    ['password', { password: 1234 }],
    ['sslmode', { sslmode: 'prefer' }],
    ['sslCa', { sslmode: 'require', sslCa: '/conf/ca.pem' }],
  ])('names the field when %s is wrong, never the password', (field, overrides) => {
    const message = thrownBy(() => readDatabaseConfig(postgres(overrides)));
    expect(message).toContain(`database.${field}`);
    expect(message).not.toContain(PASSWORD);
  });

  it('refuses a client it does not know', () => {
    expect(thrownBy(() => readDatabaseConfig({ sqlitepath: '/db', database: { client: 'mysql' } }))).toContain(
      'database.client',
    );
  });
});

describe('defaultSslMode', () => {
  it.each(['localhost', '127.0.0.1', '::1', '/var/run/postgresql'])('does without encryption for %s', (host) => {
    expect(defaultSslMode(host)).toBe('disable');
  });

  it.each(['db.lan', '10.0.0.5', 'postgres'])('encrypts the connection to %s', (host) => {
    expect(defaultSslMode(host)).toBe('require');
  });
});

describe('describeTarget', () => {
  it('says whether a password is set without ever carrying it', () => {
    const described = describeTarget(readDatabaseConfig(postgres()));
    expect(described).toEqual({
      client: 'postgres',
      host: 'db.lan',
      port: 5432,
      name: 'fredy',
      user: 'fredy',
      sslmode: 'require',
      passwordSet: true,
    });
    expect(JSON.stringify(described)).not.toContain(PASSWORD);
  });

  it('says so when there is no password', () => {
    expect(describeTarget(readDatabaseConfig(postgres({ password: '' }))).passwordSet).toBe(false);
  });

  it('shows the folder of a SQLite database', () => {
    expect(describeTarget(readDatabaseConfig({ sqlitepath: '/db' }))).toEqual({ client: 'sqlite', path: '/db' });
  });
});

describe('parsePostgresUrl', () => {
  it('decodes every character a password can hold', () => {
    expect(parsePostgresUrl('postgres://u%40x:p%40%3A%2F%23%25%27%22%20%C3%A4@h:5433/db?sslmode=require')).toEqual({
      host: 'h',
      port: 5433,
      name: 'db',
      user: 'u@x',
      password: PASSWORD,
      sslmode: 'require',
    });
  });

  it('reads the postgresql:// spelling and leaves out what the URL does not say', () => {
    expect(parsePostgresUrl('postgresql://fredy@db.lan/fredy')).toEqual({
      host: 'db.lan',
      name: 'fredy',
      user: 'fredy',
    });
  });

  it('reads an IPv6 host without its brackets', () => {
    expect(parsePostgresUrl('postgres://u:p@[::1]:5432/db').host).toBe('::1');
  });

  it.each([
    ['another scheme', 'https://u:secret-pw@h/db'],
    ['no URL at all', 'secret-pw is not a url'],
    ['an SSL mode PostgreSQL has but Fredy does not offer', 'postgres://u:secret-pw@h/db?sslmode=prefer'],
  ])('refuses %s without repeating the input', (_case, url) => {
    expect(thrownBy(() => parsePostgresUrl(url))).not.toContain('secret-pw');
  });
});

describe('toPgClientConfig', () => {
  let dir;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fredy-dbconfig-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const target = (overrides) => readDatabaseConfig(postgres(overrides));

  it('hands pg the connection under its own names', () => {
    expect(toPgClientConfig(target({ sslmode: 'disable' }))).toEqual({
      host: 'db.lan',
      port: 5432,
      database: 'fredy',
      user: 'fredy',
      password: PASSWORD,
      ssl: false,
    });
  });

  it('encrypts without checking the certificate on require', () => {
    expect(toPgClientConfig(target({ sslmode: 'require' })).ssl).toEqual({ rejectUnauthorized: false });
  });

  it('checks the certificate against the system CAs on verify-full', () => {
    expect(toPgClientConfig(target({ sslmode: 'verify-full' })).ssl).toEqual({ rejectUnauthorized: true });
  });

  it('checks the certificate against the given CA file on verify-full', () => {
    const caFile = path.join(dir, 'ca.pem');
    fs.writeFileSync(caFile, 'CA CONTENT');
    expect(toPgClientConfig(target({ sslmode: 'verify-full', sslCa: caFile })).ssl).toEqual({
      ca: 'CA CONTENT',
      rejectUnauthorized: true,
    });
  });

  it('names the CA file it cannot read', () => {
    const missing = path.join(dir, 'missing.pem');
    expect(thrownBy(() => toPgClientConfig(target({ sslmode: 'verify-full', sslCa: missing })))).toContain(
      'database.sslCa',
    );
  });
});
