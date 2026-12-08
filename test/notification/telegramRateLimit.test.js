/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('node-fetch', () => ({ default: vi.fn() }));
vi.mock('../../lib/services/storage/jobStorage.js', () => ({
  getJob: (jobKey) => ({ id: jobKey, name: jobKey }),
}));
vi.mock('../../lib/services/markdown.js', () => ({ readAdapterReadme: () => '' }));

const ok = () => ({ ok: true, status: 200, text: async () => '{"ok":true}' });
const tooMany = (retryAfter) => ({
  ok: false,
  status: 429,
  text: async () => JSON.stringify({ ok: false, error_code: 429, parameters: { retry_after: retryAfter } }),
});

let fetchMock;
let send;

beforeEach(async () => {
  vi.resetModules();
  fetchMock = (await import('node-fetch')).default;
  fetchMock.mockReset();
  ({ send } = await import('../../lib/notification/adapter/telegram.js'));
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const sendListings = (...titles) =>
  send({
    serviceName: 'immowelt',
    newListings: titles.map((title) => ({ id: title, title, link: 'https://example.org' })),
    notificationConfig: [{ id: 'telegram', fields: { token: 'TKN', chatId: '999' } }],
    jobKey: 'job',
  });

const sentTexts = () => fetchMock.mock.calls.map(([, options]) => JSON.parse(options.body).text);

describe('telegram send() - rate limit', () => {
  it('waits for retry_after and sends the message again', async () => {
    fetchMock.mockResolvedValueOnce(tooMany(13)).mockResolvedValue(ok());

    const done = sendListings('first');
    await vi.advanceTimersByTimeAsync(12_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('holds back the rest of the chat while it waits', async () => {
    fetchMock.mockResolvedValueOnce(tooMany(5)).mockResolvedValue(ok());

    const done = sendListings('first', 'second');
    await vi.advanceTimersByTimeAsync(4_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_001);
    await done;
    expect(sentTexts().map((text) => (text.includes('second') ? 'second' : 'first'))).toEqual([
      'first',
      'first',
      'second',
    ]);
  });

  it('gives up after five retries and still sends the next message', async () => {
    fetchMock.mockImplementation(async (url, { body }) => (body.includes('first') ? tooMany(2) : ok()));

    const done = sendListings('first', 'second');
    await vi.advanceTimersByTimeAsync(30_000);
    await done;

    expect(sentTexts().filter((text) => text.includes('first'))).toHaveLength(6);
    expect(sentTexts().filter((text) => text.includes('second'))).toHaveLength(1);
  });

  it('stops pausing when nothing gets through, so a long queue cannot stall the job', async () => {
    fetchMock.mockResolvedValue(tooMany(2));

    let settled = false;
    const done = sendListings('first', 'second', 'third').then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(20_000);

    expect(settled).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(8);
    await done;
  });

  it('does not wait out a pause that would stall the job pipeline', async () => {
    fetchMock.mockResolvedValueOnce(tooMany(3600)).mockResolvedValue(ok());

    const done = sendListings('first', 'second');
    await vi.advanceTimersByTimeAsync(1_000);
    await done;

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('times out a hung request, so it cannot keep the job open for good', async () => {
    // Fake timers do not fire AbortSignal.timeout, so build the signal from a timer they control.
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), ms);
      return controller.signal;
    });
    fetchMock.mockImplementationOnce(
      (url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    );

    let settled = false;
    const done = sendListings('first').then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    await done;
  });

  it('keeps the pause of a slow request for messages sent while it was open', async () => {
    const slowTooMany = () => new Promise((resolve) => setTimeout(() => resolve(tooMany(10)), 5_000));
    fetchMock.mockImplementationOnce(slowTooMany).mockResolvedValue(ok());

    const first = sendListings('first');
    // Long enough after the first request for an idle chat to be cleaned up.
    await vi.advanceTimersByTimeAsync(4_000);
    const second = sendListings('second');
    await vi.advanceTimersByTimeAsync(2_000);
    // The first request came back with a 429 at 5 s, so the chat is quiet until 15 s.
    const third = sendListings('third');
    await vi.advanceTimersByTimeAsync(8_999);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(3_001);
    await Promise.all([first, second, third]);
    expect(sentTexts().filter((text) => text.includes('third'))).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('waits a default pause when retry_after is not a usable number', async () => {
    fetchMock.mockResolvedValueOnce(tooMany(0)).mockResolvedValue(ok());

    const done = sendListings('first');
    await vi.advanceTimersByTimeAsync(4_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries a rate limited photo as a photo', async () => {
    fetchMock.mockResolvedValueOnce(tooMany(1)).mockResolvedValue(ok());

    const done = send({
      serviceName: 'immowelt',
      newListings: [{ id: 'a', title: 'a', link: 'https://example.org', image: 'https://example.org/a.jpg' }],
      notificationConfig: [{ id: 'telegram', fields: { token: 'TKN', chatId: '999' } }],
      jobKey: 'job',
    });
    await vi.advanceTimersByTimeAsync(2_000);
    await done;

    expect(fetchMock.mock.calls.map(([url]) => url.split('/').at(-1))).toEqual(['sendPhoto', 'sendPhoto']);
  });
});
