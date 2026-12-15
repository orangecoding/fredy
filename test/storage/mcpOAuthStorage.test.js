/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'crypto';

/**
 * The MCP OAuth credential store, run against a real, migrated database.
 *
 * What matters here is the lifecycle rather than any single query: a code becomes tokens once, a
 * refresh token rotates, a replayed refresh token takes the whole family down including the access
 * token that is still live, and the sweep removes what has expired without touching what has not.
 */
describe('mcp oauth storage', () => {
  const NOW = 1_800_000_000_000;
  const HOUR = 60 * 60 * 1000;
  const RESOURCE = 'https://fredy.example/api/mcp';

  let db;
  let storage;

  beforeEach(async () => {
    vi.resetModules();
    const { addUsers, createTestDb } = await import('../helpers/testDb.js');
    db = await createTestDb();
    await addUsers('u1', 'u2');
    storage = await import('../../lib/mcp/mcpOAuthStorage.js');
    // Only the clock: the PostgreSQL driver keeps its own timers.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const verifier = 'v'.repeat(43);
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

  const grant = async ({ userId = 'u1', clientName = 'Claude', scopes = ['mcp:read'] } = {}) => {
    const client = await storage.createClient({ clientName, redirectUris: ['https://claude.ai/cb'] });
    const code = await storage.createAuthorizationCode({
      clientId: client.clientId,
      userId,
      redirectUri: 'https://claude.ai/cb',
      codeChallenge: challenge,
      resource: RESOURCE,
      scopes,
    });
    const tokens = await storage.redeemAuthorizationCode({
      code,
      clientId: client.clientId,
      redirectUri: 'https://claude.ai/cb',
      codeVerifier: verifier,
    });
    return { client, tokens };
  };

  it('names its tables after the MCP resource they serve', async () => {
    const tables = (await db.listTables()).filter((name) => name.includes('oauth'));
    expect(tables).toEqual([
      'mcp_oauth_access_tokens',
      'mcp_oauth_authorization_codes',
      'mcp_oauth_clients',
      'mcp_oauth_refresh_tokens',
    ]);
  });

  it('turns a code into tokens exactly once', async () => {
    const { client, tokens } = await grant();
    expect(await storage.validateAccessToken(tokens.accessToken, RESOURCE)).toEqual({
      userId: 'u1',
      scopes: ['mcp:read'],
    });
    expect(await storage.validateAccessToken(tokens.accessToken, 'https://other.example/api/mcp')).toBeNull();
    expect(
      await storage.redeemAuthorizationCode({
        code: 'not-the-code',
        clientId: client.clientId,
        redirectUri: 'https://claude.ai/cb',
        codeVerifier: verifier,
      }),
    ).toBeNull();
  });

  it('revokes the live access token when a refresh token is replayed', async () => {
    const { client, tokens } = await grant();
    const rotated = await storage.refreshAccessToken({ refreshToken: tokens.refreshToken, clientId: client.clientId });
    expect(rotated).not.toBeNull();
    expect(await storage.validateAccessToken(rotated.accessToken, RESOURCE)).not.toBeNull();

    // Replay of the already-rotated token: someone other than the legitimate client has it.
    expect(
      await storage.refreshAccessToken({ refreshToken: tokens.refreshToken, clientId: client.clientId }),
    ).toBeNull();

    expect(await storage.validateAccessToken(rotated.accessToken, RESOURCE)).toBeNull();
    expect(await storage.validateAccessToken(tokens.accessToken, RESOURCE)).toBeNull();
    expect(
      await storage.refreshAccessToken({ refreshToken: rotated.refreshToken, clientId: client.clientId }),
    ).toBeNull();
  });

  it('lists one grant per client a user has authorized and lets them revoke it', async () => {
    const mine = await grant({ clientName: 'Claude' });
    await grant({ userId: 'u2', clientName: 'ChatGPT' });
    await storage.refreshAccessToken({ refreshToken: mine.tokens.refreshToken, clientId: mine.client.clientId });

    expect(await storage.listGrants('u1')).toEqual([
      { clientId: mine.client.clientId, clientName: 'Claude', grantedAt: NOW, scopes: ['mcp:read'] },
    ]);

    expect(await storage.revokeGrant('u1', mine.client.clientId)).toBe(true);
    expect(await storage.listGrants('u1')).toEqual([]);
    expect(await storage.validateAccessToken(mine.tokens.accessToken, RESOURCE)).toBeNull();
    expect(await storage.listGrants('u2')).toHaveLength(1);
  });

  /**
   * The settings page shows what each connection may do. A grant approved before the write tools
   * existed carries only `mcp:read`, and reporting it as anything else would tell somebody their
   * connection can write when every write tool will refuse it.
   */
  it('reports what each grant may actually do', async () => {
    await grant({ clientName: 'Claude', scopes: ['mcp:read', 'mcp:write'] });
    await grant({ clientName: 'Old connector', scopes: ['mcp:read'] });

    const byName = Object.fromEntries(
      (await storage.listGrants('u1')).map((entry) => [entry.clientName, entry.scopes]),
    );

    expect(byName['Claude']).toEqual(['mcp:read', 'mcp:write']);
    expect(byName['Old connector']).toEqual(['mcp:read']);
  });

  it('keeps the scopes across a refresh, so a read-only grant does not gain write access by aging', async () => {
    const readOnly = await grant({ scopes: ['mcp:read'] });

    const rotated = await storage.refreshAccessToken({
      refreshToken: readOnly.tokens.refreshToken,
      clientId: readOnly.client.clientId,
    });

    expect(rotated.scopes).toEqual(['mcp:read']);
    expect(await storage.validateAccessToken(rotated.accessToken, RESOURCE)).toEqual({
      userId: 'u1',
      scopes: ['mcp:read'],
    });
    expect((await storage.listGrants('u1'))[0].scopes).toEqual(['mcp:read']);
  });

  it('answers with the union when one client holds tokens of differing scope', async () => {
    // What a reconnection looks like mid-flight: the old read-only family is still live while the
    // new one has write. The client can obtain a token that writes, so the page must say so.
    const client = await storage.createClient({ clientName: 'Claude', redirectUris: ['https://claude.ai/cb'] });
    for (const scopes of [['mcp:read'], ['mcp:read', 'mcp:write']]) {
      const code = await storage.createAuthorizationCode({
        clientId: client.clientId,
        userId: 'u1',
        redirectUri: 'https://claude.ai/cb',
        codeChallenge: challenge,
        resource: RESOURCE,
        scopes,
      });
      await storage.redeemAuthorizationCode({
        code,
        clientId: client.clientId,
        redirectUri: 'https://claude.ai/cb',
        codeVerifier: verifier,
      });
    }

    expect(await storage.listGrants('u1')).toEqual([
      { clientId: client.clientId, clientName: 'Claude', grantedAt: NOW, scopes: ['mcp:read', 'mcp:write'] },
    ]);
  });

  it('does not let a user revoke another user’s grant', async () => {
    const theirs = await grant({ userId: 'u2' });
    expect(await storage.revokeGrant('u1', theirs.client.clientId)).toBe(false);
    expect(await storage.listGrants('u2')).toHaveLength(1);
  });

  it('sweeps expired credentials and clients that never completed a grant', async () => {
    const live = await grant();
    await storage.createClient({ clientName: 'abandoned', redirectUris: ['https://x.example/cb'] });
    await storage.createAuthorizationCode({
      clientId: live.client.clientId,
      userId: 'u1',
      redirectUri: 'https://claude.ai/cb',
      codeChallenge: challenge,
      resource: RESOURCE,
      scopes: ['mcp:read'],
    });

    // Nothing has expired yet, and the abandoned registration is younger than the grace period.
    expect(await storage.sweepExpired()).toBe(0);

    vi.setSystemTime(NOW + 2 * HOUR);
    const removed = await storage.sweepExpired();
    // One expired code, one expired access token, one orphaned client.
    expect(removed).toBe(3);
    expect((await db.get(`SELECT count(*) AS n FROM mcp_oauth_clients`)).n).toBe(1);
    expect((await db.get(`SELECT count(*) AS n FROM mcp_oauth_authorization_codes`)).n).toBe(0);
    expect((await db.get(`SELECT count(*) AS n FROM mcp_oauth_access_tokens`)).n).toBe(0);
    // The refresh token is still valid, so the grant survives.
    expect(await storage.listGrants('u1')).toHaveLength(1);
  });
});
