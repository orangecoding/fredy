/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

import { describe, it, expect } from 'vitest';
import { DOT_SPACING, PULL_RADIUS, buildDotField, dotAlpha, pullTowards } from '../../ui/src/views/login/dotField.js';

/**
 * A repeatable stand-in for Math.random.
 *
 * @param {number} seed
 * @returns {() => number}
 */
function seeded(seed) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

describe('login dot field', () => {
  it('keeps only dots inside the ellipse, on the grid, brightest in the middle', () => {
    const dots = buildDotField(1440, 900, seeded(1));
    expect(dots.length).toBeGreaterThan(1000);
    for (const dot of dots) {
      expect(dot.falloff).toBeGreaterThanOrEqual(0.02);
      expect(dot.falloff).toBeLessThanOrEqual(1);
      expect(dot.x).toBeGreaterThanOrEqual(0);
      expect(dot.x).toBeLessThanOrEqual(1440);
      expect(dot.y).toBeGreaterThanOrEqual(0);
      expect(dot.y).toBeLessThanOrEqual(900);
    }
    const xs = [...new Set(dots.map((d) => d.x))].sort((a, b) => a - b);
    expect(xs[1] - xs[0]).toBeCloseTo(DOT_SPACING, 9);

    const centre = dots.reduce((best, d) => (d.falloff > best.falloff ? d : best));
    expect(Math.abs(centre.x - 720)).toBeLessThan(DOT_SPACING);
    expect(Math.abs(centre.y - 405)).toBeLessThan(DOT_SPACING);
    // Barely anything in the corners, which the vignette darkens anyway.
    const corner = dots.filter((d) => d.x < 60 && d.y < 60);
    expect(corner.every((d) => d.falloff < 0.1)).toBe(true);
  });

  it('lights up only some dots, and only briefly', () => {
    const dots = buildDotField(1440, 900, seeded(2));
    const share = dots.filter((d) => d.amp > 0).length / dots.length;
    expect(share).toBeGreaterThan(0.1);
    expect(share).toBeLessThan(0.3);

    const dot = { falloff: 1, base: 0.1, amp: 0.4, speed: 1, phase: 0 };
    expect(dotAlpha(dot, Math.PI / 2)).toBeCloseTo(0.5, 9);
    expect(dotAlpha(dot, (3 * Math.PI) / 2)).toBeCloseTo(0.1, 9);
    // Cubing the wave keeps a dot near its resting glow for most of the cycle.
    expect(dotAlpha(dot, Math.PI / 6)).toBeLessThan(0.16);
    expect(dotAlpha({ ...dot, falloff: 0.5 }, Math.PI / 2)).toBeCloseTo(0.25, 9);
  });

  it('pulls nearby dots towards the pointer without passing it', () => {
    const dot = { x: 100, y: 100, falloff: 1, base: 0.1, amp: 0, speed: 1, phase: 0 };

    expect(pullTowards(dot, null, 1)).toEqual({ x: 100, y: 100, boost: 0 });
    expect(pullTowards(dot, { x: 160, y: 100 }, 0)).toEqual({ x: 100, y: 100, boost: 0 });
    expect(pullTowards(dot, { x: 100 + PULL_RADIUS, y: 100 }, 1)).toEqual({ x: 100, y: 100, boost: 0 });

    const near = pullTowards(dot, { x: 160, y: 100 }, 1);
    expect(near.x).toBeGreaterThan(100);
    expect(near.x).toBeLessThan(112);
    expect(near.y).toBe(100);
    expect(near.boost).toBeGreaterThan(0);

    // Further away, the pull and the glow are weaker.
    const far = pullTowards(dot, { x: 260, y: 100 }, 1);
    expect(far.x - 100).toBeLessThan(near.x - 100);
    expect(far.boost).toBeLessThan(near.boost);

    // Right next to the pointer a dot stops halfway instead of overshooting.
    expect(pullTowards(dot, { x: 104, y: 100 }, 1).x).toBeCloseTo(102, 9);

    // Half strength, half the pull, while the effect eases in or out.
    const half = pullTowards(dot, { x: 160, y: 100 }, 0.5);
    expect(half.x - 100).toBeCloseTo((near.x - 100) / 2, 9);
  });
});
