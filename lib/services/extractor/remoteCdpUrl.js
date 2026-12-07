/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/** Schemes Puppeteer accepts for a remote CDP endpoint (`browserURL` or `browserWSEndpoint`). */
const REMOTE_CDP_SCHEMES = new Set(['http:', 'https:', 'ws:', 'wss:']);

/**
 * Validate the optional remote CDP browser endpoint (`browserCdpUrl`).
 *
 * `http(s)://` URLs with embedded credentials are rejected upfront because Puppeteer resolves them
 * via `fetch()`, which refuses URLs containing userinfo. An empty value disables the remote browser
 * and falls back to local Clearcote.
 *
 * @param {any} value The raw setting or option value.
 * @returns {string | null} An error message, or null when valid or empty.
 */
export function validateRemoteCdpUrl(value) {
  const raw = String(value ?? '').trim();
  if (raw.length === 0) {
    return null;
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    parsed = null;
  }
  if (!parsed || !REMOTE_CDP_SCHEMES.has(parsed.protocol) || parsed.hostname.length === 0) {
    return 'browserCdpUrl must look like http://host:9222 or ws://host:9222/devtools/browser/..., or be empty.';
  }
  if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && (parsed.username || parsed.password)) {
    return 'browserCdpUrl cannot include username or password in http(s):// URLs because fetch() rejects URLs with credentials. Pass a token as a query parameter or use ws(s)://.';
  }
  return null;
}
