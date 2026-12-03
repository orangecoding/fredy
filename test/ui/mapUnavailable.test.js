/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

/**
 * Issue 557: a browser without WebGL2 (Firefox with WebGL switched off, or with fingerprinting
 * resistance) made the MapLibre constructor throw. Nothing caught it, so React unmounted the whole
 * app and the job form went blank the moment its filter section was opened.
 *
 * MapLibre itself is stubbed: the real constructor needs a DOM and a GPU, and all this has to
 * prove is what `createMap` does with what the constructor throws.
 */
const stub = vi.hoisted(() => ({ throws: null }));

vi.mock('maplibre-gl', () => ({
  setWorkerUrl: () => {},
  Map: class {
    constructor(options) {
      if (stub.throws) throw stub.throws;
      this.options = options;
    }
  },
}));
vi.mock('maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url', () => ({ default: 'maplibre-gl-worker.mjs' }));

const { createMap } = await import('../../ui/src/components/map/maplibre.js');

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Shaped like MapLibre's own: an `Error` whose name is the only stable thing about it. */
function gpuInitializationError() {
  const error = new Error('WebGL2 is required to display this map.');
  error.name = 'GPUInitializationError';
  return error;
}

describe('createMap', () => {
  beforeEach(() => {
    stub.throws = null;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('hands back the map where the browser can draw one', () => {
    const map = createMap({ zoom: 4 });
    expect(map.options).toEqual({ zoom: 4 });
  });

  it('answers null instead of throwing when there is no WebGL2', () => {
    stub.throws = gpuInitializationError();
    expect(createMap({})).toBeNull();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('WebGL2'), stub.throws);
  });

  it('still throws anything else, so a real bug is not shown as a missing GPU', () => {
    stub.throws = new TypeError('container is not an element');
    expect(() => createMap({})).toThrow(TypeError);
  });

  it('matches the error the installed MapLibre actually throws', () => {
    // The class is not exported, so its name is the only thing to branch on. Read off the bundle
    // so an upgrade that renames it fails here instead of bringing the blank page back.
    const bundle = fs.readFileSync(path.join(root, 'node_modules/maplibre-gl/dist/maplibre-gl.mjs'), 'utf-8');
    expect(bundle).toMatch(/\.name\s*=\s*[`'"]GPUInitializationError[`'"]/);
  });

  it('is the only way the app builds a map', () => {
    const mapJsx = fs.readFileSync(path.join(root, 'ui/src/components/map/Map.jsx'), 'utf-8');
    expect(mapJsx).toContain('createMap(');
    expect(mapJsx).not.toContain('new maplibregl.Map(');
  });
});
