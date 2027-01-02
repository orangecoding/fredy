/*
 * Copyright (c) 2027 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import * as oidc from 'openid-client';
import { getSettings } from '../../services/storage/settingsStorage.js';
import { OidcProvisionError, provisionOidcUser, redirectUri } from '../../services/security/oidc.js';
import { setLastLoginToNow } from '../../services/storage/userStorage.js';
import logger from '../../services/logger.js';
import { describeOidcError } from '../../services/security/oidcErrors.js';
import { startSession } from '../security.js';

const OIDC_SESSION_KEY = 'oidcPending';
const OIDC_STATE_TTL = 10 * 60 * 1000;
const MAX_PENDING_LOGINS = 5;
const discoveryCache = new Map();

/**
 * Resolve and cache provider discovery by issuer and client credentials.
 *
 * @param {Record<string, any>} settings
 * @returns {Promise<import('openid-client').Configuration>}
 */
function clientConfiguration(settings) {
  const key = `${settings.oidcIssuerUrl}\n${settings.oidcClientId}\n${settings.oidcClientSecret ?? ''}`;
  if (!discoveryCache.has(key)) {
    const authentication = settings.oidcClientSecret ? oidc.ClientSecretBasic(settings.oidcClientSecret) : oidc.None();
    const issuer = new URL(settings.oidcIssuerUrl);
    // The settings accept plain HTTP for localhost only; openid-client refuses it unless told.
    const options = issuer.protocol === 'http:' ? { execute: [oidc.allowInsecureRequests] } : undefined;
    const pending = oidc.discovery(issuer, settings.oidcClientId, undefined, authentication, options);
    discoveryCache.set(key, pending);
    pending.catch(() => discoveryCache.delete(key));
    if (discoveryCache.size > 10) discoveryCache.delete(discoveryCache.keys().next().value);
  }
  return discoveryCache.get(key);
}

/**
 * Encode only the IdP error category in a local SPA redirect.
 *
 * @param {import('fastify').FastifyReply} reply
 * @param {string} code
 * @returns {void}
 */
function redirectError(reply, code) {
  reply.redirect(`/#/login?sso=${encodeURIComponent(code)}`);
}

/**
 * Log an OIDC failure with the step it happened in and the non-secret settings that decide it.
 *
 * @param {string} message What failed, e.g. "OIDC sign-in could not start".
 * @param {string} step The step that threw (discovery, callback URL, token exchange, ...).
 * @param {Record<string, any>} settings
 * @param {unknown} error
 * @param {string} [callback] The redirect URL in use, when known.
 * @returns {void}
 */
function logOidcFailure(message, step, settings, error, callback) {
  const context = [
    `issuer=${settings?.oidcIssuerUrl || '(not set)'}`,
    `clientId=${settings?.oidcClientId || '(not set)'}`,
    `clientSecret=${settings?.oidcClientSecret ? 'set' : 'not set'}`,
  ];
  if (callback) context.push(`redirectUri=${callback}`);
  logger.error(`${message} during ${step} (${context.join(', ')}): ${describeOidcError(error)}`);
}

/**
 * Accept a same-origin path for the post-login hand-off, never an absolute or protocol-relative URL.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
function safeReturnTo(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\'))
    return null;
  try {
    const parsed = new URL(value, 'https://fredy.invalid');
    return parsed.origin === 'https://fredy.invalid' ? `${parsed.pathname}${parsed.search}${parsed.hash}` : null;
  } catch {
    return null;
  }
}

/**
 * @param {import('fastify').FastifyInstance} fastify
 */
