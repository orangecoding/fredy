/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import * as passkeyStorage from '../../services/storage/passkeyStorage.js';
import * as userStorage from '../../services/storage/userStorage.js';
import * as hasher from '../../services/security/hash.js';
import {
  authenticationOptions,
  issueChallenge,
  registrationOptions,
  relyingPartyOf,
  takeChallenge,
  userHandleOf,
  verifyAssertion,
  verifyRegistration,
} from '../../services/security/passkeys.js';
import { getSettings } from '../../services/storage/settingsStorage.js';
import { isAdmin } from '../security.js';
import { createWindowLimiter } from '../rateLimiter.js';
import logger from '../../services/logger.js';
import { trackPoi } from '../../services/tracking/Tracker.js';
import { TRACKING_POIS } from '../../TRACKING_POIS.js';

/** Wrong current passwords a user may type per window before creating a passkey is refused. */
const MAX_PASSWORD_CHECKS = 5;
const passwordChecks = createWindowLimiter(15 * 60 * 1000);

/**
 * What User Settings > Sign-in shows: the passkey without its key, and whether password sign-in is
 * locked. With the passkey's id and the account's user handle, so the page can tell the password
 * manager which passkey of this account still counts (a removed one stays on the device otherwise).
 *
 * @param {string} userId
 * @returns {{passkey: {rpId: string, credentialId: string, createdAt: number, lastUsedAt: number|null}|null,
 *   passwordLocked: boolean, userHandle: string}}
 */
function statusOf(userId) {
  const passkey = passkeyStorage.getPasskeyOfUser(userId);
  return {
    passkey: passkey && {
      rpId: passkey.rpId,
      credentialId: passkey.credentialId,
      createdAt: passkey.createdAt,
      lastUsedAt: passkey.lastUsedAt,
    },
    passwordLocked: passkey?.locksPassword === true,
    userHandle: userHandleOf(userId),
  };
}

/**
 * Check the browser's answer to `POST /confirmation/options` against the user's passkey. Sends the
 * refusal itself, as 403: the app reads any 401 as an expired session and signs the user out.
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} reply
 * @returns {Promise<boolean>} Whether the user confirmed with their passkey.
 */
async function confirmWithPasskey(request, reply) {
  const userId = request.session.currentUser;
  const rp = relyingPartyOf(request);
  if (rp == null) {
    reply.code(400).send({ code: 'insecure-origin' });
    return false;
  }
  const passkey = passkeyStorage.getPasskeyOfUser(userId);
  if (passkey == null) {
    reply.code(404).send({ code: 'no-passkey' });
    return false;
  }
  if (passkey.rpId !== rp.rpID) {
    reply.code(403).send({ code: 'passkey-wrong-host', host: passkey.rpId });
    return false;
  }
  const challenge = takeChallenge(request.session, 'confirm');
  const counter = challenge == null ? null : await verifyAssertion(rp, request.body?.response, challenge, passkey);
  if (counter == null) {
    reply.code(403).send({ code: 'passkey-failed' });
    return false;
  }
  passkeyStorage.markPasskeyUsed(passkey.credentialId, counter);
  return true;
}

/**
 * The signed-in user's own passkey, under `/api/user/passkey`.
 *
 * Every change that weakens or replaces how the account signs in asks for proof first, so a stolen
 * session cannot turn itself into a permanent account: creating the passkey needs the current
 * password, locking or unlocking password sign-in and removing the passkey need the passkey.
 * Removing it while password sign-in is locked also sets a new password, so the account is never
 * left without a way in.
 *
 * Refusals carry a `code` the settings page turns into words. Not available to the shared demo
 * account.
 *
 * @param {import('fastify').FastifyInstance} fastify
 */
