/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import * as passkeyStorage from '../storage/passkeyStorage.js';
import * as userStorage from '../storage/userStorage.js';
import * as hasher from './hash.js';
import { relyingPartyOf, takeChallenge, verifyAssertion } from './passkeys.js';
import { createWindowLimiter } from '../../api/rateLimiter.js';

/**
 * Proof that the person at a signed-in session is the account's owner, asked before a change a
 * stolen session must not be able to make. Each check sends its refusal itself, as 403 (or 429):
 * the app reads any 401 as an expired session and signs the user out.
 */

/** Wrong current passwords a user may type per window, across everything that asks for it. */
const MAX_PASSWORD_CHECKS = 5;
const passwordChecks = createWindowLimiter(15 * 60 * 1000);

/**
 * The current password, from `password` in the body unless given.
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} reply
 * @param {unknown} [password]
 * @returns {Promise<boolean>}
 */
export async function confirmPassword(request, reply, password = request.body?.password) {
  const userId = request.session.currentUser;
  if (passwordChecks.hit(userId, MAX_PASSWORD_CHECKS)) {
    reply.code(429).send();
    return false;
  }
  const user = await userStorage.getUser(userId);
  const secrets = user && (await userStorage.getUserWithSecretsByUsername(user.username));
  if (secrets == null || typeof password !== 'string' || !(await hasher.verify(password, secrets.password))) {
    reply.code(403).send({ code: 'wrong-password' });
    return false;
  }
  passwordChecks.clear(userId);
  return true;
}

/**
 * The browser's answer to `POST /api/user/passkey/confirmation/options`, checked against the user's
 * passkey.
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} reply
 * @param {unknown} [response] - The browser's answer, `response` in the body unless given.
 * @returns {Promise<boolean>}
 */
export async function confirmWithPasskey(request, reply, response = request.body?.response) {
  const userId = request.session.currentUser;
  const rp = relyingPartyOf(request);
  if (rp == null) {
    reply.code(400).send({ code: 'insecure-origin' });
    return false;
  }
  const passkey = await passkeyStorage.getPasskeyOfUser(userId);
  if (passkey == null) {
    reply.code(404).send({ code: 'no-passkey' });
    return false;
  }
  if (passkey.rpId !== rp.rpID) {
    reply.code(403).send({ code: 'passkey-wrong-host', host: passkey.rpId });
    return false;
  }
  const challenge = takeChallenge(request.session, 'confirm');
  const counter = challenge == null ? null : await verifyAssertion(rp, response, challenge, passkey);
  if (counter == null) {
    reply.code(403).send({ code: 'passkey-failed' });
    return false;
  }
  await passkeyStorage.markPasskeyUsed(passkey.credentialId, counter);
  return true;
}

/**
 * The current password (`{ password }`), or the passkey (`{ passkeyResponse }`), which is the only
 * way once the user turned password sign-in off.
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} reply
 * @returns {Promise<boolean>}
 */
export async function confirmIdentity(request, reply) {
  const passkeyResponse = request.body?.passkeyResponse;
  if (passkeyResponse != null) {
    return confirmWithPasskey(request, reply, passkeyResponse);
  }
  if (await passkeyStorage.isPasswordLocked(request.session.currentUser)) {
    reply.code(403).send({ code: 'passkey-required' });
    return false;
  }
  return confirmPassword(request, reply);
}
