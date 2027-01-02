/*
 * Copyright (c) 2027 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';

const mocks = vi.hoisted(() => ({
  authorizationCodeGrant: vi.fn(),
  buildAuthorizationUrl: vi.fn(),
  calculatePKCECodeChallenge: vi.fn(),
  clientSecretBasic: vi.fn(),
  discovery: vi.fn(),
  fetchUserInfo: vi.fn(),
  getSettings: vi.fn(),
  lastLogin: vi.fn(),
  none: vi.fn(),
  provisionOidcUser: vi.fn(),
  randomNonce: vi.fn(),
  randomPKCECodeVerifier: vi.fn(),
  randomState: vi.fn(),
  startSession: vi.fn(),
  tokenClaims: null,
  logError: vi.fn(),
}));

vi.mock('openid-client', () => ({
  authorizationCodeGrant: mocks.authorizationCodeGrant,
  buildAuthorizationUrl: mocks.buildAuthorizationUrl,
  calculatePKCECodeChallenge: mocks.calculatePKCECodeChallenge,
  ClientSecretBasic: mocks.clientSecretBasic,
  discovery: mocks.discovery,
  fetchUserInfo: mocks.fetchUserInfo,
  None: mocks.none,
  randomNonce: mocks.randomNonce,
  randomPKCECodeVerifier: mocks.randomPKCECodeVerifier,
  randomState: mocks.randomState,
  allowInsecureRequests: () => {},
}));

vi.mock('../../lib/services/storage/settingsStorage.js', () => ({ getSettings: mocks.getSettings }));
vi.mock('../../lib/services/storage/userStorage.js', () => ({ setLastLoginToNow: mocks.lastLogin }));
vi.mock('../../lib/services/security/oidc.js', () => {
  class OidcProvisionError extends Error {}
  return {
    OidcProvisionError,
    provisionOidcUser: mocks.provisionOidcUser,
    redirectUri: () => 'https://fredy.example/api/login/oidc/callback',
  };
});
vi.mock('../../lib/services/logger.js', () => ({ default: { error: mocks.logError } }));
vi.mock('../../lib/api/security.js', () => ({ startSession: mocks.startSession }));

const ISSUER = 'https://identity.example/realms/fredy';
const SETTINGS = {
  oidcEnabled: true,
  oidcIssuerUrl: ISSUER,
  oidcClientId: 'fredy-client',
  oidcClientSecret: '',
  oidcScopes: 'openid profile email',
  oidcUsernameClaim: 'preferred_username',
  oidcRolesClaim: 'groups',
  oidcAdminValues: '',
  oidcUserValues: '',
  baseUrl: 'https://fredy.example',
};

let app;
let session;

async function buildApp() {
  const plugin = (await import('../../lib/api/routes/oidcRoute.js')).default;
  app = Fastify();
  app.addHook('onRequest', async (request) => {
    request.session = session;
  });
  await app.register(plugin, { prefix: '/api/login/oidc' });
  await app.ready();
  return app;
}

beforeEach(async () => {
  vi.clearAllMocks();
  session = { cookie: {}, regenerate: vi.fn(async () => {}) };
  mocks.getSettings.mockResolvedValue({ ...SETTINGS });
  mocks.discovery.mockResolvedValue({});
  mocks.none.mockReturnValue({});
  mocks.clientSecretBasic.mockReturnValue({});
  mocks.randomPKCECodeVerifier.mockReturnValue('verifier-1');
  mocks.calculatePKCECodeChallenge.mockResolvedValue('challenge-1');
  mocks.randomState.mockReturnValue('state-1');
  mocks.randomNonce.mockReturnValue('nonce-1');
  mocks.buildAuthorizationUrl.mockImplementation((_config, parameters) => {
    const url = new URL('https://identity.example/authorize');
    for (const [name, value] of Object.entries(parameters)) url.searchParams.set(name, value);
    return url;
  });
  mocks.tokenClaims = { sub: 'subject-1', iss: ISSUER, preferred_username: 'alice' };
  mocks.authorizationCodeGrant.mockImplementation(async () => ({
    claims: () => mocks.tokenClaims,
    access_token: 'access',
  }));
  mocks.fetchUserInfo.mockResolvedValue({});
  mocks.provisionOidcUser.mockResolvedValue({ userId: 'user-1', username: 'alice', isAdmin: false });
  mocks.startSession.mockImplementation(async (request, userId) => {
    await request.session.regenerate();
    request.session.currentUser = userId;
  });
});

afterEach(async () => {
  await app?.close();
  app = null;
});

describe('OIDC routes', () => {
  it('starts an authorization-code login with state, nonce and S256 PKCE in the session', async () => {
    const server = await buildApp();
    const response = await server.inject({
      method: 'GET',
      url: '/api/login/oidc/start?returnTo=%2Flistings%3Factive%3Dtrue',
      headers: { host: 'fredy.example' },
    });

    expect(response.statusCode).toBe(302);
    const location = new URL(response.headers.location);
    expect(location.searchParams.get('state')).toBe('state-1');
    expect(location.searchParams.get('nonce')).toBe('nonce-1');
    expect(location.searchParams.get('code_challenge')).toBe('challenge-1');
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    expect(session.oidcPending['state-1']).toMatchObject({
      verifier: 'verifier-1',
      returnTo: '/listings?active=true',
    });
  });

  it('validates the callback state, provisions the user and creates a fresh session', async () => {
    const server = await buildApp();
    session.oidcPending = {
      'state-1': {
        state: 'state-1',
        nonce: 'nonce-1',
        verifier: 'verifier-1',
        callback: 'https://fredy.example/api/login/oidc/callback',
        createdAt: Date.now(),
        returnTo: '/dashboard',
      },
    };
    const response = await server.inject({
      method: 'GET',
      url: '/api/login/oidc/callback?state=state-1&code=authorization-code',
      headers: { host: 'fredy.example' },
    });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/dashboard');
    expect(mocks.authorizationCodeGrant).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ search: '?state=state-1&code=authorization-code' }),
      { expectedState: 'state-1', expectedNonce: 'nonce-1', pkceCodeVerifier: 'verifier-1' },
    );
    expect(mocks.provisionOidcUser).toHaveBeenCalledWith(mocks.tokenClaims, ISSUER, expect.any(Object));
    expect(mocks.startSession).toHaveBeenCalledWith(expect.any(Object), 'user-1');
    expect(session.currentUser).toBe('user-1');
    expect(mocks.lastLogin).toHaveBeenCalledWith({ userId: 'user-1' });
    expect(session.oidcPending).not.toHaveProperty('state-1');
  });

  it('fills a missing username from userinfo without replacing ID-token claims', async () => {
    const server = await buildApp();
    mocks.getSettings.mockResolvedValue({ ...SETTINGS, oidcUserValues: 'fredy-user' });
    mocks.tokenClaims = { sub: 'subject-1', iss: ISSUER, groups: ['fredy-user'] };
    mocks.fetchUserInfo.mockResolvedValue({ preferred_username: 'alice', groups: ['other'] });
    session.oidcPending = {
      'state-1': {
        state: 'state-1',
        nonce: 'nonce-1',
        verifier: 'verifier-1',
        callback: 'https://fredy.example/api/login/oidc/callback',
        createdAt: Date.now(),
        returnTo: null,
      },
    };

    await server.inject({
      method: 'GET',
      url: '/api/login/oidc/callback?state=state-1&code=authorization-code',
      headers: { host: 'fredy.example' },
    });

    expect(mocks.fetchUserInfo).toHaveBeenCalledWith({}, 'access', 'subject-1');
    expect(mocks.provisionOidcUser).toHaveBeenCalledWith(
      { sub: 'subject-1', iss: ISSUER, groups: ['fredy-user'], preferred_username: 'alice' },
      ISSUER,
      expect.any(Object),
    );
  });

  it('logs the step, the settings in use and the cause when discovery fails', async () => {
    const server = await buildApp();
    mocks.getSettings.mockResolvedValue({ ...SETTINGS, oidcIssuerUrl: 'https://unreachable.example/realm' });
    const cause = Object.assign(new Error('getaddrinfo ENOTFOUND unreachable.example'), { code: 'ENOTFOUND' });
    mocks.discovery.mockRejectedValue(new TypeError('fetch failed', { cause }));

    const response = await server.inject({ method: 'GET', url: '/api/login/oidc/start' });

    expect(response.headers.location).toBe('/#/login?sso=unavailable');
    const [message] = mocks.logError.mock.calls.at(-1);
    expect(message).toContain('OIDC sign-in could not start during discovery');
    expect(message).toContain('issuer=https://unreachable.example/realm');
    expect(message).toContain('clientId=fredy-client');
    expect(message).toContain('clientSecret=not set');
    expect(message).toContain('redirectUri=https://fredy.example/api/login/oidc/callback');
    expect(message).toContain('ENOTFOUND');
  });

  it('never logs the client secret itself', async () => {
    const server = await buildApp();
    mocks.getSettings.mockResolvedValue({ ...SETTINGS, oidcClientSecret: 'super-secret-value' });
    mocks.discovery.mockRejectedValue(new Error('boom'));

    await server.inject({ method: 'GET', url: '/api/login/oidc/start' });

    const [message] = mocks.logError.mock.calls.at(-1);
    expect(message).toContain('clientSecret=set');
    expect(message).not.toContain('super-secret-value');
  });

  it('logs the error the identity provider sent back', async () => {
    const server = await buildApp();
    session.oidcPending = {
      'state-1': { state: 'state-1', callback: 'https://fredy.example/api/login/oidc/callback', createdAt: Date.now() },
    };

    const response = await server.inject({
      method: 'GET',
      url: '/api/login/oidc/callback?state=state-1&error=access_denied&error_description=User%20not%20assigned',
    });

    expect(response.headers.location).toBe('/#/login?sso=denied');
    expect(mocks.logError).toHaveBeenCalledWith(
      'OIDC sign-in was refused by the identity provider: access_denied (User not assigned).',
    );
  });

  it('redirects a missing or mismatched state to a local error page', async () => {
    const server = await buildApp();
    const response = await server.inject({
      method: 'GET',
      url: '/api/login/oidc/callback?state=wrong&code=authorization-code',
      headers: { host: 'fredy.example' },
    });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/#/login?sso=state');
    expect(mocks.authorizationCodeGrant).not.toHaveBeenCalled();
    expect(mocks.logError.mock.calls.at(-1)[0]).toContain('OIDC callback rejected: unknown state');
  });
});
