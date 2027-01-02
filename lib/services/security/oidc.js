/*
 * Copyright (c) 2027 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import crypto from 'node:crypto';
import { nanoid } from 'nanoid';
import db from '../storage/db.js';
import * as oidcIdentityStorage from '../storage/oidcIdentityStorage.js';
import * as userStorage from '../storage/userStorage.js';
import { readConfigFromStorage } from '../../utils.js';

/** The global settings owned by OIDC sign-in. */
export const OIDC_SETTINGS = [
  'oidcEnabled',
  'oidcIssuerUrl',
  'oidcClientId',
  'oidcClientSecret',
  'oidcScopes',
  'oidcUsernameClaim',
  'oidcRolesClaim',
  'oidcAdminValues',
  'oidcUserValues',
  'oidcButtonLabel',
  'oidcLinkByUsername',
  'oidcDisableLocalLogin',
];

const DEFAULT_SCOPES = 'openid profile email';
const DEFAULT_BUTTON_LABEL = 'Sign in with SSO';
const CLAIM_PATH = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/;

/**
 * Prepare OIDC values from an admin form submission. An empty client secret means "keep the current
 * one"; the secret is not returned by the public settings endpoint and therefore cannot be echoed
 * back by the form.
 *
 * @param {Record<string, any>} input
 * @param {Record<string, any>} [stored]
 * @returns {Record<string, any>}
 */
export function prepareOidcSettings(input, stored = {}) {
  const prepared = { ...input };
  for (const name of [
    'oidcIssuerUrl',
    'oidcClientId',
    'oidcScopes',
    'oidcUsernameClaim',
    'oidcRolesClaim',
    'oidcButtonLabel',
  ]) {
    if (typeof prepared[name] === 'string') prepared[name] = prepared[name].trim();
  }
  for (const name of ['oidcAdminValues', 'oidcUserValues']) {
    if (Array.isArray(prepared[name]))
      prepared[name] = prepared[name].filter((value) => typeof value === 'string').join(', ');
    if (typeof prepared[name] === 'string') prepared[name] = prepared[name].trim();
  }
  for (const name of ['oidcEnabled', 'oidcLinkByUsername', 'oidcDisableLocalLogin']) {
    if (Object.hasOwn(prepared, name)) prepared[name] = prepared[name] === true;
  }
  if (Object.hasOwn(prepared, 'oidcScopes') && prepared.oidcScopes === '') prepared.oidcScopes = DEFAULT_SCOPES;
  if (Object.hasOwn(prepared, 'oidcButtonLabel') && prepared.oidcButtonLabel === '') {
    prepared.oidcButtonLabel = DEFAULT_BUTTON_LABEL;
  }
  if (Object.hasOwn(prepared, 'oidcClientSecret')) {
    if (typeof prepared.oidcClientSecret !== 'string' || prepared.oidcClientSecret === '') {
      if (typeof stored.oidcClientSecret === 'string' && stored.oidcClientSecret !== '') {
        prepared.oidcClientSecret = stored.oidcClientSecret;
      } else {
        delete prepared.oidcClientSecret;
      }
    }
  }
  return prepared;
}

/**
 * Validate the final OIDC settings that would be stored.
 *
 * @param {Record<string, any>} settings
 * @returns {string|null}
 */
export function validateOidcSettings(settings) {
  if (settings.oidcDisableLocalLogin === true && settings.oidcEnabled !== true) {
    return 'OIDC must be enabled before local login can be disabled.';
  }
  if (settings.oidcEnabled !== true) return null;
  if (typeof settings.oidcIssuerUrl !== 'string' || settings.oidcIssuerUrl === '') {
    return 'oidcIssuerUrl must be an HTTPS URL (HTTP is allowed for localhost).';
  }
  let issuer;
  try {
    issuer = new URL(settings.oidcIssuerUrl);
  } catch {
    return 'oidcIssuerUrl must be an HTTPS URL (HTTP is allowed for localhost).';
  }
  const localHttp = issuer.protocol === 'http:' && issuer.hostname === 'localhost';
  if (
    (issuer.protocol !== 'https:' && !localHttp) ||
    issuer.username !== '' ||
    issuer.password !== '' ||
    issuer.search !== '' ||
    issuer.hash !== ''
  ) {
    return 'oidcIssuerUrl must be an HTTPS URL (HTTP is allowed for localhost).';
  }
  if (typeof settings.oidcClientId !== 'string' || settings.oidcClientId.trim() === '') {
    return 'oidcClientId is required when OIDC is enabled.';
  }
  if (typeof settings.oidcScopes !== 'string' || !settings.oidcScopes.split(/\s+/).includes('openid')) {
    return 'oidcScopes must include openid.';
  }
  for (const name of ['oidcUsernameClaim', 'oidcRolesClaim']) {
    if (typeof settings[name] !== 'string' || !CLAIM_PATH.test(settings[name])) {
      return `${name} must be a dot-separated claim path.`;
    }
  }
  return null;
}

