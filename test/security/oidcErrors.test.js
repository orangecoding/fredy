/*
 * Copyright (c) 2027 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, expect, it } from 'vitest';
import { describeOidcError } from '../../lib/services/security/oidcErrors.js';

describe('describeOidcError', () => {
  it('keeps the network cause a failed fetch hides and hints at it', () => {
    const cause = Object.assign(new Error('getaddrinfo ENOTFOUND sso.example'), { code: 'ENOTFOUND' });
    const error = new TypeError('fetch failed', { cause });

    const text = describeOidcError(error);

    expect(text).toContain('TypeError: fetch failed');
    expect(text).toContain('caused by: Error: getaddrinfo ENOTFOUND sso.example [code=ENOTFOUND]');
    expect(text).toContain('Hint: The issuer host name cannot be resolved');
  });

  it('reports the openid-client code, status and OAuth error fields', () => {
    const error = Object.assign(new Error('server responded with an error in the response body'), {
      name: 'ResponseBodyError',
      code: 'OAUTH_RESPONSE_BODY_ERROR',
      status: 401,
      error: 'invalid_client',
      error_description: 'Invalid client credentials',
    });

    const text = describeOidcError(error);

    expect(text).toContain(
      'ResponseBodyError: server responded with an error in the response body [code=OAUTH_RESPONSE_BODY_ERROR, status=401, error=invalid_client, error_description=Invalid client credentials]',
    );
    expect(text).toContain('wrong client secret');
  });

  it('hints at an issuer mismatch and at untrusted certificates', () => {
    expect(
      describeOidcError(
        Object.assign(new Error('unexpected "issuer"'), { code: 'OAUTH_JSON_ATTRIBUTE_COMPARISON_FAILED' }),
      ),
    ).toContain('differs from the configured issuer URL');
    const tls = new TypeError('fetch failed', {
      cause: Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }),
    });
    expect(describeOidcError(tls)).toContain('NODE_EXTRA_CA_CERTS');
  });

  it('copes with non-errors and cyclic causes', () => {
    expect(describeOidcError('boom')).toBe('boom');
    const error = new Error('loop');
    error.cause = error;
    expect(describeOidcError(error)).toBe('Error: loop');
  });
});
