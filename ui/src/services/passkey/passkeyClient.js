/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { sendSignal, startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { xhrDelete, xhrGet, xhrPost } from '../xhr';

/**
 * The browser side of passkey sign-in: whether this page can use passkeys, and each ceremony as
 * one call that talks to the server, asks the browser and hands the answer back.
 *
 * Every call rejects with the xhr shape `{ status, json }` for a refusal by the server, or with
 * `{ cancelled: true }` when the person closed the browser's prompt. {@link passkeyProblem} turns
 * either into one code for the page to word.
 *
 * @typedef {'supported'|'insecure'|'unsupported'} PasskeySupport
 * @typedef {{passkey: {rpId: string, credentialId: string, createdAt: number, lastUsedAt: number|null}|null,
 *   passwordLocked: boolean, userHandle: string}} PasskeyStatus
 */

const BASE = '/api/user/passkey';

/**
 * Whether this page can use passkeys. Browsers offer them only in a secure context (https, or
 * localhost) and only on a host name, never on an IP address. Pure, so it can be tested with a
 * fake window.
 *
 * @param {Window} [win]
 * @returns {PasskeySupport}
 */
export function passkeySupport(win = typeof window === 'undefined' ? undefined : window) {
  if (!win || win.isSecureContext === false) return 'insecure';
  const host = win.location?.hostname ?? '';
  if (host.startsWith('[') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return 'insecure';
  if (typeof win.PublicKeyCredential === 'undefined') return 'unsupported';
  return 'supported';
}

/**
 * Whether a passkey made on `host` can sign in on this page. A browser offers a passkey only on
 * the host it was made on, so anywhere else the login page has to send its owner there.
 *
 * @param {string|undefined} host - The passkey's host, as the server names it.
 * @param {Window} [win]
 * @returns {boolean}
 */
export function passkeyWorksHere(host, win = typeof window === 'undefined' ? undefined : window) {
  return typeof host === 'string' && passkeySupport(win) === 'supported' && win.location.hostname === host;
}

/**
 * Tell the password manager which passkeys of this account still count on this host, so it hides or
 * deletes the rest. Removing a passkey in Fredy leaves it on the device, and the browser keeps
 * offering it.
 *
 * Only the status the server just answered with is passed on, and only by the account's user
 * handle, so passkeys of other apps on the same host name (localhost) are never touched. A passkey
 * Fredy accepts here but whose id is unknown says nothing at all: leaving it out of the list could
 * delete the only way into an account without password sign-in. Browsers without the signal API
 * (Firefox, older ones) do nothing; the signal is a request, and the manager decides.
 *
 * @param {PasskeyStatus|undefined} status
 * @param {Window} [win]
 * @returns {Promise<void>}
 */
export async function tellPasswordManager(status, win = typeof window === 'undefined' ? undefined : window) {
  if (typeof status?.userHandle !== 'string' || passkeySupport(win) !== 'supported') return;
  const rpID = win.location.hostname;
  const passkey = status.passkey;
  const acceptedHere = passkey != null && passkey.rpId === rpID;
  if (acceptedHere && typeof passkey.credentialId !== 'string') return;
  try {
    await sendSignal({
      signalName: 'allAcceptedCredentials',
      rpID,
      userID: status.userHandle,
      allAcceptedCredentialIDs: acceptedHere ? [passkey.credentialId] : [],
    });
  } catch {
    // Not supported, or refused: the passkey stays offered, which is how it was before.
  }
}

/**
 * One code for whatever went wrong: `cancelled` for a closed browser prompt, the server's `code`
 * (`wrong-password`, `passkey-wrong-host`, `passkey-only`, ...), `rate-limited`, or `failed`.
 *
 * @param {unknown} rejection
 * @returns {string}
 */
export function passkeyProblem(rejection) {
  if (rejection?.cancelled === true) return 'cancelled';
  const code = rejection?.json?.code;
  if (typeof code === 'string' && code !== '') return code;
  if (rejection?.status === 429) return 'rate-limited';
  return 'failed';
}

/**
 * Run a browser prompt. Closing it (or a timeout) becomes `{ cancelled: true }`; anything else the
 * browser refuses becomes a plain failure.
 *
 * @template T
 * @param {() => Promise<T>} prompt
 * @returns {Promise<T>}
 */
async function askBrowser(prompt) {
  try {
    return await prompt();
  } catch (error) {
    if (error?.name === 'NotAllowedError' || error?.name === 'AbortError') throw { cancelled: true };
    throw { status: 0, json: {}, browserError: error?.name };
  }
}

/**
 * Ask the browser to confirm with the stored passkey and return its answer, for a request that
 * wants the identity confirmed (a database migration sends it as `passkeyResponse`).
 *
 * @returns {Promise<Object>} `AuthenticationResponseJSON`.
 */
export async function confirmWithPasskey() {
  const { json: optionsJSON } = await xhrPost(`${BASE}/confirmation/options`);
  return askBrowser(() => startAuthentication({ optionsJSON }));
}

/**
 * @returns {Promise<PasskeyStatus>}
 */
export async function getPasskeyStatus() {
  return (await xhrGet(BASE)).json;
}

/**
 * Create the user's passkey: the current password first, then the browser's prompt.
 *
 * @param {string} password - The current password.
 * @returns {Promise<PasskeyStatus>}
 */
export async function createPasskey(password) {
  const { json: optionsJSON } = await xhrPost(`${BASE}/registration/options`, { password });
  const response = await askBrowser(() => startRegistration({ optionsJSON }));
  return (await xhrPost(`${BASE}/registration`, { response })).json;
}

/**
 * Lock or unlock password sign-in, confirmed with the passkey.
 *
 * @param {boolean} locked
 * @returns {Promise<PasskeyStatus>}
 */
export async function setPasswordLock(locked) {
  const response = await confirmWithPasskey();
  return (await xhrPost(`${BASE}/lock`, { locked, response })).json;
}

/**
 * Remove the passkey, confirmed with it. While password sign-in is locked the server wants a new
 * password along.
 *
 * @param {{password?: string, password2?: string}} [newPassword]
 * @returns {Promise<PasskeyStatus>}
 */
export async function removePasskey({ password, password2 } = {}) {
  const response = await confirmWithPasskey();
  return (await xhrDelete(BASE, { response, password, password2 })).json;
}

/**
 * Sign in with a passkey. The browser offers every passkey it holds for this host.
 *
 * @returns {Promise<void>}
 */
export async function signInWithPasskey() {
  const { json: optionsJSON } = await xhrPost('/api/login/passkey/options');
  const response = await askBrowser(() => startAuthentication({ optionsJSON }));
  await xhrPost('/api/login/passkey', { response });
}
