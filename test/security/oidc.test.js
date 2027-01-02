/*
 * Copyright (c) 2027 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import db from '../../lib/services/storage/db.js';
import {
  claimValues,
  localLoginAllowed,
  prepareOidcSettings,
  redirectUri,
  roleFromClaims,
  usernameFromClaims,
  validateOidcSettings,
  provisionOidcUser,
} from '../../lib/services/security/oidc.js';
import * as oidcIdentityStorage from '../../lib/services/storage/oidcIdentityStorage.js';
import * as userStorage from '../../lib/services/storage/userStorage.js';
import { createTestDb } from '../helpers/testDb.js';

const mocked = vi.hoisted(() => ({ readConfigFromStorage: vi.fn() }));

vi.mock('../../lib/utils.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readConfigFromStorage: mocked.readConfigFromStorage,
}));

const ISSUER = 'https://identity.example/realms/fredy';
const SETTINGS = {
  oidcUsernameClaim: 'preferred_username',
  oidcRolesClaim: 'groups',
  oidcAdminValues: 'fredy-admin',
  oidcUserValues: 'fredy-user',
  oidcLinkByUsername: false,
};

beforeEach(async () => {
  await createTestDb();
  mocked.readConfigFromStorage.mockResolvedValue({});
});

afterAll(async () => {
  await db.close();
});

describe('OIDC claim mapping', () => {
  it('reads nested string or array claims by a safe dot path', () => {
    const claims = { realm: { groups: ['fredy-user', 4, ''], username: 'alice' } };
    expect(claimValues(claims, 'realm.groups')).toEqual(['fredy-user']);
    expect(claimValues(claims, 'realm.username')).toEqual(['alice']);
    expect(claimValues(claims, 'toString')).toEqual([]);
    expect(claimValues(claims, 'realm..groups')).toEqual([]);
  });

  it('maps admin before user and rejects an unlisted role when user values are configured', () => {
    expect(roleFromClaims({ groups: ['fredy-user', 'fredy-admin'] }, SETTINGS)).toBe('admin');
    expect(roleFromClaims({ groups: ['fredy-user'] }, SETTINGS)).toBe('user');
    expect(roleFromClaims({ groups: ['other'] }, SETTINGS)).toBeNull();
    expect(roleFromClaims({}, { ...SETTINGS, oidcUserValues: '' })).toBe('user');
  });

  it('requires a usable username claim', () => {
    expect(usernameFromClaims({ preferred_username: ' alice ' }, SETTINGS)).toBe('alice');
    expect(usernameFromClaims({ preferred_username: 'x'.repeat(201) }, SETTINGS)).toBeNull();
    expect(usernameFromClaims({}, SETTINGS)).toBeNull();
  });
});

describe('OIDC settings', () => {
  const valid = {
    oidcEnabled: true,
    oidcIssuerUrl: ISSUER,
    oidcClientId: 'fredy',
    oidcScopes: 'openid profile email',
    oidcUsernameClaim: 'preferred_username',
    oidcRolesClaim: 'groups',
    oidcDisableLocalLogin: false,
  };

  it('validates issuer, client, scopes and claim paths', () => {
    expect(validateOidcSettings(valid)).toBeNull();
    expect(validateOidcSettings({ ...valid, oidcIssuerUrl: 'http://idp.example' })).toMatch(/HTTPS/);
    expect(validateOidcSettings({ ...valid, oidcIssuerUrl: 'http://localhost:8080' })).toBeNull();
    expect(validateOidcSettings({ ...valid, oidcClientId: '' })).toMatch(/oidcClientId/);
    expect(validateOidcSettings({ ...valid, oidcScopes: 'profile email' })).toMatch(/openid/);
    expect(validateOidcSettings({ ...valid, oidcUsernameClaim: 'profile..name' })).toMatch(/claim path/);
    expect(validateOidcSettings({ ...valid, oidcEnabled: false, oidcDisableLocalLogin: true })).toMatch(
      /must be enabled/,
    );
  });

  it('keeps an existing write-only client secret when a form submits it empty', () => {
    expect(prepareOidcSettings({ oidcClientSecret: '' }, { oidcClientSecret: 'keep-me' })).toEqual({
      oidcClientSecret: 'keep-me',
    });
    expect(prepareOidcSettings({ oidcClientSecret: '' })).toEqual({});
  });

  it('builds a stable callback from the configured base URL or the request origin', () => {
    expect(
      redirectUri({ protocol: 'http', headers: { host: 'local.test' } }, { baseUrl: 'https://fredy.example' }),
    ).toBe('https://fredy.example/api/login/oidc/callback');
    expect(redirectUri({ protocol: 'https', headers: { host: 'fredy.example' } }, {})).toBe(
      'https://fredy.example/api/login/oidc/callback',
    );
  });

  it('uses the config-file override only when local login is disabled', async () => {
    expect(await localLoginAllowed({ oidcDisableLocalLogin: false })).toBe(true);
    expect(await localLoginAllowed({ oidcDisableLocalLogin: true })).toBe(false);
    mocked.readConfigFromStorage.mockResolvedValueOnce({ allowLocalLoginOverride: true });
    expect(await localLoginAllowed({ oidcDisableLocalLogin: true })).toBe(true);
  });
});

describe('OIDC user provisioning', () => {
  it('creates an identity once and synchronizes promotion and demotion on subsequent sign-ins', async () => {
    const claims = { sub: 'subject-1', preferred_username: 'alice', groups: ['fredy-user'] };
    const created = await provisionOidcUser(claims, ISSUER, SETTINGS);
    expect(created).toMatchObject({ username: 'alice', isAdmin: false });
    expect(await oidcIdentityStorage.getUserIdByIdentity(ISSUER, 'subject-1')).toBe(created.userId);

    const promoted = await provisionOidcUser({ ...claims, groups: ['fredy-admin'] }, ISSUER, SETTINGS);
    expect(promoted.userId).toBe(created.userId);
    expect((await userStorage.getUser(created.userId)).isAdmin).toBe(true);

    const demoted = await provisionOidcUser(claims, ISSUER, SETTINGS);
    expect(demoted.userId).toBe(created.userId);
    expect((await userStorage.getUser(created.userId)).isAdmin).toBe(false);
    expect((await db.get('SELECT COUNT(*) AS count FROM users')).count).toBe(1);
  });

  it('refuses users without an explicitly allowed role', async () => {
    await expect(
      provisionOidcUser({ sub: 'subject-no-role', preferred_username: 'alice', groups: ['other'] }, ISSUER, SETTINGS),
    ).rejects.toMatchObject({ code: 'role' });
    expect((await db.get('SELECT COUNT(*) AS count FROM users')).count).toBe(0);
  });

  it('links an existing username only when explicitly enabled', async () => {
    await userStorage.upsertUser({ userId: 'existing', username: 'alice', password: 'local-password', isAdmin: false });
    const claims = { sub: 'subject-existing', preferred_username: 'alice', groups: ['fredy-user'] };
    await expect(provisionOidcUser(claims, ISSUER, SETTINGS)).rejects.toMatchObject({ code: 'account' });

    const linked = await provisionOidcUser(claims, ISSUER, { ...SETTINGS, oidcLinkByUsername: true });
    expect(linked.userId).toBe('existing');
    expect(await oidcIdentityStorage.getUserIdByIdentity(ISSUER, 'subject-existing')).toBe('existing');
  });

  it('refuses an ambiguous case-insensitive username collision even when linking is enabled', async () => {
    await db.execute(`INSERT INTO users (id, username, password) VALUES ('one', 'alice', 'x'), ('two', 'Alice', 'x')`);
    await expect(
      provisionOidcUser({ sub: 'subject-collision', preferred_username: 'ALICE', groups: ['fredy-user'] }, ISSUER, {
        ...SETTINGS,
        oidcLinkByUsername: true,
      }),
    ).rejects.toMatchObject({ code: 'account' });
  });
});
