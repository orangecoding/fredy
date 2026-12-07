/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { randomUUID } from 'crypto';
import puppeteer from 'puppeteer-core';
import { serve, download as resolveClearcoteBinary, engineSupportsSwitch, toProxySpec } from 'clearcote';
import { botDetected, debug } from './utils.js';
import { getPreLaunchConfig } from './botPrevention.js';
import logger from '../logger.js';
import { trackPoi } from '../tracking/Tracker.js';
import { TRACKING_POIS } from '../../TRACKING_POIS.js';

/**
 * The Clearcote server behind each browser {@link launchBrowser} connected to, so
 * {@link closeBrowser} can stop it. Keyed by the browser, so concurrent runs never share an entry.
 *
 * @type {WeakMap<import('puppeteer-core').Browser, import('clearcote').Server>}
 */
const clearcoteServers = new WeakMap();

/**
 * Isolated incognito context opened on a remote CDP browser (`browserCdpUrl`), keyed by the
 * browser handle so {@link closeBrowser} closes the context and disconnects without stopping the
 * remote browser process.
 *
 * @type {WeakMap<import('puppeteer-core').Browser, import('puppeteer-core').BrowserContext>}
 */
const remoteContexts = new WeakMap();

/** Remote CDP browser handles, retained across repeated {@link closeBrowser} calls so a second call never falls through to `browser.close()`. */
const remoteBrowsers = new WeakSet();

/** Connect timeout for `browserCdpUrl` so an offline remote host falls back quickly. */
const REMOTE_CDP_CONNECT_TIMEOUT_MS = 3_000;

/** Schemes Puppeteer accepts for a remote CDP endpoint. */
const REMOTE_CDP_SCHEMES = new Set(['http:', 'https:', 'ws:', 'wss:']);

/**
 * Launch the stealth Chromium (Clearcote's open build) and return a Puppeteer browser for it, or
 * connect to a configured remote CDP endpoint (`options.browserCdpUrl`) with automatic fallback to
 * local Clearcote when the remote browser is unreachable.
 *
 * Local Clearcote launches generate a fresh `fingerprint: randomUUID()` and apply locale, timezone
 * and window size from {@link getPreLaunchConfig}. On the remote CDP path none of those launch
 * switches are sent because the remote browser process is already running: `createBrowserContext()`
 * isolates cookies and storage per run, but every job, the alive-checker and the price tracker share
 * the remote process's fixed fingerprint and persona. Start the remote browser with `de-DE` /
 * `Europe/Berlin` and expect one shared fingerprint across runs.
 *
 * Clearcote patches the fingerprint (canvas, WebGL, audio, WebRTC, navigator.*, automation signals)
 * in the browser's C++ source, so nothing is overridden over CDP here (setUserAgent,
 * setExtraHTTPHeaders, evaluateOnNewDocument): that would add detectable inconsistencies on top.
 *
 * @param {string} url - Initial URL (used to derive locale/timezone hints).
 * @param {object} [options]
 * @param {boolean} [options.puppeteerHeadless]
 * @param {number}  [options.puppeteerTimeout]
 * @param {string}  [options.proxyUrl]
 * @param {string}  [options.browserCdpUrl]
 * @param {string}  [options.timezone]
 * @param {string}  [options.acceptLanguage]
 * @param {object}  [options.viewport]
 * @returns {Promise<import('puppeteer-core').Browser>}
 */
export async function launchBrowser(url, options) {
  const proxyUrl = typeof options?.proxyUrl === 'string' ? options.proxyUrl.trim() : '';
  const remoteCdpUrl = typeof options?.browserCdpUrl === 'string' ? options.browserCdpUrl.trim() : '';
  if (remoteCdpUrl) {
    const browser = await tryConnectRemoteCdp(remoteCdpUrl, proxyUrl || undefined);
    if (browser) return browser;
  }

  const preCfg = getPreLaunchConfig(url, options || {});
  const headless = options?.puppeteerHeadless ?? true;

  // Docker requires --no-sandbox. --ignore-certificate-errors keeps the browser working behind
  // proxies or interceptors of the host environment whose CA it does not trust.
  const args = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    '--ignore-certificate-errors',
    // Disables the zygote process model. Required in some container environments
    // (e.g. limited kernel namespaces) where the zygote cannot acquire the
    // locks it needs and exits with "Invalid file descriptor to ICU data received".
    '--no-zygote',
  ];

  return await launchClearcote(preCfg, args, headless, proxyUrl || undefined);
}

