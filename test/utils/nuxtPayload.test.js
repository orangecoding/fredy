/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, expect, it } from 'vitest';
import { readNuxtPayload, unflattenNuxtPayload } from '../../lib/utils/nuxtPayload.js';

describe('utils/nuxtPayload', () => {
  it('resolves references by index', () => {
    // { name: "a", tags: ["x", "y"] }
    expect(unflattenNuxtPayload([{ name: 1, tags: 2 }, 'a', [3, 4], 'x', 'y'])).toEqual({
      name: 'a',
      tags: ['x', 'y'],
    });
  });

  it('sees through the Vue wrappers Nuxt adds', () => {
    // { state: reactive({ count: 1 }), ref: shallowRef("v") }
    const flat = [{ state: 1, ref: 4 }, ['Reactive', 2], { count: 3 }, 1, ['ShallowRef', 5], 'v'];
    expect(unflattenNuxtPayload(flat)).toEqual({ state: { count: 1 }, ref: 'v' });
  });

  it('reads Dates as their ISO string, Sets, Maps and prototype-less objects', () => {
    const flat = [
      { when: 1, set: 2, map: 4, bare: 7 },
      ['Date', '2026-11-29T00:00:00.000Z'],
      ['Set', 3],
      'only',
      ['Map', 5, 6],
      'key',
      'value',
      ['null', 'k', 6],
    ];
    expect(unflattenNuxtPayload(flat)).toEqual({
      when: '2026-11-29T00:00:00.000Z',
      set: ['only'],
      map: { key: 'value' },
      bare: { k: 'value' },
    });
  });

  it('keeps shared values shared and survives cycles', () => {
    // a = { self: a, child: b }, b = { parent: a }
    const result = unflattenNuxtPayload([{ self: 0, child: 1 }, { parent: 0 }]);
    expect(result.self).toBe(result);
    expect(result.child.parent).toBe(result);
  });

  // A tag Fredy has never seen is most likely a wrapper a later Nuxt added, not data.
  it('reads an unknown tag as a wrapper around its first index', () => {
    expect(unflattenNuxtPayload([{ a: 1 }, ['SomeFutureRef', 2], 'inner'])).toEqual({ a: 'inner' });
    expect(unflattenNuxtPayload([['Unknown', 5]])).toBeUndefined();
  });

  it('reads devalue’s special values', () => {
    expect(unflattenNuxtPayload([{ a: -1, b: -3, c: -4 }])).toEqual({ a: undefined, b: Number.NaN, c: Infinity });
  });

  it('reads the payload out of a page, and answers null for a page without one', () => {
    const html = `<html><script type="application/json" data-nuxt-data="nuxt-app" id="__NUXT_DATA__">[{"a":1},"b"]</script></html>`;
    expect(readNuxtPayload(html)).toEqual({ a: 'b' });
    expect(readNuxtPayload('<html></html>')).toBeNull();
    expect(readNuxtPayload('<script id="__NUXT_DATA__">not json</script>')).toBeNull();
    expect(readNuxtPayload(null)).toBeNull();
  });
});
