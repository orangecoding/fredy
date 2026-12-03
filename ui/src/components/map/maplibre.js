/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import * as maplibre from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';

/**
 * Central maplibre-gl entry point for the whole UI.
 *
 * maplibre-gl v6 is ESM-only and no longer ships a default export, so consumers must not
 * `import maplibregl from 'maplibre-gl'` anymore (that binding is `undefined`).
 *
 * It also spawns its web worker from a URL derived at runtime via
 * `new URL('./maplibre-gl-worker.mjs', import.meta.url)`. That sibling file is never emitted
 * by our build: in dev Vite pre-bundles the dependency into `node_modules/.vite/deps/`, and in
 * the production build rollup inlines `maplibre-gl.mjs` into a hashed chunk. In both cases the
 * runtime URL resolves to a path that does not exist, the worker fails to start, and the map
 * silently never finishes loading its style (black canvas, no `load` event).
 *
 * Importing the worker through Vite's `?worker&url` makes it a real, self-contained build
 * artifact (its `maplibre-gl-shared.mjs` import is bundled in) and we point maplibre at it.
 *
 * @type {typeof import('maplibre-gl')}
 */
const maplibregl = maplibre;

maplibregl.setWorkerUrl(maplibreWorkerUrl);

/**
 * Builds a map, or answers `null` where the browser cannot draw one.
 *
 * MapLibre needs WebGL2, and its constructor throws a `GPUInitializationError` where there is none:
 * an old browser, or Firefox with WebGL switched off or hidden by fingerprinting resistance. The
 * constructor runs inside a React effect and nothing above it catches, so that one throw used to
 * unmount the whole app and leave a blank page (issue 557) where only the map was missing.
 *
 * Matched by name because MapLibre does not export the class. Anything else is a bug of ours and
 * is thrown on, so it is not dressed up as a missing GPU.
 *
 * @param {import('maplibre-gl').MapOptions} options
 * @returns {import('maplibre-gl').Map|null}
 */
export function createMap(options) {
  try {
    return new maplibregl.Map(options);
  } catch (error) {
    if (error?.name !== 'GPUInitializationError') throw error;
    console.warn('Map unavailable, this browser offers no WebGL2:', error);
    return null;
  }
}

export default maplibregl;
