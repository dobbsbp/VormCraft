import { describe, expect, it } from 'vitest';
import { faceArea, findFaceAt, solidReport, type Model } from '../src/core';
import type { Vec3 } from '../src/core/math/vec3';
import { ev, harness, use } from './helpers/tools';

type H = ReturnType<typeof harness>;

/** Two clicks with a tool (Rectangle: corners; Circle / Polygon: centre, then a point on the rim). */
function two(h: H, tool: 'rectangle' | 'circle' | 'polygon', a: Vec3, b: Vec3, shift = false): void {
  const t = use(h.controller, tool);
  t.pointerDown(ev(h.doc, a, { shift }));
  t.pointerMove(ev(h.doc, b, { shift }));
  t.pointerDown(ev(h.doc, b, { shift }));
  if (tool !== 'rectangle') h.controller.enter?.();
}

const areas = (m: Model) => [...m.faces.keys()].map((f) => Math.round(faceArea(m, f))).sort((x, y) => x - y);
const upward = (m: Model) => [...m.faces.keys()].every((f) => m.face(f).normal[2] > 0.999);

/** Rectangle 1: 0,0 to 100,100 on the ground. */
function withSquare(): H {
  const h = harness();
  two(h, 'rectangle', [0, 0, 0], [100, 100, 0]);
  expect(h.model.faces.size).toBe(1);
  return h;
}

describe('shapes are drawn through other shapes in their plane', () => {
  it('a rectangle started beside another one crosses it: three faces', () => {
    const h = withSquare();
    two(h, 'rectangle', [150, 50, 0], [50, 150, 0]);
    expect(areas(h.model)).toEqual([2500, 7500, 7500]);
    expect(upward(h.model)).toBe(true);
  });

  it('a rectangle started inside another one runs on past its edge', () => {
    const h = withSquare();
    two(h, 'rectangle', [50, 50, 0], [150, 150, 0]);
    expect(areas(h.model)).toEqual([2500, 7500, 7500]);
    expect(upward(h.model)).toBe(true);
  });

  it('a rectangle right across the middle splits it in three, with the two ends', () => {
    const h = withSquare();
    two(h, 'rectangle', [-20, 40, 0], [120, 60, 0]);
    expect(areas(h.model)).toEqual([400, 400, 2000, 4000, 4000]);
  });

  it('a rectangle around the first one leaves it as an island', () => {
    const h = withSquare();
    two(h, 'rectangle', [-20, -20, 0], [120, 120, 0]);
    expect(areas(h.model)).toEqual([9600, 10000]);
  });

  it('a rectangle inside the first one makes a hole in it, as before', () => {
    const h = withSquare();
    two(h, 'rectangle', [20, 20, 0], [50, 50, 0]);
    expect(areas(h.model)).toEqual([900, 9100]);
  });

  it('a rectangle beside it, sharing an edge, joins it there', () => {
    const h = withSquare();
    two(h, 'rectangle', [100, 0, 0], [200, 100, 0]);
    expect(areas(h.model)).toEqual([10000, 10000]);
    expect(h.model.vertices.size).toBe(6);
  });

  it('a rectangle right over the first one changes nothing', () => {
    const h = withSquare();
    two(h, 'rectangle', [0, 0, 0], [100, 100, 0]);
    expect(areas(h.model)).toEqual([10000]);
  });

  it('a circle crossing a corner: three faces, and its edges stay a true circle', () => {
    const h = withSquare();
    two(h, 'circle', [100, 100, 0], [140, 100, 0]);
    expect(h.model.faces.size).toBe(3);
    const outside = findFaceAt(h.model, [130, 110, 0])!;
    const he = h.model.face(outside);
    void he;
    const curved = [...h.model.halfEdges.values()].filter((x) => x.curve !== null).length;
    expect(curved).toBeGreaterThan(20);
    expect(upward(h.model)).toBe(true);
  });

  it('a polygon crossing the edge splits it too', () => {
    const h = withSquare();
    two(h, 'polygon', [100, 50, 0], [130, 50, 0]);
    expect(h.model.faces.size).toBe(3);
  });

  it('nothing else in the plane: one face, as before', () => {
    const h = withSquare();
    two(h, 'rectangle', [300, 0, 0], [400, 100, 0]);
    expect(areas(h.model)).toEqual([10000, 10000]);
  });
});

