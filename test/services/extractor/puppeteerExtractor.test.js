/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

// Mock Clearcote's server and Puppeteer's connect so no real Chromium binary is needed and we can
// assert which options get forwarded.
const { serveMock, connectMock, downloadMock, engineSupportsSwitchMock } = vi.hoisted(() => ({
  serveMock: vi.fn(),
  connectMock: vi.fn(),
  downloadMock: vi.fn(async () => '/cache/clearcote/chrome'),
  engineSupportsSwitchMock: vi.fn(() => true),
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

const { launchBrowser, closeBrowser } = await import('../../../lib/services/extractor/puppeteerExtractor.js');

/** @param {string} platform the value `process.platform` should report */
function pretendPlatform(platform) {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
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

  beforeEach(() => {
    serveMock.mockReset();
    serveMock.mockImplementation(async () => createServer());
    connectMock.mockReset();
    connectMock.mockImplementation(async () => ({ close: vi.fn(async () => {}) }));
  });

  afterEach(() => {
    pretendPlatform(originalPlatform);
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
