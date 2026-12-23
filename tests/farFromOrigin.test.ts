import { beforeAll, describe, expect, it } from 'vitest';
import { checkWatertight, initBooleanKernel, Model, type FaceId, type Vec3 } from '../src/core';
import { booleanInPlace } from '../src/core/boolean/manifold';

/**
 * Cuts and unions far from the origin, where float32 is only good to about 0.01 mm (100 m) or
 * 1 mm (10 km). Booleans run in double precision (Manifold's Mesh64), so thin walls survive and
 * every corner lands where the planes meet.
 */

beforeAll(async () => {
  await initBooleanKernel();
});

const QUADS = [
  [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]],
  [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
  [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
  [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]],
  [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]],
  [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]],
];
const NORMALS: Vec3[] = [[0, 0, -1], [0, 0, 1], [0, -1, 0], [0, 1, 0], [-1, 0, 0], [1, 0, 0]];

/** A loose box from corner `lo` to corner `hi`, with its own vertices. */
function box(m: Model, lo: Vec3, hi: Vec3): Set<FaceId> {
  const ids = new Map<string, number>();
  const faces = new Set<FaceId>();
  QUADS.forEach((quad, i) => {
    const ring = quad.map((c) => {
      const key = c.join();
      if (!ids.has(key)) ids.set(key, m.addVertex([c[0] ? hi[0] : lo[0], c[1] ? hi[1] : lo[1], c[2] ? hi[2] : lo[2]]));
      return ids.get(key)!;
    });
    faces.add(m.addFace(ring, [], { normal: NORMALS[i] }));
  });
  return faces;
}

const S = 1234.567;

describe('booleans far from the origin', () => {
  for (const offset of [1e5, 1e6, 1e7]) {
    const o = offset;
    const where = `${offset / 1000} m out`;

    for (const wall of [0.05, 0.002]) {
      it(`hollowing a box leaves a ${wall} mm wall, ${where}`, () => {
        const m = new Model();
        const target = box(m, [o, o, 0], [o + S, o + S, S]);
        const toolModel = new Model();
        const tool = box(toolModel, [o + wall, o + wall, wall], [o + S - wall, o + S - wall, S + 10]);
        const res = booleanInPlace(m, target, { model: toolModel, faces: tool }, 'subtract');
        expect(res.faces).toHaveLength(11);
        expect(checkWatertight(m, res.faces)).toMatchObject({ watertight: true, shells: 1 });
        // Every corner sits exactly on the box and tool planes.
        const xs = [o, o + wall, o + S - wall, o + S];
        const zs = [0, wall, S];
        for (const f of res.faces)
          for (const v of m.faceVertexLoops(f).flat()) {
            const [x, y, z] = m.pos(v);
            expect(Math.min(...xs.map((q) => Math.abs(q - x)))).toBeLessThan(1e-6);
            expect(Math.min(...xs.map((q) => Math.abs(q - y)))).toBeLessThan(1e-6);
            expect(Math.min(...zs.map((q) => Math.abs(q - z)))).toBeLessThan(1e-6);
          }
      });
    }

    it(`two boxes sharing a face join into one solid, ${where}`, () => {
      const m = new Model();
      const target = box(m, [o, o, 0], [o + S, o + S, S]);
      const toolModel = new Model();
      const tool = box(toolModel, [o + S, o + 100.1, 100.3], [o + 2 * S, o + 900.7, 700.9]);
      const res = booleanInPlace(m, target, { model: toolModel, faces: tool }, 'union');
      expect(res.faces).toHaveLength(11);
      expect(checkWatertight(m, res.faces)).toMatchObject({ watertight: true, shells: 1 });
    });
  }
});

describe('a boolean that fails part-way', () => {
  it('puts the solid back exactly as it was, whatever the error', () => {
    const m = new Model();
    const target = box(m, [0, 0, 0], [100, 100, 100]);
    const tool = new Model();
    const cutter = box(tool, [50, 50, 50], [150, 150, 150]);
    const before = { faces: [...m.faces.keys()].sort(), vertices: m.vertices.size, edges: [...m.edges()].length, rings: [...target].map((f) => m.faceVertexLoops(f)) };
    // The third new face fails, as an unexpected error inside the rebuild would.
    const addFace = m.addFace.bind(m);
    let calls = 0;
    m.addFace = (...args: Parameters<Model['addFace']>) => {
      if (++calls === 3) throw new Error('boom');
      return addFace(...args);
    };
    expect(() => booleanInPlace(m, target, { model: tool, faces: cutter }, 'subtract')).toThrow('boom');
    m.addFace = addFace;
    expect([...m.faces.keys()].sort()).toEqual(before.faces);
    expect(m.vertices.size).toBe(before.vertices);
    expect([...m.edges()].length).toBe(before.edges);
    expect([...target].map((f) => m.faceVertexLoops(f))).toEqual(before.rings);
    expect(checkWatertight(m, [...m.faces.keys()]).watertight).toBe(true);
    // And it still works afterwards.
    booleanInPlace(m, target, { model: tool, faces: cutter }, 'subtract');
    expect(checkWatertight(m, [...m.faces.keys()]).watertight).toBe(true);
  });
});