describe('Shift keeps a shape on the face it starts on, or apart from it (as before)', () => {
  it('started inside: clipped to the first rectangle', () => {
    const h = withSquare();
    two(h, 'rectangle', [50, 50, 0], [150, 150, 0], true);
    expect(areas(h.model)).toEqual([2500, 7500]);
  });

  it('started beside it: a face of its own lying over the first one', () => {
    const h = withSquare();
    two(h, 'rectangle', [150, 50, 0], [50, 150, 0], true);
    expect(areas(h.model)).toEqual([10000, 10000]);
  });

  it('typing a new size afterwards keeps the Shift choice', () => {
    const h = withSquare();
    two(h, 'rectangle', [50, 50, 0], [150, 150, 0], true);
    h.controller.typed('60,60');
    expect(areas(h.model)).toEqual([2500, 7500]);
  });

  it('circle with Shift: clipped to the face it starts on', () => {
    const h = withSquare();
    two(h, 'circle', [80, 80, 0], [130, 80, 0], true);
    expect(h.model.faces.size).toBe(2);
  });
});

describe('solids', () => {
  /** A 100 mm box standing on the ground. */
  function withBox(): H {
    const h = withSquare();
    const pp = use(h.controller, 'pushpull');
    const f = [...h.model.faces.keys()][0];
    pp.pointerDown(ev(h.doc, [50, 50, 0], { face: f }));
    h.controller.typed('100');
    expect(solidReport(h.model).solids).toBe(1);
    return h;
  }

  it('a rectangle on the ground across a box standing there does not cut its underside', () => {
    const h = withBox();
    const before = h.model.faces.size;
    two(h, 'rectangle', [150, 50, 0], [50, 150, 0]);
    expect(h.model.faces.size).toBe(before + 1);
    expect(solidReport(h.model).solids).toBe(1);
    expect(solidReport(h.model).open).toBe(0);
  });

  it('a rectangle on top of a box running past its edge stays on the top (no flap off the edge)', () => {
    const h = withBox();
    const top = findFaceAt(h.model, [50, 50, 100])!;
    const t = use(h.controller, 'rectangle');
    t.pointerDown(ev(h.doc, [50, 50, 100], { face: top }));
    t.pointerMove(ev(h.doc, [150, 150, 100], { face: null }));
    t.pointerDown(ev(h.doc, [150, 150, 100], { face: null }));
    const r = solidReport(h.model);
    expect(r.solids).toBe(1);
    expect(r.open).toBe(0);
    expect(h.model.faces.size).toBe(7);
    expect([...h.model.vertices.keys()].every((v) => h.model.pos(v)[0] <= 100 + 1e-6 && h.model.pos(v)[1] <= 100 + 1e-6)).toBe(true);
  });

  it('two rectangles crossing on top of a box are drawn through each other there', () => {
    const h = withBox();
    const top = () => findFaceAt(h.model, [5, 5, 100])!;
    const draw = (a: Vec3, b: Vec3) => {
      const t = use(h.controller, 'rectangle');
      t.pointerDown(ev(h.doc, a, { face: findFaceAt(h.model, a) ?? top() }));
      t.pointerMove(ev(h.doc, b));
      t.pointerDown(ev(h.doc, b));
    };
    draw([10, 10, 100], [60, 60, 100]);
    draw([40, 40, 100], [90, 90, 100]);
    const flat = [...h.model.faces.keys()].filter((f) => h.model.face(f).normal[2] > 0.999).map((f) => Math.round(faceArea(h.model, f))).sort((x, y) => x - y);
    expect(flat).toEqual([400, 2100, 2100, 5400]);
    expect(solidReport(h.model).solids).toBe(1);
  });
});