export default async function passkeyPlugin(fastify) {
  fastify.addHook('preHandler', async (request, reply) => {
    const settings = await getSettings();
    if (settings.demoMode && !isAdmin(request)) {
      return reply.code(403).send({ error: 'Passkeys are not available in demo mode.' });
    }
  });

  fastify.get('/', async (request) => statusOf(request.session.currentUser));

  /** Step one of creating the passkey: the current password, then a challenge for the browser. */
  fastify.post('/registration/options', { bodyLimit: 4096 }, async (request, reply) => {
    const userId = request.session.currentUser;
    const rp = relyingPartyOf(request);
    if (rp == null) {
      return reply.code(400).send({ code: 'insecure-origin' });
    }
    if (passkeyStorage.getPasskeyOfUser(userId) != null) {
      return reply.code(409).send({ code: 'passkey-exists' });
    }
    if (passwordChecks.hit(userId, MAX_PASSWORD_CHECKS)) {
      return reply.code(429).send();
    }
    const user = userStorage.getUser(userId);
    const secrets = user && userStorage.getUserWithSecretsByUsername(user.username);
    const password = request.body?.password;
    if (secrets == null || typeof password !== 'string' || !(await hasher.verify(password, secrets.password))) {
      return reply.code(403).send({ code: 'wrong-password' });
    }
    passwordChecks.clear(userId);
    const options = await registrationOptions(rp, { userId, username: user.username });
    issueChallenge(request.session, 'register', options.challenge);
    return reply.send(options);
  });

  /**
   * Step two: the browser's new passkey. Every other session of the user ends, the way it does
   * when the password changes.
   */
  fastify.post('/registration', { bodyLimit: 65536 }, async (request, reply) => {
    const userId = request.session.currentUser;
    const rp = relyingPartyOf(request);
    if (rp == null) {
      return reply.code(400).send({ code: 'insecure-origin' });
    }
    const challenge = takeChallenge(request.session, 'register');
    const created = challenge == null ? null : await verifyRegistration(rp, request.body?.response, challenge);
    if (created == null) {
      return reply.code(400).send({ code: 'passkey-failed' });
    }
    if (!passkeyStorage.savePasskey(userId, { ...created, rpId: rp.rpID })) {
      return reply.code(409).send({ code: 'passkey-exists' });
    }
    userStorage.endSessionsOfUser({ userId, keepSessionId: request.session.sessionId });
    logger.info(`User ${userId} created a passkey for ${rp.rpID}.`);
    await trackPoi(TRACKING_POIS.PASSKEY_CREATED);
    return reply.send(statusOf(userId));
  });

  /** A challenge for confirming a change with the passkey. */
  fastify.post('/confirmation/options', { bodyLimit: 1024 }, async (request, reply) => {
    const rp = relyingPartyOf(request);
    if (rp == null) {
      return reply.code(400).send({ code: 'insecure-origin' });
    }
    const passkey = passkeyStorage.getPasskeyOfUser(request.session.currentUser);
    if (passkey == null) {
      return reply.code(404).send({ code: 'no-passkey' });
    }
    const options = await authenticationOptions(rp, passkey);
    issueChallenge(request.session, 'confirm', options.challenge);
    return reply.send(options);
  });

  /** Lock (`locked: true`) or unlock password sign-in, confirmed with the passkey. */
  fastify.post('/lock', { bodyLimit: 16384 }, async (request, reply) => {
    const userId = request.session.currentUser;
    const locked = request.body?.locked;
    if (typeof locked !== 'boolean') {
      return reply.code(400).send({ error: '"locked" must be true or false.' });
    }
    if (!(await confirmWithPasskey(request, reply))) return reply;
    const changed = passkeyStorage.isPasswordLocked(userId) !== locked;
    passkeyStorage.setPasswordLock(userId, locked);
    logger.info(`User ${userId} ${locked ? 'locked' : 'unlocked'} password sign-in.`);
    if (changed) {
      await trackPoi(locked ? TRACKING_POIS.PASSWORD_SIGN_IN_DISABLED : TRACKING_POIS.PASSWORD_SIGN_IN_ENABLED);
    }
    return reply.send(statusOf(userId));
  });

  /**
   * Remove the passkey, confirmed with it. While password sign-in is locked, `password` and
   * `password2` set a new password in the same step. The other sessions end either way: a passkey
   * goes because its device is gone, and whoever holds the device may have signed in with it.
   */
  fastify.delete('/', { bodyLimit: 16384 }, async (request, reply) => {
    const userId = request.session.currentUser;
    const locked = passkeyStorage.isPasswordLocked(userId);
    const { password, password2 } = request.body ?? {};
    if (locked) {
      if (typeof password !== 'string' || password === '') {
        return reply.code(400).send({ code: 'password-required' });
      }
      if (password !== password2) {
        return reply.code(400).send({ code: 'password-mismatch' });
      }
    }
    if (!(await confirmWithPasskey(request, reply))) return reply;
    if (locked) {
      const user = userStorage.getUser(userId);
      await userStorage.upsertUser({
        userId,
        username: user.username,
        password,
        isAdmin: user.isAdmin,
        keepSessionId: request.session.sessionId,
      });
    }
    passkeyStorage.removePasskey(userId);
    userStorage.endSessionsOfUser({ userId, keepSessionId: request.session.sessionId });
    logger.info(`User ${userId} removed their passkey.`);
    if (locked) {
      await trackPoi(TRACKING_POIS.PASSWORD_SIGN_IN_ENABLED);
    }
    return reply.send(statusOf(userId));
  });
}
