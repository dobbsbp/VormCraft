import { describe, expect, it } from 'vitest';
import { closestOnSegment, intersectSegments, pointInPolygon, type Vec2 } from '../src/core/math/polygon2d';
import { SpatialHash } from '../src/core/math/spatialHash';
import { TOL } from '../src/core/math/tolerance';
import { distance, type Vec3 } from '../src/core/math/vec3';

/** A repeatable random number source (so a failure can be run again). */
function random(seed: number): () => number {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

describe('SpatialHash finds what a plain search over every point finds', () => {
  for (const [name, origin] of [
    ['near the origin', 0],
    ['10 km out (cell numbers wrap round)', 1e7],
  ] as const) {
    it(name, () => {
      const rnd = random(7);
      const hash = new SpatialHash<number>();
      const points: Vec3[] = [];
      // Clustered points, many closer together than the tolerance, and some exactly on top.
      for (let i = 0; i < 4000; i++) {
        const base = i % 5 === 0 && points.length ? points[Math.floor(rnd() * points.length)] : null;
        const p: Vec3 = base
          ? [base[0] + (rnd() - 0.5) * TOL * 3, base[1] + (rnd() - 0.5) * TOL * 3, base[2] + (rnd() - 0.5) * TOL * 3]
          : [origin + rnd() * 0.5, origin + rnd() * 0.5, origin - rnd() * 0.5];
        points.push(p);
        hash.insert(p, i);
      }
      for (let k = 0; k < 2000; k++) {
        const near = points[Math.floor(rnd() * points.length)];
        const q: Vec3 = [near[0] + (rnd() - 0.5) * TOL * 4, near[1] + (rnd() - 0.5) * TOL * 4, near[2] + (rnd() - 0.5) * TOL * 4];
        const all = points.map((p, i) => [i, distance(p, q)] as const).filter(([, d]) => d <= TOL);
        expect(hash.findAll(q)).toEqual(all.map(([i]) => i));
        const closest = all.reduce((b, c) => (c[1] <= b[1] ? c : b), [undefined, TOL] as readonly [number | undefined, number]);
        expect(hash.find(q)).toBe(all.length ? closest[0] : undefined);
      }
    });
  }
});

describe('box shortcuts give the same answers as the full tests', () => {
  it('pointInPolygon and intersectSegments, on points near and on the sides', () => {
    const rnd = random(11);
    const ring = (cx: number, cy: number): Vec2[] => Array.from({ length: 9 }, (_, i) => [cx + Math.cos(i) * 40 * (0.6 + rnd()), cy + Math.sin(i) * 40 * (0.6 + rnd())] as Vec2);
    for (let r = 0; r < 200; r++) {
      const poly = ring(rnd() * 100, rnd() * 100);
      for (let k = 0; k < 50; k++) {
        // Half the points close to a side (within a few tolerances), the rest anywhere.
        const a = poly[k % poly.length];
        const b = poly[(k + 1) % poly.length];
        const t = rnd();
        const p: Vec2 = k % 2 ? [a[0] + (b[0] - a[0]) * t + (rnd() - 0.5) * TOL * 4, a[1] + (b[1] - a[1]) * t + (rnd() - 0.5) * TOL * 4] : [rnd() * 200 - 50, rnd() * 200 - 50];
        // The full test: within TOL of any side is the boundary.
        const onSide = poly.some((s, i) => closestOnSegment(p, s, poly[(i + 1) % poly.length]).dist <= TOL);
        const c = pointInPolygon(p, poly);
        if (onSide) expect(c).toBe('boundary');
        else expect(c).not.toBe('boundary');
      }
      for (let k = 0; k < 50; k++) {
        const a0 = poly[k % poly.length];
        const a1 = poly[(k + 3) % poly.length];
        // A segment ending within a few tolerances of the line, or anywhere.
        const b0: Vec2 = [a0[0] + (rnd() - 0.5) * TOL * 4, a0[1] + (rnd() - 0.5) * TOL * 4];
        const b1: Vec2 = k % 2 ? [rnd() * 200 - 50, rnd() * 200 - 50] : [b0[0] + 30, b0[1] - 20];
        const touches = closestOnSegment(b0, a0, a1).dist <= TOL || closestOnSegment(a0, b0, b1).dist <= TOL;
        if (touches) expect(intersectSegments(a0, a1, b0, b1).length).toBeGreaterThan(0);
        const far: Vec2[] = [[a0[0] + 500, a0[1]], [a0[0] + 600, a0[1] + 10]];
        expect(intersectSegments(a0, a1, far[0], far[1])).toEqual([]);
      }
    }
  });
});
