/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { isIP } from 'node:net';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';

/**
 * The WebAuthn ceremonies behind passkey sign-in, on top of `@simplewebauthn/server`.
 *
 * The relying party is the host the browser is on, read from the request's `Origin` header. Fredy
 * has no fixed public address (`baseUrl` is optional and often a LAN address), and a passkey is
 * bound to the host it was created on anyway, so that host is stored with the passkey and has to
 * match on every use.
 *
 * Challenges live in the server-side session, one at a time, for {@link PASSKEY_CHALLENGE_TTL_MS},
 * and are gone after the first attempt to use them.
 *
 * @typedef {{rpID: string, origin: string}} RelyingParty
 * @typedef {'register'|'login'|'confirm'} ChallengePurpose
 */

/** How long a browser has to answer a challenge. */
export const PASSKEY_CHALLENGE_TTL_MS = 5 * 60 * 1000;

const RP_NAME = 'Fredy';

/**
 * The relying party a request comes from, or null when passkeys cannot work there.
 *
 * Browsers offer passkeys only in a secure context and only for a host name, never for an IP
 * address: https on a host name, or plain http on `localhost`.
 *
 * @param {{headers: Record<string, string|undefined>}} request
 * @returns {RelyingParty|null}
 */
export function relyingPartyOf(request) {
  const header = request.headers?.origin;
  if (typeof header !== 'string' || header === '' || header === 'null') return null;
  let url;
  try {
    url = new URL(header);
  } catch {
    return null;
  }
  const host = url.hostname;
  if (host === '' || isIP(host.replace(/^\[|\]$/g, '')) !== 0) return null;
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && host === 'localhost');
  if (!secure) return null;
  return { rpID: host, origin: url.origin };
}

/**
 * Remember the challenge a browser was just sent. Replaces any earlier one.
 *
 * A session nobody is signed in to (the passkey sign-in, a public route) exists only for the
 * challenge, so its cookie and with it its stored row (`expiryOf` in sessionStore.js) last as long
 * as the challenge rather than the usual 30 days. Anybody can ask for challenges, and the hourly
 * sweep now deletes those rows. A sign-in regenerates the session with the usual lifetime.
 *
 * @param {Object} session - `request.session`.
 * @param {ChallengePurpose} purpose
 * @param {string} challenge
 * @param {number} [now]
 * @returns {void}
 */
export function issueChallenge(session, purpose, challenge, now = Date.now()) {
  session.passkeyChallenge = { purpose, challenge, expiresAt: now + PASSKEY_CHALLENGE_TTL_MS };
  if (!session.currentUser && session.cookie) {
    session.cookie.maxAge = PASSKEY_CHALLENGE_TTL_MS;
  }
}

/**
 * Take the challenge out of the session. It is removed whatever the outcome, so an answer can be
 * checked against it once.
 *
 * @param {Object} session - `request.session`.
 * @param {ChallengePurpose} purpose
 * @param {number} [now]
 * @returns {string|null} The challenge, or null when there is none for this purpose or it expired.
 */
export function takeChallenge(session, purpose, now = Date.now()) {
  const stored = session.passkeyChallenge;
  if (stored == null) return null;
  session.passkeyChallenge = null;
  if (stored.purpose !== purpose || !(now <= stored.expiresAt)) return null;
  return typeof stored.challenge === 'string' ? stored.challenge : null;
}

/**
 * The user handle a user's passkey is created with, as base64url: the bytes of the user id
 * {@link registrationOptions} hands the library. The settings page names the account to the
 * password manager with it.
 *
 * @param {string} userId
 * @returns {string}
 */
export function userHandleOf(userId) {
  return Buffer.from(userId, 'utf8').toString('base64url');
}

/**
 * Options for creating a user's passkey: discoverable, so signing in needs no user name, with user
 * verification (PIN or biometrics), and without attestation, which Fredy has no use for.
 *
 * @param {RelyingParty} rp
 * @param {{userId: string, username: string}} user
 * @returns {Promise<Object>} `PublicKeyCredentialCreationOptionsJSON` for the browser.
 */
export function registrationOptions(rp, { userId, username }) {
  return generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: rp.rpID,
    userID: new TextEncoder().encode(userId),
    userName: username,
    userDisplayName: username,
    attestationType: 'none',
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
}

/**
 * Check the browser's answer to {@link registrationOptions}.
 *
 * @param {RelyingParty} rp
 * @param {Object} response - `RegistrationResponseJSON` from the browser.
 * @param {string} challenge
 * @returns {Promise<{credentialId: string, publicKey: Uint8Array, counter: number, transports: string[]}|null>}
 *   What to store, or null when the answer does not hold.
 */
export async function verifyRegistration(rp, response, challenge) {
  try {
    const result = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      requireUserVerification: true,
    });
    if (!result.verified) return null;
    const { id, publicKey, counter, transports } = result.registrationInfo.credential;
    return { credentialId: id, publicKey, counter, transports: transports ?? [] };
  } catch {
    return null;
  }
}

/**
 * Options for using a passkey. Without `passkey` (signing in) no credential is named, so the
 * browser offers every passkey it holds for this host; with one (confirming an action) only that.
 *
 * @param {RelyingParty} rp
 * @param {import('../storage/passkeyStorage.js').Passkey} [passkey]
 * @returns {Promise<Object>} `PublicKeyCredentialRequestOptionsJSON` for the browser.
 */
export function authenticationOptions(rp, passkey) {
  return generateAuthenticationOptions({
    rpID: rp.rpID,
    userVerification: 'required',
    ...(passkey ? { allowCredentials: [{ id: passkey.credentialId, transports: passkey.transports }] } : {}),
  });
}

/**
 * Check the browser's answer to {@link authenticationOptions} against a stored passkey.
 *
 * A passkey created on another host is refused before any cryptography: the browser would not
 * have produced a valid answer for this host with it anyway.
 *
 * @param {RelyingParty} rp
 * @param {Object} response - `AuthenticationResponseJSON` from the browser.
 * @param {string} challenge
 * @param {import('../storage/passkeyStorage.js').Passkey} passkey
 * @returns {Promise<number|null>} The authenticator's new signature counter, or null when refused.
 */
export async function verifyAssertion(rp, response, challenge, passkey) {
  if (passkey.rpId !== rp.rpID || response?.id !== passkey.credentialId) return null;
  try {
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      requireUserVerification: true,
      credential: {
        id: passkey.credentialId,
        publicKey: passkey.publicKey,
        counter: passkey.counter,
        transports: passkey.transports,
      },
    });
    return result.verified ? result.authenticationInfo.newCounter : null;
  } catch {
    return null;
  }
}
