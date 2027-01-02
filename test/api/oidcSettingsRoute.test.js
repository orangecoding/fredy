/*
 * Copyright (c) 2027 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  ensureDemoUserExists: vi.fn(),
  getConfigFileSettingNames: vi.fn(() => []),
  getSettings: vi.fn(),
  isAdmin: vi.fn(),
  trackPoi: vi.fn(),
  upsertSettings: vi.fn(),
}));

vi.mock('../../lib/services/storage/settingsStorage.js', () => ({
  getConfigFileSettingNames: mocks.getConfigFileSettingNames,
  getSettings: mocks.getSettings,
  getPublicSettings: vi.fn(),
  upsertSettings: mocks.upsertSettings,
}));
vi.mock('../../lib/services/storage/userStorage.js', () => ({ ensureDemoUserExists: mocks.ensureDemoUserExists }));
vi.mock('../../lib/api/security.js', () => ({ isAdmin: mocks.isAdmin }));
vi.mock('../../lib/services/tracking/Tracker.js', () => ({ trackPoi: mocks.trackPoi }));

const plugin = (await import('../../lib/api/routes/generalSettingsRoute.js')).default;
let postSettings;

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.getConfigFileSettingNames.mockReturnValue([]);
  mocks.isAdmin.mockReturnValue(true);
  mocks.getSettings.mockResolvedValue({
    oidcEnabled: false,
    oidcDisableLocalLogin: false,
    oidcClientSecret: 'stored-secret',
  });
  mocks.upsertSettings.mockResolvedValue(undefined);
  mocks.ensureDemoUserExists.mockResolvedValue(undefined);
  mocks.trackPoi.mockResolvedValue(undefined);
  const routes = {};
  await plugin({
    get: (path, handler) => (routes[`GET ${path}`] = handler),
    post: (path, handler) => (routes[`POST ${path}`] = handler),
  });
  postSettings = routes['POST /'];
});

function replyDouble() {
  return {
    statusCode: 200,
    body: undefined,
    code(statusCode) {
      this.statusCode = statusCode;
      return this;
    },
    send(body) {
      this.body = body;
      return this;
    },
  };
}

describe('OIDC admin settings route', () => {
  it('rejects an insecure issuer before saving any settings', async () => {
    const reply = replyDouble();
    await postSettings(
      { body: { oidcEnabled: true, oidcIssuerUrl: 'http://idp.example', oidcClientId: 'fredy' } },
      reply,
    );

    expect(reply.statusCode).toBe(400);
    expect(reply.body.error).toMatch(/HTTPS/);
    expect(mocks.upsertSettings).not.toHaveBeenCalled();
  });

  it('keeps the write-only secret and ignores a posted break-glass override', async () => {
    const reply = replyDouble();
    await postSettings(
      {
        body: {
          oidcEnabled: true,
          oidcIssuerUrl: 'https://identity.example/realms/fredy',
          oidcClientId: 'fredy',
          oidcClientSecret: '',
          oidcScopes: 'openid profile email',
          oidcUsernameClaim: 'preferred_username',
          oidcRolesClaim: 'groups',
          oidcDisableLocalLogin: false,
          allowLocalLoginOverride: true,
        },
      },
      reply,
    );

    expect(reply.statusCode).toBe(200);
    expect(mocks.upsertSettings).toHaveBeenCalledOnce();
    expect(mocks.upsertSettings.mock.calls[0][0]).toMatchObject({ oidcClientSecret: 'stored-secret' });
    expect(mocks.upsertSettings.mock.calls[0][0]).not.toHaveProperty('allowLocalLoginOverride');
  });

  it('ignores a setting supplied by conf/config.json before validating or saving it', async () => {
    mocks.getConfigFileSettingNames.mockReturnValue(['browserCdpUrl']);
    const reply = replyDouble();

    await postSettings({ body: { browserCdpUrl: 'not a URL' } }, reply);

    expect(reply.statusCode).toBe(200);
    expect(mocks.upsertSettings).toHaveBeenCalledWith({});
  });

  it('refuses disabling local sign-in while OIDC is disabled', async () => {
    const reply = replyDouble();
    await postSettings({ body: { oidcEnabled: false, oidcDisableLocalLogin: true } }, reply);

    expect(reply.statusCode).toBe(400);
    expect(reply.body.error).toMatch(/OIDC must be enabled/);
    expect(mocks.upsertSettings).not.toHaveBeenCalled();
  });
});
