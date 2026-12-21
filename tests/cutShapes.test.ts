import { beforeAll, describe, expect, it } from 'vitest';
import { checkWatertight, cutSolids, drawCircle, GROUND_PLANE, initBooleanKernel, Model, pushPull, shapesOf, volume, type FaceId, type Vec3 } from '../src/core';
import { ev, harness, use } from './helpers/tools';

beforeAll(async () => {
  await initBooleanKernel();
});

/** A loose box (its own vertices, not joined to anything). Returns its faces. */
function box(m: Model, x: number, y: number, z: number, w: number, d: number, h: number): FaceId[] {
  const pts: Vec3[] = [
    [x, y, z],
    [x + w, y, z],
    [x + w, y + d, z],
    [x, y + d, z],
  ];
  const base = m.addFace(
    pts.map((p) => m.addVertex(p)),
    [],
    { normal: [0, 0, 1] },
  );
  pushPull(m, base, h);
  return [...m.connectedFaces(base)];
}

function expectSolid(m: Model) {
  m.validate();
  const r = checkWatertight(m);
  expect(r.openEdges).toEqual([]);
  expect(r.watertight).toBe(true);
}

const BOX = 100 * 100 * 50;
const OVERLAP = 50 * 50 * 30; // box(0,0,0,100,100,50) and box(50,50,20,100,100,50)

describe('cutSolids', () => {
  it('subtract cuts the overlap out of the first box and leaves the second untouched', () => {
    const a = new Model();
    box(a, 0, 0, 0, 100, 100, 50);
    const b = new Model();
    box(b, 50, 50, 20, 100, 100, 50);
    const faces = cutSolids(a, b, 'subtract');
    expectSolid(a);
    expect(faces.length).toBe(a.faces.size);
    expect(volume(a)).toBeCloseTo(BOX - OVERLAP);
    expect(volume(b)).toBeCloseTo(BOX);
  });

  it('intersect keeps only the space both boxes fill', () => {
    const a = new Model();
    box(a, 0, 0, 0, 100, 100, 50);
    const b = new Model();
    box(b, 50, 50, 20, 100, 100, 50);
    cutSolids(a, b, 'intersect');
    expectSolid(a);
    expect(volume(a)).toBeCloseTo(OVERLAP);
    expect(a.faces.size).toBe(6); // a plain box: level pieces merged back into whole faces
  });

  it('a cylinder subtracted through a box leaves a round hole with true circle edges', () => {
    const a = new Model();
    box(a, 0, 0, 0, 100, 100, 20);
    const b = new Model();
    const disc = drawCircle(b, GROUND_PLANE, [50, 50, -10], 20, 24).inner!;
    pushPull(b, disc, 40);
    const cyl = volume(b);
    cutSolids(a, b, 'subtract');
    expectSolid(a);
    expect(volume(a)).toBeCloseTo(100 * 100 * 20 - (cyl * 20) / 40);
    const curved = [...a.halfEdges.values()].filter((h) => h.curve !== null);
    expect(curved.length).toBeGreaterThan(0);
  });

  it('a thin wall far from the origin stays exact (double precision)', () => {
    const X = 1_000_000;
    const a = new Model();
    box(a, X, X, 0, 100, 100, 100);
    const b = new Model();
    box(b, X + 0.5, X + 0.5, 0.5, 99, 99, 200);
    cutSolids(a, b, 'subtract');
    expectSolid(a);
    expect(volume(a)).toBeCloseTo(100 * 100 * 100 - 99 * 99 * 99.5, 3);
  });

  it('refuses shapes that do not overlap, or a cut that would leave nothing', () => {
    const a = new Model();
    box(a, 0, 0, 0, 100, 100, 50);
    const apart = new Model();
    box(apart, 200, 0, 0, 100, 100, 50);
    expect(() => cutSolids(a, apart, 'subtract')).toThrow(/do not overlap/);
    expect(() => cutSolids(a, apart, 'intersect')).toThrow(/do not overlap/);
    const touching = new Model();
    box(touching, 100, 0, 0, 100, 100, 50);
    expect(() => cutSolids(a, touching, 'subtract')).toThrow(/do not overlap/);
    const bigger = new Model();
    box(bigger, -10, -10, -10, 200, 200, 200);
    expect(() => cutSolids(a, bigger, 'subtract')).toThrow(/nothing would be left/);
    expect(volume(a)).toBeCloseTo(BOX); // left as it was
  });

  it('refuses a shape that is not a closed solid', () => {
    const a = new Model();
    box(a, 0, 0, 0, 100, 100, 50);
    const flat = new Model();
    const ring = ([[10, 10, 10], [60, 10, 10], [60, 60, 10], [10, 60, 10]] as Vec3[]).map((p) => flat.addVertex(p));
    flat.addFace(ring, [], { normal: [0, 0, 1] });
    expect(() => cutSolids(a, flat, 'subtract')).toThrow(/not a closed solid/);
  });
});

