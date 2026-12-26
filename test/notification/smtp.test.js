/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));

vi.mock('../../lib/services/logger.js', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() },
}));

// The real nodemailer reads the addresses, only the connection to a server is left out.
vi.mock('nodemailer', async (importOriginal) => {
  const { default: nodemailer } = await importOriginal();
  return { default: { createTransport: () => nodemailer.createTransport({ jsonTransport: true }) } };
});

const { send, sendPriceChange } = await import('../../lib/notification/adapter/smtp.js');

/** What an SMTP channel sends for one listing, with the given recipients and sender. */
const mail = (receiver, from = 'Fredy <you@example.com>') => ({
  serviceName: 'immoscout',
  jobKey: 'job',
  baseUrl: '',
  newListings: [{ id: '1', title: 'Flat', link: 'https://example.com/1' }],
  priceChanges: [{ id: '1', title: 'Flat', link: 'https://example.com/1', oldPrice: 900, newPrice: 800 }],
  notificationConfig: [{ id: 'smtp', fields: { host: 'localhost', port: '587', receiver, from } }],
});

describe.each([
  ['send', send],
  ['sendPriceChange', sendPriceChange],
])('smtp adapter: %s()', (_name, deliver) => {
  beforeEach(() => warn.mockClear());

  it('sends to every recipient, with or without a display name', async () => {
    const info = await deliver(mail('a@example.com, Max <b@example.com>'));

    expect(info.envelope).toEqual({ from: 'you@example.com', to: ['a@example.com', 'b@example.com'] });
    expect(warn).not.toHaveBeenCalled();
  });

  it('logs a recipient nodemailer leaves out, without writing the address to the log', async () => {
    const info = await deliver(mail('a@example.com, b@example.com Max'));

    expect(info.envelope.to).toEqual(['a@example.com']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('1 recipient(s)');
    expect(warn.mock.calls[0].join(' ')).not.toContain('b@example.com');
  });

  it('fails when the sender is no address', async () => {
    await expect(deliver(mail('a@example.com', 'Fredy'))).rejects.toMatchObject({ code: 'EENVELOPE' });
  });
});