/**
 * Read a dot-separated claim path without traversing inherited object properties.
 *
 * @param {Record<string, any>} claims
 * @param {string} path
 * @returns {string[]}
 */
export function claimValues(claims, path) {
  if (typeof path !== 'string' || !CLAIM_PATH.test(path)) return [];
  let value = claims;
  for (const part of path.split('.')) {
    if (value == null || typeof value !== 'object' || !Object.hasOwn(value, part)) return [];
    value = value[part];
  }
  const values = Array.isArray(value) ? value : [value];
  return values
    .filter((entry) => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

const configuredValues = (value) => {
  if (Array.isArray(value))
    return value
      .filter((entry) => typeof entry === 'string')
      .map((entry) => entry.trim())
      .filter(Boolean);
  if (typeof value !== 'string') return [];
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
};

/**
 * Map the configured role claim to Fredy's two roles. With no user values configured, any
 * authenticated OIDC user who is not an administrator is a regular user.
 *
 * @param {Record<string, any>} claims
 * @param {Record<string, any>} settings
 * @returns {'admin'|'user'|null}
 */
export function roleFromClaims(claims, settings) {
  const actual = claimValues(claims, settings.oidcRolesClaim || 'groups').map((value) => value.toLowerCase());
  const admins = configuredValues(settings.oidcAdminValues).map((value) => value.toLowerCase());
  const users = configuredValues(settings.oidcUserValues).map((value) => value.toLowerCase());
  if (admins.some((value) => actual.includes(value))) return 'admin';
  if (users.length === 0) return 'user';
  if (users.some((value) => actual.includes(value))) return 'user';
  return null;
}

/**
 * Get the configured Fredy username from validated OIDC claims.
 *
 * @param {Record<string, any>} claims
 * @param {Record<string, any>} settings
 * @returns {string|null}
 */
export function usernameFromClaims(claims, settings) {
  const [username] = claimValues(claims, settings.oidcUsernameClaim || 'preferred_username');
  return username && username.length <= 200 ? username : null;
}

/**
 * Build the callback URL Fredy registers with the identity provider.
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {Record<string, any>} settings
 * @returns {string}
 */
export function redirectUri(request, settings) {
  const base =
    typeof settings.baseUrl === 'string' && settings.baseUrl.trim() !== ''
      ? new URL(settings.baseUrl.trim())
      : new URL(`${request.protocol}://${request.headers.host}`);
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && base.hostname === 'localhost')) {
    throw new Error(
      `The OIDC callback URL must use HTTPS (HTTP is allowed for localhost), but it would be ${base.origin}. ` +
        'Set the Base URL admin setting (or "baseUrl" in conf/config.json) to the HTTPS address Fredy is reached under.',
    );
  }
  return new URL('/api/login/oidc/callback', base).toString();
}

/**
 * Whether the local password and passkey routes may authenticate. The only override is deliberately
 * kept in conf/config.json so an operator can recover if the IdP is unavailable.
 *
 * @param {Record<string, any>} settings
 * @returns {Promise<boolean>}
 */
export async function localLoginAllowed(settings) {
  if (settings.oidcDisableLocalLogin !== true) return true;
  try {
    return (await readConfigFromStorage()).allowLocalLoginOverride === true;
  } catch {
    return false;
  }
}

/**
 * Provision or update a user after OIDC has validated the issuer, subject and ID token.
 * Existing local accounts are linked by username only when the operator explicitly enables it.
 *
 * @param {Record<string, any>} claims
 * @param {string} issuer
 * @param {Record<string, any>} settings
 * @returns {Promise<{userId: string, username: string, isAdmin: boolean}>}
 */