describe('Subtract tool (Shapes menu)', () => {
  it('click the shape to keep, then the shape to cut away; undo brings both back', () => {
    const h = harness();
    const a = box(h.model, 0, 0, 0, 100, 100, 50);
    const b = box(h.model, 50, 50, 20, 100, 100, 50);
    const tool = use(h.controller, 'subtract');
    expect(tool.hint()).toMatch(/shape to keep/);
    tool.pointerDown(ev(h.doc, [10, 10, 50], { face: a[0] }));
    expect(tool.preview().faces?.length).toBe(a.length);
    expect(tool.hint()).toMatch(/cut away/);
    tool.pointerDown(ev(h.doc, [140, 140, 70], { face: b[0] }));
    expect(h.controller.error).toBeNull();
    expectSolid(h.model);
    expect(volume(h.model)).toBeCloseTo(BOX - OVERLAP);
    expect(shapesOf(h.model, h.model.faces.keys()).solids).toHaveLength(1);
    expect(h.controller.selection.faces.size).toBe(h.model.faces.size);
    expect(tool.hint()).toMatch(/shape to keep/); // ready for the next cut
    h.controller.undo();
    expect(shapesOf(h.doc.model, h.doc.model.faces.keys()).solids).toHaveLength(2);
    expect(volume(h.doc.model)).toBeCloseTo(BOX * 2);
  });

  it('with two shapes selected, one click on the shape to keep cuts the other away', () => {
    for (const keepSecond of [false, true]) {
      const h = harness();
      const a = box(h.model, 0, 0, 0, 100, 100, 50);
      const b = box(h.model, 50, 50, 20, 100, 100, 50);
      h.controller.selection.set([a[0], b[0]], []);
      const tool = use(h.controller, 'subtract');
      expect(tool.hint()).toMatch(/2 shapes are selected. Click the one to keep/);
      if (keepSecond) tool.pointerDown(ev(h.doc, [140, 140, 70], { face: b[1] }));
      else tool.pointerDown(ev(h.doc, [10, 10, 50], { face: a[1] }));
      expect(h.controller.error).toBeNull();
      expectSolid(h.model);
      expect(shapesOf(h.model, h.model.faces.keys()).solids).toHaveLength(1);
      expect(volume(h.model)).toBeCloseTo(BOX - OVERLAP); // same sizes, so the same volume kept either way
      // The kept box is the one clicked: its far corner is still there.
      const far: Vec3 = keepSecond ? [150, 150, 70] : [0, 0, 0];
      expect([...h.model.vertices.values()].some((v) => Math.hypot(v.pos[0] - far[0], v.pos[1] - far[1], v.pos[2] - far[2]) < 1e-6)).toBe(true);
    }
  });

  it('with three shapes selected, the clicked one keeps and both others are cut away', () => {
    const h = harness();
    const a = box(h.model, 0, 0, 0, 100, 100, 50);
    const b = box(h.model, 50, 50, 20, 100, 100, 50);
    const c = box(h.model, -50, -50, -20, 100, 100, 50);
    h.controller.selection.set([a[0], b[0], c[0]], []);
    const tool = use(h.controller, 'subtract');
    expect(tool.hint()).toMatch(/3 shapes are selected/);
    tool.pointerDown(ev(h.doc, [10, 10, 50], { face: a[0] }));
    expect(h.controller.error).toBeNull();
    expectSolid(h.model);
    expect(volume(h.model)).toBeCloseTo(BOX - OVERLAP - 50 * 50 * 30);
  });

  it('with shapes selected, clicking a shape that is not selected starts the two-click way', () => {
    const h = harness();
    const a = box(h.model, 0, 0, 0, 100, 100, 50);
    const b = box(h.model, 50, 50, 20, 100, 100, 50);
    const c = box(h.model, 500, 0, 0, 100, 100, 50);
    h.controller.selection.set([a[0], c[0]], []);
    const tool = use(h.controller, 'subtract');
    tool.pointerDown(ev(h.doc, [140, 140, 70], { face: b[0] }));
    expect(h.model.faces.size).toBe(18); // nothing cut yet
    expect(tool.hint()).toMatch(/cut away/);
    tool.pointerDown(ev(h.doc, [10, 10, 50], { face: a[0] }));
    expect(h.controller.error).toBeNull();
    expect(volume(h.model)).toBeCloseTo(BOX - OVERLAP + BOX); // b cut by a, c untouched
  });

  it('clicking the same shape twice, or empty space, says so and keeps the first pick', () => {
    const h = harness();
    const a = box(h.model, 0, 0, 0, 100, 100, 50);
    box(h.model, 50, 50, 20, 100, 100, 50);
    const tool = use(h.controller, 'subtract');
    tool.pointerDown(ev(h.doc, [10, 10, 50], { face: a[0] }));
    tool.pointerDown(ev(h.doc, [10, 10, 50], { face: a[1] }));
    expect(tool.notice?.()).toMatch(/shape to keep/);
    tool.pointerDown(ev(h.doc, [500, 500, 0], { face: null }));
    expect(tool.notice?.()).toMatch(/closed solid or a group/);
    expect(tool.hint()).toMatch(/cut away/);
    expect(h.model.faces.size).toBe(12);
  });

  it('cutting shapes that do not overlap reports why and changes nothing', () => {
    const h = harness();
    const a = box(h.model, 0, 0, 0, 100, 100, 50);
    const b = box(h.model, 300, 0, 0, 100, 100, 50);
    const tool = use(h.controller, 'subtract');
    tool.pointerDown(ev(h.doc, [10, 10, 50], { face: a[0] }));
    tool.pointerDown(ev(h.doc, [310, 10, 50], { face: b[0] }));
    expect(h.controller.error).toMatch(/do not overlap/);
    expect(h.model.faces.size).toBe(12);
    expect(volume(h.model)).toBeCloseTo(BOX * 2);
  });

  it('a group cut by a group stays a group with its name, tag and paint; the cutter group goes', () => {
    const h = harness();
    const m1 = new Model();
    box(m1, 0, 0, 0, 100, 100, 50);
    const m2 = new Model();
    box(m2, 50, 50, 20, 100, 100, 50);
    const g1 = h.doc.groups.add(m1, null, { name: 'Block', material: 'oak' });
    const g2 = h.doc.groups.add(m2, null, { name: 'Cutter' });
    const tool = use(h.controller, 'subtract');
    tool.pointerDown(ev(h.doc, [10, 10, 50], { face: null, group: g1 }));
    tool.pointerDown(ev(h.doc, [140, 140, 70], { face: null, group: g2 }));
    expect(h.controller.error).toBeNull();
    const top = h.doc.groups.children(null);
    expect(top).toHaveLength(1);
    expect(top[0].name).toBe('Block');
    expect(top[0].material).toBe('oak');
    expect([...h.controller.selection.groups]).toEqual([top[0].id]);
    expectSolid(top[0].model);
    expect(volume(top[0].model)).toBeCloseTo(BOX - OVERLAP);
  });

  it('a loose solid can be cut by a group (and the other way round)', () => {
    const h = harness();
    const a = box(h.model, 0, 0, 0, 100, 100, 50);
    const m2 = new Model();
    box(m2, 50, 50, 20, 100, 100, 50);
    const g = h.doc.groups.add(m2, null);
    const tool = use(h.controller, 'subtract');
    tool.pointerDown(ev(h.doc, [10, 10, 50], { face: a[0] }));
    tool.pointerDown(ev(h.doc, [140, 140, 70], { face: null, group: g }));
    expect(h.controller.error).toBeNull();
    expect(h.doc.groups.items.size).toBe(0);
    expectSolid(h.model);
    expect(volume(h.model)).toBeCloseTo(BOX - OVERLAP);
  });
});

