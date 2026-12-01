/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * Reading the state a Nuxt 3/4 page embeds in `<script id="__NUXT_DATA__">`, for every provider whose
 * portal runs on Nuxt (Funda, Gratka).
 *
 * Nuxt serialises its payload with `devalue`: one flat JSON array in which every object, array and
 * string sits once, and every reference to it is its index in that array. Shared values and cycles
 * are what make the format worth having, and the same thing is what makes it unreadable to a plain
 * `JSON.parse` - a listing comes out as `{ address: 47, price: 52 }`.
 *
 * `devalue` itself is not a dependency of Fredy, and its `unflatten` would still need a reviver for
 * every Vue wrapper Nuxt adds (`Reactive`, `ShallowRef`, ...), so the few rules it takes are
 * written out here instead. Only plain data comes out, nothing is evaluated:
 *
 * - a `Date` stays the ISO string it was sent as, so a provider parses it like any other date field
 * - a `Set` becomes an array, a `Map` and a prototype-less `null` object become plain objects
 * - any other tag (`Reactive`, `ShallowRef`, `NuxtError`, and whatever wrapper a later Nuxt adds)
 *   is read as a wrapper around the value at its first index
 */

/** devalue's encodings for values JSON cannot hold, stored as negative "indices". */
const SPECIAL_VALUES = {
  [-1]: undefined,
  [-2]: undefined,
  [-3]: Number.NaN,
  [-4]: Number.POSITIVE_INFINITY,
  [-5]: Number.NEGATIVE_INFINITY,
  [-6]: -0,
};

/**
 * Rebuild the value a devalue-flattened array encodes.
 *
 * @param {unknown[]} flat The parsed `__NUXT_DATA__` array.
 * @returns {any} The payload, with every reference resolved. Undefined for anything not an array.
 */
export function unflattenNuxtPayload(flat) {
  if (!Array.isArray(flat) || flat.length === 0) {
    return undefined;
  }
  /** @type {Map<number, any>} */
  const resolved = new Map();

  /**
   * @param {unknown} index
   * @returns {any}
   */
  const hydrate = (index) => {
    if (typeof index !== 'number') return undefined;
    if (index < 0) return SPECIAL_VALUES[index];
    if (resolved.has(index)) return resolved.get(index);

    const value = flat[index];
    if (value === null || typeof value !== 'object') {
      resolved.set(index, value);
      return value;
    }

    if (Array.isArray(value)) {
      if (typeof value[0] === 'string') {
        const [tag, ...rest] = value;
        if (tag === 'Date') {
          resolved.set(index, rest[0]);
          return rest[0];
        }
        if (tag === 'Set') {
          const items = [];
          resolved.set(index, items);
          for (const item of rest) items.push(hydrate(item));
          return items;
        }
        if (tag === 'Map' || tag === 'null') {
          // A Map becomes a plain object, which is all a reader of the payload needs; `null` is an
          // object created without a prototype, spelled as alternating keys and value indices.
          const object = {};
          resolved.set(index, object);
          for (let i = 0; i + 1 < rest.length; i += 2) {
            const key = tag === 'Map' ? hydrate(rest[i]) : rest[i];
            object[String(key)] = hydrate(rest[i + 1]);
          }
          return object;
        }
        // A wrapper. Marked before it is resolved, so a wrapper that points at itself ends as
        // undefined rather than recursing.
        resolved.set(index, undefined);
        const inner = hydrate(rest[0]);
        resolved.set(index, inner);
        return inner;
      }
      const items = [];
      resolved.set(index, items);
      for (const item of value) items.push(hydrate(item));
      return items;
    }

    const object = {};
    resolved.set(index, object);
    for (const [key, item] of Object.entries(value)) {
      object[key] = hydrate(item);
    }
    return object;
  };

  return hydrate(0);
}

/** The `<script id="__NUXT_DATA__">` element of a page, captured whole and by its content. */
const NUXT_DATA_SCRIPT = /<script[^>]*\bid="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/;

/**
 * The `__NUXT_DATA__` script element of a page, as it stands in the markup. For a fixture recorder
 * that keeps a page down to what the payload reader needs.
 *
 * @param {string|null|undefined} html
 * @returns {string|null}
 */
export function nuxtPayloadScript(html) {
  return typeof html === 'string' ? (html.match(NUXT_DATA_SCRIPT)?.[0] ?? null) : null;
}

/**
 * The payload a Nuxt page embeds, read out of its HTML.
 *
 * @param {string|null|undefined} html The page source.
 * @returns {any|null} The decoded payload, or null when the page carries none or it cannot be read.
 */
export function readNuxtPayload(html) {
  if (typeof html !== 'string') return null;
  const match = html.match(NUXT_DATA_SCRIPT);
  if (match == null) return null;
  try {
    return unflattenNuxtPayload(JSON.parse(match[1])) ?? null;
  } catch {
    return null;
  }
}