export default async function oidcPlugin(fastify) {
  fastify.get('/start', async (request, reply) => {
    const settings = await getSettings();
    if (settings.oidcEnabled !== true) {
      logger.error('OIDC sign-in was requested, but OIDC is not enabled (oidcEnabled is not true).');
      return redirectError(reply, 'unavailable');
    }

    let step = 'callback URL resolution';
    let callback;
    try {
      callback = redirectUri(request, settings);
      step = 'discovery (<issuer>/.well-known/openid-configuration)';
      const config = await clientConfiguration(settings);
      step = 'authorization request';
      const verifier = oidc.randomPKCECodeVerifier();
      const challenge = await oidc.calculatePKCECodeChallenge(verifier);
      const state = oidc.randomState();
      const nonce = oidc.randomNonce();
      const pending = request.session[OIDC_SESSION_KEY] ?? {};
      for (const [key, value] of Object.entries(pending)) {
        if (!value || Date.now() - value.createdAt > OIDC_STATE_TTL) delete pending[key];
      }
      while (Object.keys(pending).length >= MAX_PENDING_LOGINS) delete pending[Object.keys(pending)[0]];
      pending[state] = {
        state,
        nonce,
        verifier,
        callback,
        createdAt: Date.now(),
        returnTo: safeReturnTo(request.query?.returnTo),
      };
      request.session[OIDC_SESSION_KEY] = pending;
      const authorizationUrl = oidc.buildAuthorizationUrl(config, {
        redirect_uri: callback,
        scope: settings.oidcScopes || 'openid profile email',
        state,
        nonce,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      });
      return reply.redirect(authorizationUrl.href);
    } catch (error) {
      logOidcFailure('OIDC sign-in could not start', step, settings, error, callback);
      return redirectError(reply, 'unavailable');
    }
  });

  fastify.get('/callback', async (request, reply) => {
    const state = typeof request.query?.state === 'string' ? request.query.state : '';
    const pending = request.session?.[OIDC_SESSION_KEY] ?? {};
    const attempt = state ? pending[state] : null;
    if (!attempt || Date.now() - attempt.createdAt > OIDC_STATE_TTL) {
      logger.error(
        `OIDC callback rejected: ${
          !state ? 'no state parameter' : !attempt ? 'unknown state' : 'state expired (older than 10 minutes)'
        }. The session cookie probably did not survive the round trip to the identity provider: open Fredy ` +
          'under the same address as its Base URL, and make sure a reverse proxy passes cookies through.',
      );
      return redirectError(reply, 'state');
    }
    delete pending[state];
    request.session[OIDC_SESSION_KEY] = pending;
    if (request.query?.error) {
      const description =
        typeof request.query.error_description === 'string' ? ` (${request.query.error_description})` : '';
      logger.error(`OIDC sign-in was refused by the identity provider: ${request.query.error}${description}.`);
      return redirectError(reply, 'denied');
    }

    let settings;
    let step = 'discovery (<issuer>/.well-known/openid-configuration)';
    try {
      settings = await getSettings();
      if (settings.oidcEnabled !== true) {
        logger.error('OIDC callback received, but OIDC is not enabled (oidcEnabled is not true).');
        return redirectError(reply, 'unavailable');
      }
      const config = await clientConfiguration(settings);
      step = 'token exchange (authorization code grant)';
      const responseUrl = new URL(attempt.callback);
      responseUrl.search = new URL(request.url, 'https://fredy.invalid').search;
      const tokens = await oidc.authorizationCodeGrant(config, responseUrl, {
        expectedState: attempt.state,
        expectedNonce: attempt.nonce,
        pkceCodeVerifier: attempt.verifier,
      });
      const idClaims = tokens.claims();
      if (!idClaims || typeof idClaims.sub !== 'string' || typeof idClaims.iss !== 'string') {
        logger.error('OIDC sign-in failed: the token response carried no ID token with "sub" and "iss".');
        return redirectError(reply, 'account');
      }

      let claims = idClaims;
      const needUsername = !claimAtPath(claims, settings.oidcUsernameClaim || 'preferred_username');
      const needsRoleClaim =
        (settings.oidcAdminValues || settings.oidcUserValues) &&
        !claimAtPath(claims, settings.oidcRolesClaim || 'groups');
      if ((needUsername || needsRoleClaim) && tokens.access_token) {
        step = 'userinfo request';
        const userInfo = await oidc.fetchUserInfo(config, tokens.access_token, idClaims.sub);
        claims = mergeMissingClaims(userInfo, idClaims);
      }
      step = 'account provisioning';
      const user = await provisionOidcUser(claims, idClaims.iss, settings);
      await startSession(request, user.userId);
      await setLastLoginToNow({ userId: user.userId });
      return reply.redirect(attempt.returnTo || '/');
    } catch (error) {
      if (error instanceof OidcProvisionError) {
        logger.error(`OIDC sign-in refused: ${error.message}${error.detail ? ` ${error.detail}` : ''}`);
      } else {
        logOidcFailure('OIDC sign-in failed', step, settings, error, attempt.callback);
      }
      return redirectError(reply, error instanceof OidcProvisionError ? error.code : 'failed');
    }
  });
}

/**
 * Whether a mapped claim exists and has a value, used to decide whether userinfo enrichment is needed.
 *
 * @param {Record<string, any>} claims
 * @param {string} path
 * @returns {boolean}
 */
function claimAtPath(claims, path) {
  let value = claims;
  for (const part of path.split('.')) {
    if (value == null || typeof value !== 'object' || !Object.hasOwn(value, part)) return false;
    value = value[part];
  }
  return typeof value === 'string' || (Array.isArray(value) && value.length > 0);
}

/**
 * Userinfo fills claims absent from the ID token and never overrides values already signed into it.
 *
 * @param {Record<string, any>} userInfo
 * @param {Record<string, any>} idClaims
 * @returns {Record<string, any>}
 */
function mergeMissingClaims(userInfo, idClaims) {
  const merged = { ...userInfo };
  for (const [key, value] of Object.entries(idClaims)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && merged[key] && typeof merged[key] === 'object') {
      merged[key] = mergeMissingClaims(merged[key], value);
    } else {
      merged[key] = value;
    }
  }
  return merged;
}