/**
 * Validate a remote CDP endpoint URL before handing it to Puppeteer.
 *
 * `http(s)://` endpoints with embedded credentials are rejected upfront because Puppeteer resolves
 * them via `fetch()`, which refuses URLs containing a username or password.
 *
 * @param {string} raw
 * @returns {string | null} Error reason, or null when valid.
 */
function validateRemoteCdpUrl(raw) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return 'not a valid URL';
  }
  if (!REMOTE_CDP_SCHEMES.has(parsed.protocol) || parsed.hostname.length === 0) {
    return 'must use http(s):// or ws(s):// with a host';
  }
  if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && (parsed.username || parsed.password)) {
    return 'http(s):// URLs with username/password are rejected by fetch(); pass a token in the query string or use ws(s)://';
  }
  return null;
}

/**
 * Strip credentials, query tokens and fragment before logging a user-supplied URL.
 *
 * @param {string} raw
 * @returns {string}
 */
function redactUrl(raw) {
  try {
    const parsed = new URL(raw);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return '<invalid url>';
  }
}

/**
 * Redact any URLs (and credentials/query tokens) embedded inside an error message so secrets in
 * Puppeteer or WebSocket failures never reach console logs or the exported debug bundle.
 *
 * @param {unknown} error
 * @param {string} [rawUrl]
 * @returns {string}
 */
function sanitizeErrorMessage(error, rawUrl) {
  let message = String(error instanceof Error ? error.message : (error?.message ?? error ?? 'unknown error'));
  if (rawUrl) {
    message = message.replaceAll(rawUrl, redactUrl(rawUrl));
    try {
      const parsed = new URL(rawUrl);
      const secrets = [parsed.search, parsed.hash, parsed.password];
      try {
        if (parsed.password) secrets.push(decodeURIComponent(parsed.password));
      } catch {
        // ignore malformed percent-encoding
      }
      for (const secret of secrets) {
        if (secret) message = message.replaceAll(secret, '');
      }
    } catch {
      // ignore - handled by URL regex below
    }
  }
  message = message.replace(/\b(?:https?|wss?):\/\/\S+/gi, (match) => {
    const trailing = match.match(/[:,.;]+$/)?.[0] ?? '';
    const candidate = trailing ? match.slice(0, -trailing.length) : match;
    return `${redactUrl(candidate)}${trailing}`;
  });
  return message.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^/\s]*@/gi, '<redacted url>@');
}

/**
 * Connect Puppeteer to a remote CDP endpoint with a bounded timeout, disconnecting cleanly if the
 * underlying connect resolves after timing out.
 *
 * @param {import('puppeteer-core').ConnectOptions} connectOptions
 * @param {number} [timeoutMs]
 * @returns {Promise<import('puppeteer-core').Browser>}
 */
