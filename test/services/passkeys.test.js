/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const lib = vi.hoisted(() => ({
  generateRegistrationOptions: vi.fn(async (options) => ({ challenge: 'reg-challenge', options })),
  verifyRegistrationResponse: vi.fn(),
  generateAuthenticationOptions: vi.fn(async (options) => ({ challenge: 'auth-challenge', options })),
  verifyAuthenticationResponse: vi.fn(),
}));

vi.mock('@simplewebauthn/server', () => lib);

const {
  PASSKEY_CHALLENGE_TTL_MS,
  authenticationOptions,
  issueChallenge,
  registrationOptions,
  relyingPartyOf,
  userHandleOf,
  takeChallenge,
  verifyAssertion,
  verifyRegistration,
} = await import('../../lib/services/security/passkeys.js');

const RP = { rpID: 'fredy.example.com', origin: 'https://fredy.example.com' };

/**
 * @param {Partial<import('../../lib/services/storage/passkeyStorage.js').Passkey>} [extra]
 */
const storedPasskey = (extra = {}) => ({
  userId: 'u1',
  credentialId: 'cred-1',
  publicKey: new Uint8Array([1, 2, 3]),
  counter: 4,
  transports: ['internal'],
  rpId: 'fredy.example.com',
  createdAt: 1,
  lastUsedAt: null,
  locksPassword: false,
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('relyingPartyOf', () => {
  const rpOf = (origin) => relyingPartyOf({ headers: origin === undefined ? {} : { origin } });

  it('takes the host of an https origin', () => {
    expect(rpOf('https://fredy.example.com')).toEqual(RP);
    expect(rpOf('https://fredy.example.com:8443')).toEqual({
      rpID: 'fredy.example.com',
      origin: 'https://fredy.example.com:8443',
    });
  });

  it('accepts plain http on localhost, where browsers allow passkeys', () => {
    expect(rpOf('http://localhost:5173')).toEqual({ rpID: 'localhost', origin: 'http://localhost:5173' });
  });

  it.each([
    ['plain http on a LAN address', 'http://192.168.1.5:9998'],
    ['plain http on a host name', 'http://fredy.lan:9998'],
    ['https on an IP address', 'https://192.168.1.5'],
    ['https on an IPv6 address', 'https://[::1]'],
    ['an opaque origin', 'null'],
    ['no origin', undefined],
    ['garbage', 'not a url'],
  ])('refuses %s', (_label, origin) => {
    expect(rpOf(origin)).toBeNull();
  });
});

describe('challenges', () => {
  it('hands a challenge out once', () => {
    const session = {};
    issueChallenge(session, 'login', 'abc', 1000);
    expect(takeChallenge(session, 'login', 1000)).toBe('abc');
    expect(takeChallenge(session, 'login', 1000)).toBeNull();
  });

  it('drops a challenge asked for under another purpose', () => {
    const session = {};
    issueChallenge(session, 'register', 'abc', 1000);
    expect(takeChallenge(session, 'confirm', 1000)).toBeNull();
    expect(takeChallenge(session, 'register', 1000)).toBeNull();
  });

  it('refuses a challenge older than five minutes', () => {
    expect(PASSKEY_CHALLENGE_TTL_MS).toBe(5 * 60 * 1000);
    const session = {};
    issueChallenge(session, 'login', 'abc', 1000);
    expect(takeChallenge(session, 'login', 1000 + PASSKEY_CHALLENGE_TTL_MS + 1)).toBeNull();
  });

  it('has nothing to hand out on a fresh session', () => {
    expect(takeChallenge({}, 'login')).toBeNull();
  });

  // The passkey sign-in is the one public route that stores a session. One that only exists for a
  // challenge must not keep its row for the cookie's 30 days: anybody can ask for challenges.
  it('lets a session that only holds a challenge expire with it', () => {
    const anonymous = { cookie: { maxAge: 30 * 24 * 60 * 60 * 1000 } };
    issueChallenge(anonymous, 'login', 'abc', 1000);
    expect(anonymous.cookie.maxAge).toBe(PASSKEY_CHALLENGE_TTL_MS);
  });

  it('leaves the lifetime of a signed-in session alone', () => {
    const signedIn = { currentUser: 'kim', cookie: { maxAge: 30 * 24 * 60 * 60 * 1000 } };
    issueChallenge(signedIn, 'confirm', 'abc', 1000);
    expect(signedIn.cookie.maxAge).toBe(30 * 24 * 60 * 60 * 1000);
  });
});

describe('registration', () => {
  it('asks for a discoverable passkey with user verification and no attestation', async () => {
    await registrationOptions(RP, { userId: 'u1', username: 'kim' });
    const options = lib.generateRegistrationOptions.mock.calls[0][0];
    expect(options).toMatchObject({
      rpName: 'Fredy',
      rpID: 'fredy.example.com',
      userName: 'kim',
      attestationType: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    expect(new TextDecoder().decode(options.userID)).toBe('u1');
  });

  // The library hands the browser the user id as base64url. The settings page names the account to
  // the password manager the same way, and a different spelling would name nobody.
  it('creates the passkey with the user handle the status reports', async () => {
    await registrationOptions(RP, { userId: 'u-ä1', username: 'kim' });
    const options = lib.generateRegistrationOptions.mock.calls.at(-1)[0];
    expect(Buffer.from(options.userID).toString('base64url')).toBe(userHandleOf('u-ä1'));
  });

  it('returns what has to be stored', async () => {
    lib.verifyRegistrationResponse.mockResolvedValue({
      verified: true,
      registrationInfo: {
        credential: { id: 'cred-1', publicKey: new Uint8Array([9]), counter: 0, transports: ['hybrid'] },
      },
    });
    const result = await verifyRegistration(RP, { id: 'cred-1' }, 'reg-challenge');
    expect(result).toEqual({
      credentialId: 'cred-1',
      publicKey: new Uint8Array([9]),
      counter: 0,
      transports: ['hybrid'],
    });
    expect(lib.verifyRegistrationResponse.mock.calls[0][0]).toMatchObject({
      expectedChallenge: 'reg-challenge',
      expectedOrigin: RP.origin,
      expectedRPID: RP.rpID,
      requireUserVerification: true,
    });
  });

  it('returns null when the library refuses or throws', async () => {
    lib.verifyRegistrationResponse.mockResolvedValueOnce({ verified: false });
    expect(await verifyRegistration(RP, {}, 'c')).toBeNull();
    lib.verifyRegistrationResponse.mockRejectedValueOnce(new Error('bad'));
    expect(await verifyRegistration(RP, {}, 'c')).toBeNull();
  });
});

describe('assertion', () => {
  it('lists no credential for a sign-in, so the browser offers every passkey of the host', async () => {
    await authenticationOptions(RP);
    const options = lib.generateAuthenticationOptions.mock.calls[0][0];
    expect(options).toMatchObject({ rpID: RP.rpID, userVerification: 'required' });
    expect(options.allowCredentials).toBeUndefined();
  });

  it('names the stored passkey for a confirmation', async () => {
    await authenticationOptions(RP, storedPasskey());
    expect(lib.generateAuthenticationOptions.mock.calls[0][0].allowCredentials).toEqual([
      { id: 'cred-1', transports: ['internal'] },
    ]);
  });

  it('checks host, origin, challenge and user verification', async () => {
    lib.verifyAuthenticationResponse.mockResolvedValue({ verified: true, authenticationInfo: { newCounter: 5 } });
    expect(await verifyAssertion(RP, { id: 'cred-1' }, 'auth-challenge', storedPasskey())).toBe(5);
    const call = lib.verifyAuthenticationResponse.mock.calls[0][0];
    expect(call).toMatchObject({
      expectedChallenge: 'auth-challenge',
      expectedOrigin: RP.origin,
      expectedRPID: RP.rpID,
      requireUserVerification: true,
      credential: { id: 'cred-1', counter: 4, transports: ['internal'] },
    });
  });

  it('refuses a passkey of another host without asking the library', async () => {
    const result = await verifyAssertion(RP, { id: 'cred-1' }, 'c', storedPasskey({ rpId: 'other.example.com' }));
    expect(result).toBeNull();
    expect(lib.verifyAuthenticationResponse).not.toHaveBeenCalled();
  });

  it('refuses an answer from another credential', async () => {
    expect(await verifyAssertion(RP, { id: 'cred-2' }, 'c', storedPasskey())).toBeNull();
    expect(lib.verifyAuthenticationResponse).not.toHaveBeenCalled();
  });

  it('returns null when the library refuses or throws', async () => {
    lib.verifyAuthenticationResponse.mockResolvedValueOnce({ verified: false, authenticationInfo: {} });
    expect(await verifyAssertion(RP, { id: 'cred-1' }, 'c', storedPasskey())).toBeNull();
    lib.verifyAuthenticationResponse.mockRejectedValueOnce(new Error('counter'));
    expect(await verifyAssertion(RP, { id: 'cred-1' }, 'c', storedPasskey())).toBeNull();
  });
});
