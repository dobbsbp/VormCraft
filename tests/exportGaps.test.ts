import { describe, expect, it, vi } from 'vitest';
import { drawCircle, GROUND_PLANE, Model, pushPull } from '../src/core';
import { exportStl } from '../src/io/export';
import { openMeshEdges, tessellate } from '../src/io/tessellate';

// A finer tessellation that leaves a gap, as a curve divided differently on its two sides would.
// (VormCraft's own re-division shares every edge; this stands in for a case it gets wrong.)
vi.mock('../src/io/tessellate', async (original) => {
  const real = await original<typeof import('../src/io/tessellate')>();
  return {
    ...real,
    tessellate: (...args: Parameters<typeof real.tessellate>) => {
      const mesh = real.tessellate(...args);
      return args[2]?.maxDeviation === undefined ? mesh : { ...mesh, triangles: mesh.triangles.slice(3) };
    },
  };
});

function cylinder(): Model {
  const m = new Model();
  const disc = drawCircle(m, GROUND_PLANE, [0, 0, 0], 20, 24).inner!;
  pushPull(m, disc, m.face(disc).normal[2] > 0 ? 30 : -30);
  return m;
}

describe('STL export: re-divided curves that would leave gaps', () => {
  it('keeps the drawn detail for that part, so the file is still closed, and says so', () => {
    const m = cylinder();
    const plain = tessellate(m, m.faces.keys());
    const { data, triangles, keptDetail } = exportStl(m, { maxDeviation: 0.01 });
    expect(keptDetail).toBe(1);
    expect(triangles).toBe(plain.triangles.length / 3);
    expect(data.byteLength).toBe(84 + triangles * 50);
  });

  it('without re-dividing nothing is kept back', () => {
    const m = cylinder();
    expect(exportStl(m).keptDetail).toBe(0);
    expect(openMeshEdges(tessellate(m, m.faces.keys()))).toBe(0);
  });
});