function connectWithTimeout(connectOptions, timeoutMs = REMOTE_CDP_CONNECT_TIMEOUT_MS) {
  let timedOut = false;
  let timer;
  const pending = puppeteer.connect(connectOptions).then(
    (browser) => {
      if (!timedOut) return browser;
      browser.disconnect?.().catch(() => {});
      return null;
    },
    (error) => {
      if (timedOut) return null;
      throw error;
    },
  );
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(new Error(`Timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
  });
  return Promise.race([pending, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Validate config and attempt to connect to a remote CDP browser. Returns `null` (after logging
 * why) so {@link launchBrowser} can fall back to local Clearcote.
 *
 * Config problems (invalid URL, credentials on `http(s)://`, SOCKS5 proxy with login) are checked
 * before opening any network connection and logged as configuration issues rather than outages.
 *
 * @param {string} cdpUrl
 * @param {string} [proxyUrl]
 * @returns {Promise<import('puppeteer-core').Browser | null>}
 */
async function tryConnectRemoteCdp(cdpUrl, proxyUrl) {
  const urlError = validateRemoteCdpUrl(cdpUrl);
  if (urlError) {
    logger.warn(`Ignoring invalid remote browser URL (${urlError}); falling back to Clearcote.`);
    return null;
  }

  const proxySpec = proxyUrl ? toProxySpec(proxyUrl) : null;
  if (proxySpec && /^socks/i.test(proxySpec.server) && (proxySpec.username || proxySpec.password)) {
    logger.warn(
      'Remote CDP browser cannot log in to a SOCKS5 proxy (use an HTTP proxy, or a SOCKS5 proxy without credentials); falling back to Clearcote.',
    );
    return null;
  }

  try {
    return await connectRemoteCdp(cdpUrl, proxySpec);
  } catch (error) {
    logger.warn(
      `Remote CDP browser at ${redactUrl(cdpUrl)} unavailable (${sanitizeErrorMessage(error, cdpUrl)}); falling back to Clearcote.`,
    );
    return null;
  }
}

/**
 * Connect to a validated remote CDP browser and give this run its own isolated BrowserContext so
 * concurrent Fredy jobs do not share cookies or close the shared remote browser.
 *
 * Note: `createBrowserContext()` separates cookies and site storage, not the browser process's
 * fingerprint, locale, timezone or window size. All runs share the remote browser's persona.
 *
 * @param {string} cdpUrl Validated HTTP(S) or WS(S) CDP endpoint
 * @param {ReturnType<typeof toProxySpec> | null} proxySpec
 * @returns {Promise<import('puppeteer-core').Browser>}
 */
async function connectRemoteCdp(cdpUrl, proxySpec) {
  const connectOptions = /^wss?:\/\//i.test(cdpUrl)
    ? { browserWSEndpoint: cdpUrl, defaultViewport: null }
    : { browserURL: cdpUrl, defaultViewport: null };
  const browser = await connectWithTimeout(connectOptions);
  let context = null;
  try {
    context = await browser.createBrowserContext(proxySpec ? { proxyServer: proxySpec.server } : undefined);
    browser.newPage = () => context.newPage();
    if (proxySpec && (proxySpec.username || proxySpec.password)) {
      answerProxyLoginOnEveryPage(browser, { username: proxySpec.username || '', password: proxySpec.password || '' });
    }
    remoteContexts.set(browser, context);
    remoteBrowsers.add(browser);
    logger.info(`Connected to remote CDP browser at ${redactUrl(cdpUrl)}.`);
    return browser;
  } catch (error) {
    await context?.close?.().catch(() => {});
    await browser.disconnect?.().catch(() => {});
    throw error;
  }
}

/**
 * Engine label for log lines so {@link execute} names whichever browser actually ran.
 *
 * @param {import('puppeteer-core').Browser | null | undefined} browser
 * @returns {'remote CDP browser' | 'Clearcote'}
 */
function browserEngineLabel(browser) {
  return browser && remoteBrowsers.has(browser) ? 'remote CDP browser' : 'Clearcote';
}

/**
 * Start Clearcote's open build as a CDP endpoint and connect Puppeteer to it.
 *
 * `serve()` starts the binary itself rather than through Puppeteer, so `--enable-automation` never
 * reaches the command line, and it adds the persona switches the SDK keeps coherent with each
 * other. Without a licence key the SDK contacts none of Clearcote's services.
 *
 * @param {ReturnType<typeof getPreLaunchConfig>} preCfg
 * @param {string[]} args
 * @param {boolean} headless
 * @param {string} [proxyUrl]
 * @returns {Promise<import('puppeteer-core').Browser>}
 */
async function launchClearcote(preCfg, args, headless, proxyUrl) {
  // Before serve(), so a proxy this engine cannot log in to fails here instead of on every request.
  const proxyLogin = proxyUrl ? await proxyLoginLeftToPuppeteer(proxyUrl) : null;
  const server = await serve({
    // A new machine per launch. Without a seed every Fredy installation would present the very
    // same one.
    fingerprint: randomUUID(),
    // An honest Linux persona on a Linux host, never a Windows one: a Linux box (Docker above all)
    // has none of the fonts every Windows install carries (Segoe UI, Calibri, Consolas), and we
    // cannot ship them. DataDome sees through that mismatch: immowelt challenged the warm-up and
    // answered every search with 403, while the same container posing as Linux got through.
    ...(process.platform === 'linux' ? { platform: 'linux' } : {}),
    acceptLanguage: preCfg.acceptLanguage,
    timezone: preCfg.timezone,
    // Fredy sets language and timezone itself. Left on, the SDK looks up the public IP with a
    // third-party service on every launch to derive them.
    geoip: false,
    headless,
    windowSize: { width: preCfg.viewport.width, height: preCfg.viewport.height },
    args,
    // Clearcote takes the proxy as an object. A plain string is dropped without a warning, and the
    // browser then connects directly. serve() moves credentials in the URL to the engine's own
    // switches, which not every engine has (see proxyLoginLeftToPuppeteer()).
    ...(proxyUrl ? { proxy: { server: proxyUrl } } : {}),
    // Otherwise every launch prints the endpoint and the SDK's usage notes. index.js already
    // fetched the binary at startup, which is where its download progress belongs.
    quiet: true,
  });

  try {
    // viewport null: pages take the window's size, which serve() fitted to the persona's screen.
    const browser = await puppeteer.connect({ browserURL: server.cdpUrl, defaultViewport: null });
    if (proxyLogin) answerProxyLoginOnEveryPage(browser, proxyLogin);
    clearcoteServers.set(browser, server);
    return browser;
  } catch (error) {
    await server.close().catch(() => {});
    throw error;
  }
}

/**
 * The proxy login Puppeteer has to answer, for an engine that cannot log in to the proxy itself.
 *
 * serve() takes the credentials out of the proxy URL and hands them to the engine: `--proxy-auth`
 * for an HTTP(S) proxy, `--socks5-credentials` for SOCKS5. The open build for Linux and Windows
 * (v0.1.0-pre.25) has both, the macOS build (v0.1.0-pre.24) neither. There serve() drops the
 * credentials without a warning, and every request fails with ERR_INVALID_AUTH_CREDENTIALS. An
 * HTTP(S) proxy can still be answered from Puppeteer. Chromium cannot log in to a SOCKS5 proxy at
 * all, so that one is refused with a reason.
 *
 * @param {string} proxyUrl
 * @returns {Promise<{username: string, password: string} | null>} null when there is nothing to answer
 */
async function proxyLoginLeftToPuppeteer(proxyUrl) {
  const { server, username = '', password = '' } = toProxySpec(proxyUrl);
  if (!username && !password) return null;

  const socks = /^socks/i.test(server);
  // The binary serve() is about to start. index.js put it in the cache at startup, so
  // this only looks it up.
  const binary = await resolveClearcoteBinary({ quiet: true });
  if (engineSupportsSwitch(binary, socks ? 'socks5-credentials' : 'proxy-auth')) return null;
  if (socks) {
    throw new Error(
      'The browser engine on this platform cannot log in to a SOCKS5 proxy. Use an HTTP proxy, or a SOCKS5 proxy without username and password.',
    );
  }
  return { username, password };
}

/**
 * Let every page of this browser answer the proxy's login challenge. Each page Fredy opens comes from
 * browser.newPage(). page.authenticate() switches on request interception for its page, which is why
 * this is only done where the engine leaves no other way.
 *
 * @param {import('puppeteer-core').Browser} browser
 * @param {{username: string, password: string}} login
 */
function answerProxyLoginOnEveryPage(browser, login) {
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...args) => {
    const page = await newPage(...args);
    await page.authenticate(login);
    return page;
  };
}

/**
 * Close a browser instance returned by {@link launchBrowser}.
 *
 * The browser is only connected to, so Puppeteer holds no process for it. The Clearcote server
 * behind it owns the process and stops it. `browser.close()` on its own is not enough: when the CDP
 * connection is already gone (renderer crash, OOM kill, a provider page that took the tab down) it
 * rejects and would leave the process behind, so the server is stopped either way.
 *
 * @param {import('puppeteer-core').Browser | null} browser
 * @returns {Promise<void>}
 */
export async function closeBrowser(browser) {
  if (!browser) return;
  if (remoteBrowsers.has(browser)) {
    const context = remoteContexts.get(browser);
    remoteContexts.delete(browser);
    if (context != null) {
      try {
        await context.close();
      } catch {
        // ignore - the remote browser may have dropped the connection already
      }
    }
    try {
      await browser.disconnect();
    } catch {
      // ignore - already disconnected
    }
    return;
  }
  const server = clearcoteServers.get(browser);
  if (server == null) return;
  clearcoteServers.delete(browser);
  try {
    await browser.close();
  } catch {
    // ignore - the server below stops the process either way
  }
  try {
    // Waits for the browser to exit (SIGTERM, then SIGKILL after 10 s) and removes the
    // temporary profile serve() created.
    await server.close();
  } catch {
    // ignore - nothing left to stop
  }
}

/**
 * Open a page in a (possibly reused) browser, navigate to `url`, and return the HTML source.
 * Returns `null` when a bot-detection page is encountered or on timeout.
 *
 * @param {string} url
 * @param {string | null} waitForSelector
 * @param {object} [options]
 * @returns {Promise<string | null>}
 */
export default async function execute(url, waitForSelector, options) {
  let browser = options?.browser;
  let isExternalBrowser = !!browser;
  let page;
  let result;
  try {
    if (!isExternalBrowser) {
      browser = await launchBrowser(url, options);
    }

    debug(`Sending request to ${url} using ${browserEngineLabel(browser)}.`);

    page = await browser.newPage();

    if (Array.isArray(options?.cookies) && options.cookies.length > 0) {
      await page.setCookie(...options.cookies);
    }

    // Warm-up navigation: visit a trusted page first so the site sees an
    // established session before the actual target URL. Silently ignored on
    // failure so it never blocks the main request.
    if (options?.preNavigateUrl) {
      try {
        await page.goto(options.preNavigateUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
        await new Promise((r) => setTimeout(r, 1500 + Math.random() * 2000));
      } catch {
        // ignore
      }
    }

    const response = await page.goto(url, {
      waitUntil: options?.waitUntil || 'domcontentloaded',
      timeout: options?.puppeteerTimeout || 60000,
    });

    // Optional second idle wait: useful for React SPAs that trigger API calls
    // after domcontentloaded. Times out silently so we use whatever is rendered.
    if (options?.waitForNetworkIdle) {
      try {
        await page.waitForNetworkIdle({ timeout: options?.waitForNetworkIdleTimeout ?? 60_000 });
      } catch {
        // ignore - we proceed with whatever the DOM contains at this point
      }
    }

    let pageSource;
    if (waitForSelector != null) {
      const selectorTimeout = options?.puppeteerSelectorTimeout ?? options?.puppeteerTimeout ?? 30_000;
      await page.waitForSelector(waitForSelector, { timeout: selectorTimeout });
      pageSource = await page.evaluate((selector) => {
        const el = document.querySelector(selector);
        return el ? el.innerHTML : '';
      }, waitForSelector);
    } else {
      pageSource = await page.content();
    }

    const statusCode = response?.status?.() ?? 200;

    if (botDetected(pageSource, statusCode)) {
      logger.warn('We have been detected as a bot :-/ Tried url: => ', url);

      if (options != null && options.name != null) {
        await trackPoi(TRACKING_POIS.DETECTED_AS_BOT + '_' + options.name);
      } else {
        await trackPoi(TRACKING_POIS.DETECTED_AS_BOT);
      }

      result = null;
    } else {
      result = pageSource || (await page.content());
    }
  } catch (error) {
    const engine = browserEngineLabel(browser);
    if (error?.name?.includes('Timeout')) {
      logger.debug(`Error executing with ${engine}`, error);
    } else {
      logger.warn(`Error executing with ${engine}`, error);
    }
    result = null;
  } finally {
    try {
      if (page) {
        await page.close();
      }
    } catch {
      // ignore
    }
    if (browser != null && !isExternalBrowser) {
      await closeBrowser(browser);
    }
  }
  return result;
}