describe('Intersect (Shapes menu)', () => {
  it('keeps only the space the selected solids all fill', () => {
    const h = harness();
    const a = box(h.model, 0, 0, 0, 100, 100, 50);
    const b = box(h.model, 50, 50, 20, 100, 100, 50);
    const c = box(h.model, 0, 60, 0, 100, 100, 100);
    h.controller.selection.set([a[0], b[0], c[0]], []);
    h.controller.intersectSelection();
    expect(h.controller.error).toBeNull();
    expectSolid(h.model);
    expect(volume(h.model)).toBeCloseTo(50 * 40 * 30);
    expect(h.controller.selection.faces.size).toBe(h.model.faces.size);
  });

  it('works on groups: the result is a group named after the first', () => {
    const h = harness();
    const m1 = new Model();
    box(m1, 0, 0, 0, 100, 100, 50);
    const m2 = new Model();
    box(m2, 50, 50, 20, 100, 100, 50);
    const g1 = h.doc.groups.add(m1, null, { name: 'First' });
    const g2 = h.doc.groups.add(m2, null);
    h.controller.selection.set([], [], [], [g1, g2]);
    h.controller.intersectSelection();
    expect(h.controller.error).toBeNull();
    const top = h.doc.groups.children(null);
    expect(top.map((g) => g.name)).toEqual(['First']);
    expect(volume(top[0].model)).toBeCloseTo(OVERLAP);
  });

  it('asks for two or more solids, and refuses flat faces', () => {
    const h = harness();
    const a = box(h.model, 0, 0, 0, 100, 100, 50);
    h.controller.selection.set([a[0]], []);
    h.controller.intersectSelection();
    expect(h.controller.error).toMatch(/two or more solids/);
    const ring = ([[300, 0, 0], [310, 0, 0], [310, 10, 0], [300, 10, 0]] as Vec3[]).map((p) => h.model.addVertex(p));
    const flat = h.model.addFace(ring, [], { normal: [0, 0, 1] });
    h.controller.selection.set([a[0], flat], []);
    h.controller.intersectSelection();
    expect(h.controller.error).toMatch(/closed solids only/);
    expect(volume(h.model, a)).toBeCloseTo(BOX);
  });
});
