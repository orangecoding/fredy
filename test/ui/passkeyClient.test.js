/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const browser = vi.hoisted(() => ({
  sendSignal: vi.fn(),
  startAuthentication: vi.fn(),
  startRegistration: vi.fn(),
}));
vi.mock('@simplewebauthn/browser', () => browser);

const { passkeyProblem, passkeySupport, passkeyWorksHere, tellPasswordManager } =
  await import('../../ui/src/services/passkey/passkeyClient.js');

/**
 * @param {{secure?: boolean, hostname?: string, webAuthn?: boolean}} [options]
 * @returns {Object} Just enough of a window for {@link passkeySupport}.
 */
const fakeWindow = ({ secure = true, hostname = 'fredy.example.com', webAuthn = true } = {}) => ({
  isSecureContext: secure,
  location: { hostname },
  ...(webAuthn ? { PublicKeyCredential: function PublicKeyCredential() {} } : {}),
});

describe('passkeySupport', () => {
  it('is supported over https on a host name', () => {
    expect(passkeySupport(fakeWindow())).toBe('supported');
  });

  it('is supported on localhost', () => {
    expect(passkeySupport(fakeWindow({ hostname: 'localhost' }))).toBe('supported');
  });

  it('needs a secure context', () => {
    expect(passkeySupport(fakeWindow({ secure: false, hostname: 'fredy.lan' }))).toBe('insecure');
  });

  it.each(['192.168.1.5', '127.0.0.1', '[::1]', '[fe80::1]'])('needs a host name, not the address %s', (hostname) => {
    expect(passkeySupport(fakeWindow({ hostname }))).toBe('insecure');
  });

  it('knows a browser without WebAuthn', () => {
    expect(passkeySupport(fakeWindow({ webAuthn: false }))).toBe('unsupported');
  });

  it('has nothing to offer without a window', () => {
    expect(passkeySupport(undefined)).toBe('insecure');
  });
});

// Whether the login page can offer the passkey of an account that refused its password, or has to
// send the owner to the address the passkey was made on.
describe('passkeyWorksHere', () => {
  it('is true on the host the passkey was made on', () => {
    expect(passkeyWorksHere('fredy.example.com', fakeWindow())).toBe(true);
  });

  it('is false on another host name', () => {
    expect(passkeyWorksHere('fredy.example.com', fakeWindow({ hostname: 'fredy.lan' }))).toBe(false);
  });

  it('is false where the browser cannot use passkeys at all', () => {
    expect(passkeyWorksHere('192.168.1.5', fakeWindow({ hostname: '192.168.1.5' }))).toBe(false);
    expect(passkeyWorksHere('fredy.example.com', fakeWindow({ webAuthn: false }))).toBe(false);
  });

  it('is false without a host to compare', () => {
    expect(passkeyWorksHere(undefined, fakeWindow())).toBe(false);
  });
});

describe('passkeyProblem', () => {
  it('reads a cancelled browser prompt', () => {
    expect(passkeyProblem({ cancelled: true })).toBe('cancelled');
  });

  it('passes the server code on', () => {
    expect(passkeyProblem({ status: 403, json: { code: 'wrong-password' } })).toBe('wrong-password');
    expect(passkeyProblem({ status: 401, json: { code: 'passkey-wrong-host', host: 'a' } })).toBe('passkey-wrong-host');
  });

  it('names too many attempts', () => {
    expect(passkeyProblem({ status: 429, json: {} })).toBe('rate-limited');
  });

  it('falls back to a plain failure', () => {
    expect(passkeyProblem({ status: 500, json: {} })).toBe('failed');
    expect(passkeyProblem(new Error('boom'))).toBe('failed');
    expect(passkeyProblem(undefined)).toBe('failed');
  });
});

// A removed passkey stays in the password manager, which keeps offering it. The signal tells the
// manager which passkeys of this account still count on this host; it hides or deletes the rest.
// It must never leave out one Fredy still accepts: with password sign-in off, that is the way in.
describe('tellPasswordManager', () => {
  const status = (passkey, userHandle = 'dTE') => ({ passkey, passwordLocked: false, userHandle });
  const here = { rpId: 'fredy.example.com', credentialId: 'cred-1', createdAt: 1, lastUsedAt: null };

  beforeEach(() => {
    browser.sendSignal.mockReset();
    browser.sendSignal.mockResolvedValue(undefined);
  });

  it('keeps the passkey Fredy accepts on this host', async () => {
    await tellPasswordManager(status(here), fakeWindow());
    expect(browser.sendSignal).toHaveBeenCalledWith({
      signalName: 'allAcceptedCredentials',
      rpID: 'fredy.example.com',
      userID: 'dTE',
      allAcceptedCredentialIDs: ['cred-1'],
    });
  });

  it('lets the manager drop every passkey of the account once it has none', async () => {
    await tellPasswordManager(status(null), fakeWindow());
    expect(browser.sendSignal).toHaveBeenCalledWith(expect.objectContaining({ allAcceptedCredentialIDs: [] }));
  });

  it('accepts none on this host when the passkey belongs to another one', async () => {
    await tellPasswordManager(status({ ...here, rpId: 'fredy.lan' }), fakeWindow());
    expect(browser.sendSignal).toHaveBeenCalledWith(
      expect.objectContaining({ rpID: 'fredy.example.com', allAcceptedCredentialIDs: [] }),
    );
  });

  it('says nothing when it does not know the id of a passkey Fredy still accepts', async () => {
    await tellPasswordManager(status({ ...here, credentialId: undefined }), fakeWindow());
    expect(browser.sendSignal).not.toHaveBeenCalled();
  });

  it('says nothing without the user handle', async () => {
    await tellPasswordManager({ passkey: null, passwordLocked: false }, fakeWindow());
    await tellPasswordManager(undefined, fakeWindow());
    expect(browser.sendSignal).not.toHaveBeenCalled();
  });

  it('says nothing where passkeys do not work', async () => {
    await tellPasswordManager(status(null), fakeWindow({ hostname: '192.168.1.5' }));
    expect(browser.sendSignal).not.toHaveBeenCalled();
  });

  it('shrugs off a browser that cannot take the signal', async () => {
    browser.sendSignal.mockRejectedValue(new Error('This browser does not support it'));
    await expect(tellPasswordManager(status(null), fakeWindow())).resolves.toBeUndefined();
  });
});