export async function provisionOidcUser(claims, issuer, settings) {
  const subject = typeof claims.sub === 'string' ? claims.sub : '';
  if (!subject || typeof issuer !== 'string' || issuer === '') {
    throw new OidcProvisionError('account', 'The ID token has no subject ("sub") or issuer ("iss").');
  }
  const role = roleFromClaims(claims, settings);
  if (role == null) {
    const rolesClaim = settings.oidcRolesClaim || 'groups';
    throw new OidcProvisionError(
      'role',
      `Claim "${rolesClaim}" holds ${JSON.stringify(claimValues(claims, rolesClaim))}; ` +
        `admin values: ${JSON.stringify(configuredValues(settings.oidcAdminValues))}, ` +
        `user values: ${JSON.stringify(configuredValues(settings.oidcUserValues))}. ` +
        `Claims received: ${Object.keys(claims).join(', ')}.`,
    );
  }
  const username = usernameFromClaims(claims, settings);
  if (username == null) {
    throw new OidcProvisionError(
      'account',
      `The username claim "${settings.oidcUsernameClaim || 'preferred_username'}" is missing or longer than 200 ` +
        `characters. Claims received: ${Object.keys(claims).join(', ')}.`,
    );
  }

  try {
    return await db.withTransaction(async () => {
      let userId = await oidcIdentityStorage.getUserIdByIdentity(issuer, subject);
      let existingUsername = null;
      if (userId == null) {
        const matches = await userStorage.getUsersByUsernameIgnoringCase(username);
        if (matches.length > 1) {
          throw new OidcProvisionError('account', `Several local accounts match the username "${username}".`);
        }
        if (matches.length === 1) {
          if (settings.oidcLinkByUsername !== true) {
            throw new OidcProvisionError(
              'account',
              `A local account named "${matches[0].username}" already exists and is not linked to this identity. ` +
                'Rename it, or enable "Link an existing account by username" if the identity provider controls usernames.',
            );
          }
          userId = matches[0].id;
          existingUsername = matches[0].username;
        }
      } else {
        const current = await userStorage.getUser(userId);
        if (current == null) throw new OidcProvisionError('account', 'The linked Fredy user no longer exists.');
        existingUsername = current.username;
      }

      const isAdmin = role === 'admin';
      if (userId == null) {
        userId = nanoid();
        await userStorage.upsertUser({
          userId,
          username,
          password: crypto.randomBytes(48).toString('base64url'),
          isAdmin,
        });
      } else if (existingUsername !== username) {
        const collisions = await userStorage.getUsersByUsernameIgnoringCase(username);
        if (collisions.some((user) => user.id !== userId)) {
          throw new OidcProvisionError(
            'account',
            `The username changed to "${username}" in the identity provider, but another local account has that name.`,
          );
        }
        await userStorage.upsertUser({ userId, username, isAdmin });
      } else {
        await userStorage.setUserAdmin(userId, isAdmin);
      }

      const linked = await oidcIdentityStorage.linkIdentity({ userId, issuer, subject });
      if (!linked) {
        const winner = await oidcIdentityStorage.getUserIdByIdentity(issuer, subject);
        if (winner !== userId) {
          throw new OidcProvisionError('account', 'This Fredy user is already linked to another OIDC identity.');
        }
      }
      return { userId, username, isAdmin };
    });
  } catch (error) {
    if (error instanceof OidcProvisionError) throw error;
    // Two callbacks for the same identity can race the first insert. If the other transaction won,
    // rerun against its committed link; otherwise preserve the original database failure.
    const winner = await oidcIdentityStorage.getUserIdByIdentity(issuer, subject);
    if (winner != null) return provisionOidcUser(claims, issuer, settings);
    const collisions = await userStorage.getUsersByUsernameIgnoringCase(username);
    if (collisions.length > 0) {
      throw new OidcProvisionError('account', `A local account named "${username}" already exists.`);
    }
    throw error;
  }
}

/** A safe failure from OIDC user provisioning. */
export class OidcProvisionError extends Error {
  /**
   * @param {'account'|'role'} code The category the login page shows.
   * @param {string} [detail] Why, for the server log only; never sent to the browser.
   */
  constructor(code, detail) {
    super(
      code === 'role'
        ? 'The identity provider did not grant an allowed role.'
        : 'The OIDC account could not be linked.',
    );
    this.name = 'OidcProvisionError';
    this.code = code;
    this.detail = detail;
  }
}
