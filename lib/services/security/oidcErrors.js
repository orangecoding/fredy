/*
 * Copyright (c) 2027 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * Hints for the openid-client / oauth4webapi error codes an operator can act on.
 * @type {Record<string, string>}
 */
const CODE_HINTS = {
  OAUTH_HTTP_REQUEST_FORBIDDEN:
    'The issuer or one of its endpoints uses plain HTTP. Use HTTPS (HTTP is only allowed for localhost).',
  OAUTH_REQUEST_PROTOCOL_FORBIDDEN:
    'The issuer or one of its endpoints uses plain HTTP. Use HTTPS (HTTP is only allowed for localhost).',
  OAUTH_JSON_ATTRIBUTE_COMPARISON_FAILED:
    'The "issuer" in the discovery document differs from the configured issuer URL. Copy it exactly from /.well-known/openid-configuration (watch for a trailing slash, the realm or tenant path).',
  OAUTH_RESPONSE_IS_NOT_CONFORM:
    'The identity provider answered with an unexpected HTTP status. Check that <issuer URL>/.well-known/openid-configuration opens in a browser.',
  OAUTH_RESPONSE_IS_NOT_JSON:
    'The identity provider did not answer with JSON. The issuer URL probably points at a login page or a proxy, not at the issuer.',
  OAUTH_INVALID_SERVER_METADATA: 'The discovery document of the identity provider is incomplete or invalid.',
  OAUTH_MISSING_SERVER_METADATA: 'The discovery document lacks an endpoint Fredy needs.',
  OAUTH_RESPONSE_BODY_ERROR:
    'The token endpoint refused the request. Common causes: wrong client secret, a public/confidential client mismatch, or a redirect URL that is not registered exactly.',
  OAUTH_JWT_CLAIM_COMPARISON_FAILED:
    'A claim of the ID token (issuer, audience or nonce) did not match. Check the issuer URL and the client ID.',
  OAUTH_JWT_TIMESTAMP_CHECK_FAILED:
    'The ID token is not yet valid or expired. Check the clocks of Fredy and the identity provider.',
  OAUTH_AUTHORIZATION_RESPONSE_ERROR: 'The identity provider returned an error instead of an authorization code.',
  OAUTH_TIMEOUT: 'The identity provider did not answer in time.',
};

/**
 * Hints for network and TLS failures found in an error's cause chain.
 * @type {Record<string, string>}
 */
const NETWORK_HINTS = {
  ENOTFOUND: 'The issuer host name cannot be resolved from where Fredy runs (DNS, or a Docker network).',
  EAI_AGAIN: 'The issuer host name cannot be resolved right now (DNS).',
  ECONNREFUSED:
    'Nothing accepts connections at the issuer address. Inside Docker, "localhost" is the container itself, not the host.',
  ECONNRESET: 'The connection to the identity provider was reset.',
  ETIMEDOUT: 'The connection to the identity provider timed out.',
  UND_ERR_CONNECT_TIMEOUT: 'The connection to the identity provider timed out.',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE:
    "Fredy does not trust the identity provider's TLS certificate. Point NODE_EXTRA_CA_CERTS at your CA certificate.",
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY:
    "Fredy does not trust the identity provider's TLS certificate. Point NODE_EXTRA_CA_CERTS at your CA certificate.",
  SELF_SIGNED_CERT_IN_CHAIN:
    "The identity provider's TLS certificate is self-signed. Point NODE_EXTRA_CA_CERTS at your CA certificate.",
  DEPTH_ZERO_SELF_SIGNED_CERT:
    "The identity provider's TLS certificate is self-signed. Point NODE_EXTRA_CA_CERTS at your CA certificate.",
  CERT_HAS_EXPIRED: "The identity provider's TLS certificate has expired.",
  ERR_TLS_CERT_ALTNAME_INVALID: "The identity provider's TLS certificate does not cover the issuer host name.",
};

/**
 * Describe one error of the chain: name, message, code and the OAuth fields openid-client attaches.
 *
 * @param {any} error
 * @returns {string}
 */
function describeOne(error) {
  if (error == null || typeof error !== 'object') return String(error);
  const parts = [`${error.name || 'Error'}: ${error.message || '(no message)'}`];
  const details = [];
  if (typeof error.code === 'string' || typeof error.code === 'number') details.push(`code=${error.code}`);
  if (typeof error.status === 'number') details.push(`status=${error.status}`);
  if (typeof error.error === 'string') details.push(`error=${error.error}`);
  if (typeof error.error_description === 'string') details.push(`error_description=${error.error_description}`);
  if (details.length > 0) parts.push(`[${details.join(', ')}]`);
  return parts.join(' ');
}

/**
 * Turn an error from OIDC discovery, the code grant or userinfo into one log line: the whole cause
 * chain (fetch failures keep the real reason, e.g. ENOTFOUND, in `cause`) plus a hint where the
 * code says what to fix. openid-client messages carry no secrets; tokens and the client secret are
 * never part of them.
 *
 * @param {unknown} error
 * @returns {string}
 */
export function describeOidcError(error) {
  const chain = [];
  const seen = new Set();
  let current = error;
  while (current != null && !seen.has(current) && chain.length < 5) {
    seen.add(current);
    chain.push(current);
    current = typeof current === 'object' ? current.cause : null;
  }
  const description = chain.map(describeOne).join(' <- caused by: ');
  const hints = [];
  for (const entry of chain) {
    const code = entry && typeof entry === 'object' ? entry.code : null;
    const hint = (typeof code === 'string' && (CODE_HINTS[code] || NETWORK_HINTS[code])) || null;
    if (hint && !hints.includes(hint)) hints.push(hint);
  }
  return hints.length > 0 ? `${description}. Hint: ${hints.join(' ')}` : description;
}
