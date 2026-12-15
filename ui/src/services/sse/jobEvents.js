/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * One server-sent event stream per tab, shared by everything that listens.
 *
 * The app, the listings page and the jobs page each used to open their own `EventSource` on the
 * same endpoint, which sends every event to every connection of a user anyway. Over HTTP/1.1 a
 * browser allows six connections per host across all tabs, so three tabs on the listings page held
 * all six and every other request of the app waited until one was closed.
 */

const URL = '/api/jobs/events';
const CLOSED = 2;
const REOPEN_MS = 5000;

/** @type {EventSource|null} */
let source = null;
/** Every listener, by event, so a stream opened again gets them all. @type {Map<string, Set<Function>>} */
const listeners = new Map();

/**
 * @param {() => EventSource} open
 * @returns {EventSource}
 */
function connect(open) {
  const stream = open();
  for (const [event, handlers] of listeners) {
    for (const handler of handlers) stream.addEventListener(event, handler);
  }
  // The browser reconnects by itself after a network error, but gives up for good when a reconnect
  // is answered with anything but a stream: a proxy's 502 or Fredy's 503 page while it restarts.
  stream.onerror = () => {
    if (stream.readyState !== CLOSED) return;
    setTimeout(() => {
      if (source === stream) source = connect(open);
    }, REOPEN_MS);
  };
  return stream;
}

/**
 * Listen for one event type on the shared stream, opening it on first use.
 *
 * @param {string} event The SSE event name, e.g. `jobStatus`.
 * @param {(event: MessageEvent) => void} handler
 * @param {() => EventSource} [open] Opens the stream; replaced in tests.
 * @returns {() => void} Stops listening, and closes the stream once nobody listens any more.
 */
export function subscribeJobEvents(event, handler, open = () => new EventSource(URL)) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(handler);
  if (source == null) source = connect(open);
  else source.addEventListener(event, handler);

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const handlers = listeners.get(event);
    handlers.delete(handler);
    if (handlers.size === 0) listeners.delete(event);
    source?.removeEventListener(event, handler);
    if (listeners.size === 0 && source != null) {
      source.close();
      source = null;
    }
  };
}
