/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

// Mock Clearcote's server and Puppeteer's connect so no real Chromium binary is needed and we can
// assert which options get forwarded.
const { serveMock, connectMock, downloadMock, engineSupportsSwitchMock, loggerMock } = vi.hoisted(() => ({
  serveMock: vi.fn(),
  connectMock: vi.fn(),
  downloadMock: vi.fn(async () => '/cache/clearcote/chrome'),
  engineSupportsSwitchMock: vi.fn(() => true),
  loggerMock: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// The real toProxySpec: how it reads credentials out of the URL is part of what is under test.
vi.mock('clearcote', async (importOriginal) => ({
  toProxySpec: (await importOriginal()).toProxySpec,
  serve: serveMock,
  download: downloadMock,
  engineSupportsSwitch: engineSupportsSwitchMock,
}));

vi.mock('puppeteer-core', () => ({
  default: { connect: connectMock },
}));

vi.mock('../../../lib/services/logger.js', () => ({
  default: loggerMock,
}));

const { setDebug } = await import('../../../lib/services/extractor/utils.js');
const {
  default: execute,
  launchBrowser,
  closeBrowser,
} = await import('../../../lib/services/extractor/puppeteerExtractor.js');

/** @param {string} platform the value `process.platform` should report */
function pretendPlatform(platform) {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
}

/** @param {string} arch the value `process.arch` should report */
function pretendArch(arch) {
  Object.defineProperty(process, 'arch', { value: arch, configurable: true });
}

/**
 * A Clearcote server test double, as `serve()` hands it back.
 *
 * @returns {{cdpUrl: string, close: import('vitest').Mock}}
 */
function createServer() {
  return { cdpUrl: 'http://127.0.0.1:9333', close: vi.fn(async () => {}) };
}

describe('launchBrowser', () => {
  const originalPlatform = process.platform;
  const originalArch = process.arch;

  beforeEach(() => {
    // The persona depends on the CPU, so the tests must not depend on the machine they run on.
    pretendArch('x64');
    serveMock.mockReset();
    serveMock.mockImplementation(async () => createServer());
    connectMock.mockReset();
    connectMock.mockImplementation(async () => ({ close: vi.fn(async () => {}) }));
  });

  afterEach(() => {
    pretendPlatform(originalPlatform);
    pretendArch(originalArch);
  });

  it('serves Clearcote and connects Puppeteer to its endpoint', async () => {
    const browser = await launchBrowser('https://www.immowelt.de/', {});

    expect(serveMock).toHaveBeenCalledTimes(1);
    expect(connectMock).toHaveBeenCalledWith({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
    expect(browser).toBe(await connectMock.mock.results[0].value);
  });

  it('keeps the geoip lookup off and sets language and timezone itself', async () => {
    await launchBrowser('https://www.immowelt.de/', {});

    expect(serveMock.mock.calls[0][0]).toMatchObject({
      geoip: false,
      timezone: 'Europe/Berlin',
      acceptLanguage: expect.stringMatching(/^de-DE/),
      headless: true,
    });
  });

  it('presents a new machine on every launch', async () => {
    await launchBrowser('https://www.immowelt.de/', {});
    await launchBrowser('https://www.immowelt.de/', {});

    const [first, second] = serveMock.mock.calls.map(([options]) => options.fingerprint);
    expect(first).toEqual(expect.any(String));
    expect(first).not.toBe(second);
  });

  it('forwards proxyUrl as a { server } object, which is the only form Clearcote applies, and none without one', async () => {
    await launchBrowser('https://www.immowelt.de/', { proxyUrl: 'http://user:pass@host:8080' });
    await launchBrowser('https://www.immowelt.de/', {});

    expect(serveMock.mock.calls[0][0].proxy).toEqual({ server: 'http://user:pass@host:8080' });
    expect(serveMock.mock.calls[1][0].proxy).toBeUndefined();
  });

  describe('proxy login', () => {
    /** A browser double whose pages record the login they were asked to answer. */
    function browserWithPages() {
      const authenticate = vi.fn(async () => {});
      const newPage = vi.fn(async () => ({ authenticate }));
      return { browser: { close: vi.fn(async () => {}), newPage }, authenticate, newPage };
    }

    beforeEach(() => {
      downloadMock.mockClear();
      engineSupportsSwitchMock.mockReset();
    });

    it('leaves the login to an engine that has --proxy-auth', async () => {
      engineSupportsSwitchMock.mockReturnValue(true);
      const { browser, authenticate } = browserWithPages();
      connectMock.mockResolvedValue(browser);

      const launched = await launchBrowser('https://www.immowelt.de/', { proxyUrl: 'http://user:pass@host:8080' });
      await launched.newPage();

      expect(engineSupportsSwitchMock).toHaveBeenCalledWith('/cache/clearcote/chrome', 'proxy-auth');
      expect(authenticate).not.toHaveBeenCalled();
    });

    it('answers the login from every page when the engine cannot, as the macOS build cannot', async () => {
      engineSupportsSwitchMock.mockReturnValue(false);
      const { browser, authenticate, newPage } = browserWithPages();
      connectMock.mockResolvedValue(browser);

      const launched = await launchBrowser('https://www.immowelt.de/', {
        proxyUrl: 'http://us%40er:p%3Ass@host:8080',
      });
      const page = await launched.newPage();

      expect(page).toBe(await newPage.mock.results[0].value);
      expect(authenticate).toHaveBeenCalledWith({ username: 'us@er', password: 'p:ss' });
    });

    it('does not look at the engine for a proxy without credentials', async () => {
      const { browser, authenticate } = browserWithPages();
      connectMock.mockResolvedValue(browser);

      const launched = await launchBrowser('https://www.immowelt.de/', { proxyUrl: 'http://host:8080' });
      await launched.newPage();

      expect(downloadMock).not.toHaveBeenCalled();
      expect(authenticate).not.toHaveBeenCalled();
    });

    it('refuses a SOCKS5 login the engine cannot do before starting a browser', async () => {
      engineSupportsSwitchMock.mockReturnValue(false);

      await expect(
        launchBrowser('https://www.immowelt.de/', { proxyUrl: 'socks5://user:pass@host:1080' }),
      ).rejects.toThrow(/cannot log in to a SOCKS5 proxy/);
      expect(engineSupportsSwitchMock).toHaveBeenCalledWith('/cache/clearcote/chrome', 'socks5-credentials');
      expect(serveMock).not.toHaveBeenCalled();
    });

    it('leaves a SOCKS5 login to an engine that has --socks5-credentials', async () => {
      engineSupportsSwitchMock.mockImplementation((_binary, name) => name === 'socks5-credentials');

      await launchBrowser('https://www.immowelt.de/', { proxyUrl: 'socks5://user:pass@host:1080' });

      expect(serveMock.mock.calls[0][0].proxy).toEqual({ server: 'socks5://user:pass@host:1080' });
    });
  });

  it('poses as Linux on a Linux host and leaves the platform alone elsewhere', async () => {
    pretendPlatform('linux');
    await launchBrowser('https://www.immowelt.de/', {});
    pretendPlatform('win32');
    await launchBrowser('https://www.immowelt.de/', {});

    expect(serveMock.mock.calls[0][0].platform).toBe('linux');
    expect(serveMock.mock.calls[1][0].platform).toBeUndefined();
  });

  it('presents a Linux arm64 host as it is, since its Linux persona would claim an x86 CPU', async () => {
    pretendPlatform('linux');
    pretendArch('arm64');

    await launchBrowser('https://www.immowelt.de/', {});

    const options = serveMock.mock.calls[0][0];
    expect(options.fingerprint).toBe('off');
    expect(options.platform).toBeUndefined();
    expect(options).toMatchObject({ timezone: 'Europe/Berlin', acceptLanguage: expect.stringMatching(/^de-DE/) });
  });

  it('keeps the seeded persona on an Apple Silicon Mac, whose build reports its CPU honestly', async () => {
    pretendPlatform('darwin');
    pretendArch('arm64');

    await launchBrowser('https://www.immowelt.de/', {});

    expect(serveMock.mock.calls[0][0].fingerprint).not.toBe('off');
  });

  it('stops the server when Puppeteer cannot connect to it', async () => {
    const server = createServer();
    serveMock.mockResolvedValue(server);
    connectMock.mockRejectedValue(new Error('ECONNREFUSED'));

    await expect(launchBrowser('https://www.immowelt.de/', {})).rejects.toThrow('ECONNREFUSED');
    expect(server.close).toHaveBeenCalledTimes(1);
  });
});

describe('closeBrowser', () => {
  beforeEach(() => {
    serveMock.mockReset();
    connectMock.mockReset();
  });

  it('closes the browser, then stops the server that owns its process', async () => {
    const server = createServer();
    const browser = { close: vi.fn(async () => {}) };
    serveMock.mockResolvedValue(server);
    connectMock.mockResolvedValue(browser);

    await closeBrowser(await launchBrowser('https://www.immowelt.de/', {}));

    expect(browser.close).toHaveBeenCalledTimes(1);
    expect(server.close).toHaveBeenCalledTimes(1);
    expect(browser.close.mock.invocationCallOrder[0]).toBeLessThan(server.close.mock.invocationCallOrder[0]);
  });

  it('still stops the server when the CDP connection is already gone', async () => {
    const server = createServer();
    const browser = {
      close: vi.fn(async () => {
        throw new Error('Connection closed');
      }),
    };
    serveMock.mockResolvedValue(server);
    connectMock.mockResolvedValue(browser);

    await expect(closeBrowser(await launchBrowser('https://www.immowelt.de/', {}))).resolves.toBeUndefined();
    expect(server.close).toHaveBeenCalledTimes(1);
  });

  it('stops the server only once when the same browser is closed twice', async () => {
    const server = createServer();
    const browser = { close: vi.fn(async () => {}) };
    serveMock.mockResolvedValue(server);
    connectMock.mockResolvedValue(browser);

    const launched = await launchBrowser('https://www.immowelt.de/', {});
    await closeBrowser(launched);
    await closeBrowser(launched);

    expect(server.close).toHaveBeenCalledTimes(1);
  });

  it('does nothing when there is no browser', async () => {
    await expect(closeBrowser(null)).resolves.toBeUndefined();
  });
});

describe('remote CDP browser (browserCdpUrl)', () => {
  /** Builds a remote browser test double with an isolated BrowserContext. */
  function createRemoteBrowser({ contextCloseFails = false, gotoImpl } = {}) {
    const authenticate = vi.fn(async () => {});
    const contextPage = {
      authenticate,
      goto: vi.fn(gotoImpl ?? (async () => ({ status: () => 200 }))),
      content: vi.fn(async () => '<html><body>ok</body></html>'),
      close: vi.fn(async () => {}),
    };
    const context = {
      newPage: vi.fn(async () => contextPage),
      close: vi.fn(async () => {
        if (contextCloseFails) throw new Error('Target closed');
      }),
    };
    const browser = {
      createBrowserContext: vi.fn(async () => context),
      newPage: vi.fn(async () => {
        throw new Error('default context newPage must not be used');
      }),
      close: vi.fn(async () => {}),
      disconnect: vi.fn(async () => {}),
    };
    return { browser, context, contextPage, authenticate };
  }

  beforeEach(() => {
    serveMock.mockReset();
    serveMock.mockImplementation(async () => createServer());
    connectMock.mockReset();
    loggerMock.debug.mockReset();
    loggerMock.info.mockReset();
    loggerMock.warn.mockReset();
    loggerMock.error.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('connects to an HTTP browserCdpUrl, routes pages through an isolated BrowserContext, and logs redacted endpoint', async () => {
    const { browser, context, contextPage } = createRemoteBrowser();
    connectMock.mockResolvedValue(browser);

    const launched = await launchBrowser('https://www.immowelt.de/', {
      browserCdpUrl: 'http://browser-host:9222/?token=CANARY_SECRET',
    });
    const page = await launched.newPage();

    expect(connectMock).toHaveBeenCalledWith({
      browserURL: 'http://browser-host:9222/?token=CANARY_SECRET',
      defaultViewport: null,
    });
    expect(serveMock).not.toHaveBeenCalled();
    expect(browser.createBrowserContext).toHaveBeenCalledWith(undefined);
    expect(context.newPage).toHaveBeenCalledTimes(1);
    expect(page).toBe(contextPage);
    expect(loggerMock.info).toHaveBeenCalledTimes(1);
    const infoLine = loggerMock.info.mock.calls[0].join(' ');
    expect(infoLine).toContain('http://browser-host:9222/');
    expect(infoLine).not.toContain('CANARY_SECRET');
  });

  it('connects to a WebSocket browserCdpUrl via browserWSEndpoint without leaking credentials in info logs', async () => {
    const { browser } = createRemoteBrowser();
    connectMock.mockResolvedValue(browser);

    await launchBrowser('https://www.immowelt.de/', {
      browserCdpUrl: 'ws://user:CANARY_PASS@browser-host:9222/devtools/browser/abc?token=CANARY_SECRET',
    });

    expect(connectMock).toHaveBeenCalledWith({
      browserWSEndpoint: 'ws://user:CANARY_PASS@browser-host:9222/devtools/browser/abc?token=CANARY_SECRET',
      defaultViewport: null,
    });
    const infoLine = loggerMock.info.mock.calls[0].join(' ');
    expect(infoLine).toContain('ws://browser-host:9222/devtools/browser/abc');
    expect(infoLine).not.toContain('CANARY_PASS');
    expect(infoLine).not.toContain('CANARY_SECRET');
  });

  it('closes the isolated context and disconnects without stopping the remote browser, even if closed twice', async () => {
    const { browser, context } = createRemoteBrowser();
    connectMock.mockResolvedValue(browser);

    const launched = await launchBrowser('https://www.immowelt.de/', {
      browserCdpUrl: 'http://browser-host:9222',
    });
    await closeBrowser(launched);
    await closeBrowser(launched);

    expect(context.close).toHaveBeenCalledTimes(1);
    expect(browser.disconnect).toHaveBeenCalledTimes(2);
    expect(browser.close).not.toHaveBeenCalled();
    expect(context.close.mock.invocationCallOrder[0]).toBeLessThan(browser.disconnect.mock.invocationCallOrder[0]);
  });

  it('still disconnects when closing the remote context fails', async () => {
    const { browser, context } = createRemoteBrowser({ contextCloseFails: true });
    connectMock.mockResolvedValue(browser);

    const launched = await launchBrowser('https://www.immowelt.de/', {
      browserCdpUrl: 'http://browser-host:9222',
    });
    await expect(closeBrowser(launched)).resolves.toBeUndefined();

    expect(context.close).toHaveBeenCalledTimes(1);
    expect(browser.disconnect).toHaveBeenCalledTimes(1);
    expect(browser.close).not.toHaveBeenCalled();
  });

  it('forwards HTTP proxy server and credentials to the remote context', async () => {
    const { browser, authenticate } = createRemoteBrowser();
    connectMock.mockResolvedValue(browser);

    const launched = await launchBrowser('https://www.immowelt.de/', {
      browserCdpUrl: 'http://browser-host:9222',
      proxyUrl: 'http://us%40er:p%3Ass@proxy.local:8080',
    });
    await launched.newPage();

    expect(browser.createBrowserContext).toHaveBeenCalledWith({ proxyServer: 'http://proxy.local:8080' });
    expect(authenticate).toHaveBeenCalledWith({ username: 'us@er', password: 'p:ss' });
  });

  it('checks authenticated SOCKS5 proxy before connecting and logs it as a config limitation, not an outage', async () => {
    const localBrowser = { close: vi.fn(async () => {}) };
    connectMock.mockResolvedValue(localBrowser);

    const launched = await launchBrowser('https://www.immowelt.de/', {
      browserCdpUrl: 'http://browser-host:9222',
      proxyUrl: 'socks5://user:pass@proxy.local:1080',
    });

    // Only local Clearcote called puppeteer.connect (never the remote endpoint).
    expect(connectMock).toHaveBeenCalledTimes(1);
    expect(connectMock).toHaveBeenCalledWith({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
    expect(serveMock).toHaveBeenCalledTimes(1);
    expect(launched).toBe(localBrowser);
    const warnLine = loggerMock.warn.mock.calls[0].join(' ');
    expect(warnLine).toMatch(/SOCKS5/);
    expect(warnLine).not.toMatch(/unavailable/i);
  });

  it.each([
    ['http credentials rejected by fetch', 'http://user:CANARY_PASS@browser-host:9222/?token=CANARY_SECRET'],
    ['https credentials rejected by fetch', 'https://user:CANARY_PASS@browser-host:9222'],
    ['unsupported scheme', 'ftp://browser-host:9222'],
    ['malformed URL with whitespace', 'ws://user:CANARY_PASS@bad host:9222?token=CANARY_SECRET'],
  ])('rejects invalid browserCdpUrl (%s) before connecting and never logs secrets', async (_label, browserCdpUrl) => {
    const localBrowser = { close: vi.fn(async () => {}) };
    connectMock.mockResolvedValue(localBrowser);

    const launched = await launchBrowser('https://www.immowelt.de/', { browserCdpUrl });

    expect(connectMock).toHaveBeenCalledTimes(1);
    expect(connectMock).toHaveBeenCalledWith({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
    expect(launched).toBe(localBrowser);
    const warnLine = loggerMock.warn.mock.calls[0].join(' ');
    expect(warnLine).not.toContain('CANARY_PASS');
    expect(warnLine).not.toContain('CANARY_SECRET');
    expect(warnLine).toMatch(/Ignoring invalid remote browser URL/);
  });

  it('redacts canary tokens and credentials embedded in Puppeteer error.message on fallback', async () => {
    const localBrowser = { close: vi.fn(async () => {}) };
    connectMock
      .mockRejectedValueOnce(
        new Error(
          'Failed to fetch browser webSocket URL from http://127.0.0.1:1/json/version?token=CANARY_SECRET: fetch failed',
        ),
      )
      .mockResolvedValueOnce(localBrowser);

    const launched = await launchBrowser('https://www.immowelt.de/', {
      browserCdpUrl: 'http://127.0.0.1:1/?token=CANARY_SECRET',
    });

    expect(serveMock).toHaveBeenCalledTimes(1);
    expect(launched).toBe(localBrowser);
    const warnLine = loggerMock.warn.mock.calls[0].join(' ');
    expect(warnLine).not.toContain('CANARY_SECRET');
    expect(warnLine).toContain('http://127.0.0.1:1/json/version: fetch failed');
  });

  it('redacts userinfo embedded in WebSocket error.message on fallback', async () => {
    const localBrowser = { close: vi.fn(async () => {}) };
    connectMock
      .mockRejectedValueOnce(
        new Error('Unexpected server response from ws://user:CANARY_PASS@browser-host:9222/ws?token=CANARY_SECRET'),
      )
      .mockResolvedValueOnce(localBrowser);

    await launchBrowser('https://www.immowelt.de/', {
      browserCdpUrl: 'ws://user:CANARY_PASS@browser-host:9222/ws?token=CANARY_SECRET',
    });

    const warnLine = loggerMock.warn.mock.calls[0].join(' ');
    expect(warnLine).not.toContain('CANARY_PASS');
    expect(warnLine).not.toContain('CANARY_SECRET');
    expect(warnLine).toContain('ws://browser-host:9222/ws');
  });

  it('redacts canary tokens with RFC 3986 punctuation (parens, quotes, brackets) in Puppeteer and WS errors', async () => {
    const localBrowser = { close: vi.fn(async () => {}) };
    connectMock
      .mockRejectedValueOnce(
        new Error(
          "Failed to fetch browser webSocket URL from http://127.0.0.1:1/json/version?token=abc)d'e}CANARY_PUNCT: fetch failed",
        ),
      )
      .mockResolvedValueOnce(localBrowser)
      .mockRejectedValueOnce(
        new Error(
          "Unexpected server response from ws://user:p)w'CANARY_WSPW@browser-host:9222/ws?token=x]CANARY_WSTOK",
        ),
      )
      .mockResolvedValueOnce(localBrowser);

    await launchBrowser('https://www.immowelt.de/', {
      browserCdpUrl: "http://127.0.0.1:1/?token=abc)d'e}CANARY_PUNCT",
    });
    await launchBrowser('https://www.immowelt.de/', {
      browserCdpUrl: "ws://user:p)w'CANARY_WSPW@browser-host:9222/ws?token=x]CANARY_WSTOK",
    });

    const allWarns = loggerMock.warn.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(allWarns).not.toContain('CANARY_PUNCT');
    expect(allWarns).not.toContain('CANARY_WSPW');
    expect(allWarns).not.toContain('CANARY_WSTOK');
    expect(allWarns).toContain('http://127.0.0.1:1/json/version: fetch failed');
    expect(allWarns).toContain('ws://browser-host:9222/ws');
  });

  it('does not garble error text when a WebSocket URL has a short password', async () => {
    const localBrowser = { close: vi.fn(async () => {}) };
    connectMock.mockRejectedValueOnce(new Error('Unexpected server response: 401')).mockResolvedValueOnce(localBrowser);

    await launchBrowser('https://www.immowelt.de/', {
      browserCdpUrl: 'ws://user:x@browser-host:9222/ws',
    });

    const warnLine = loggerMock.warn.mock.calls[0].join(' ');
    expect(warnLine).toContain('Unexpected server response: 401');
  });

  it('treats whitespace-only proxyUrl as unset and fails fast on malformed proxyUrl before connecting', async () => {
    const { browser } = createRemoteBrowser();
    connectMock.mockResolvedValue(browser);

    await launchBrowser('https://www.immowelt.de/', {
      browserCdpUrl: 'http://browser-host:9222',
      proxyUrl: '   ',
    });
    expect(browser.createBrowserContext).toHaveBeenCalledWith(undefined);

    connectMock.mockClear();
    await expect(
      launchBrowser('https://www.immowelt.de/', {
        browserCdpUrl: 'http://browser-host:9222',
        proxyUrl: 'http://[',
      }),
    ).rejects.toThrow(/Invalid URL/i);
    expect(connectMock).not.toHaveBeenCalled();
    expect(serveMock).not.toHaveBeenCalled();
    expect(loggerMock.warn).not.toHaveBeenCalled();
  });

  it('disconnects and falls back to Clearcote when createBrowserContext fails', async () => {
    const brokenRemote = {
      createBrowserContext: vi.fn(async () => {
        throw new Error('Protocol error');
      }),
      disconnect: vi.fn(async () => {}),
    };
    const localBrowser = { close: vi.fn(async () => {}) };
    connectMock.mockResolvedValueOnce(brokenRemote).mockResolvedValueOnce(localBrowser);

    const launched = await launchBrowser('https://www.immowelt.de/', {
      browserCdpUrl: 'http://browser-host:9222',
    });

    expect(brokenRemote.disconnect).toHaveBeenCalledTimes(1);
    expect(serveMock).toHaveBeenCalledTimes(1);
    expect(launched).toBe(localBrowser);
  });

  it('closes the created context and disconnects when setup fails after createBrowserContext', async () => {
    const context = { close: vi.fn(async () => {}), newPage: vi.fn() };
    const brokenRemote = Object.defineProperty(
      {
        createBrowserContext: vi.fn(async () => context),
        disconnect: vi.fn(async () => {}),
      },
      'newPage',
      {
        set() {
          throw new Error('Cannot redefine newPage');
        },
        configurable: true,
      },
    );
    const localBrowser = { close: vi.fn(async () => {}) };
    connectMock.mockResolvedValueOnce(brokenRemote).mockResolvedValueOnce(localBrowser);

    const launched = await launchBrowser('https://www.immowelt.de/', {
      browserCdpUrl: 'http://browser-host:9222',
    });

    expect(context.close).toHaveBeenCalledTimes(1);
    expect(brokenRemote.disconnect).toHaveBeenCalledTimes(1);
    expect(launched).toBe(localBrowser);
  });

  describe('connectWithTimeout', () => {
    it('times out a hanging remote connect, falls back to Clearcote, and disconnects a late-resolving browser', async () => {
      vi.useFakeTimers();
      let resolveLateConnect;
      const lateBrowser = { disconnect: vi.fn(async () => {}), close: vi.fn(async () => {}) };
      const localBrowser = { close: vi.fn(async () => {}) };

      connectMock
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveLateConnect = resolve;
            }),
        )
        .mockResolvedValueOnce(localBrowser);

      const launchPromise = launchBrowser('https://www.immowelt.de/', {
        browserCdpUrl: 'http://browser-host:9222',
      });

      await vi.advanceTimersByTimeAsync(3_000);
      const launched = await launchPromise;

      expect(launched).toBe(localBrowser);
      expect(serveMock).toHaveBeenCalledTimes(1);
      expect(loggerMock.warn.mock.calls[0].join(' ')).toMatch(/Timed out after 3000ms/);

      // Remote connect finishes after we already timed out and fell back.
      resolveLateConnect(lateBrowser);
      await Promise.resolve();
      await Promise.resolve();

      expect(lateBrowser.disconnect).toHaveBeenCalledTimes(1);
      expect(lateBrowser.close).not.toHaveBeenCalled();
    });

    it('suppresses a late rejection after timing out without unhandled rejection', async () => {
      vi.useFakeTimers();
      let rejectLateConnect;
      const localBrowser = { close: vi.fn(async () => {}) };

      connectMock
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              rejectLateConnect = reject;
            }),
        )
        .mockResolvedValueOnce(localBrowser);

      const launchPromise = launchBrowser('https://www.immowelt.de/', {
        browserCdpUrl: 'http://browser-host:9222',
      });

      await vi.advanceTimersByTimeAsync(3_000);
      const launched = await launchPromise;
      expect(launched).toBe(localBrowser);

      rejectLateConnect(new Error('late ETIMEDOUT'));
      await Promise.resolve();
      await Promise.resolve();
    });
  });

  describe('execute() engine logging', () => {
    beforeEach(() => {
      setDebug({ debug: true });
    });

    afterEach(() => {
      setDebug({ debug: false });
    });

    it('logs remote CDP browser instead of Clearcote on request and error', async () => {
      const { browser } = createRemoteBrowser({
        gotoImpl: async () => {
          throw new Error('Navigation failed');
        },
      });
      connectMock.mockResolvedValue(browser);

      const result = await execute('https://www.immowelt.de/', null, {
        browserCdpUrl: 'http://browser-host:9222',
      });

      expect(result).toBeNull();
      const debugLines = loggerMock.debug.mock.calls.map((c) => c.join(' ')).join('\n');
      const warnLines = loggerMock.warn.mock.calls.map((c) => c.join(' ')).join('\n');
      expect(debugLines).toContain('using remote CDP browser.');
      expect(debugLines).not.toContain('using Clearcote.');
      expect(warnLines).toContain('Error executing with remote CDP browser');
      expect(warnLines).not.toContain('Error executing with Clearcote');
    });

    it('still logs Clearcote when running on the local engine', async () => {
      const localBrowser = {
        newPage: vi.fn(async () => ({
          goto: vi.fn(async () => ({ status: () => 200 })),
          content: vi.fn(async () => '<html><body>ok</body></html>'),
          close: vi.fn(async () => {}),
        })),
        close: vi.fn(async () => {}),
      };
      connectMock.mockResolvedValue(localBrowser);

      const result = await execute('https://www.immowelt.de/', null, {});

      expect(result).toContain('ok');
      const debugLines = loggerMock.debug.mock.calls.map((c) => c.join(' ')).join('\n');
      expect(debugLines).toContain('using Clearcote.');
      expect(debugLines).not.toContain('remote CDP browser');
    });
  });
});
