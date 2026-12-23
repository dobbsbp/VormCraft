import { beforeAll, describe, expect, it } from 'vitest';
import {
  checkWatertight,
  composeAffine,
  cutSolids,
  drawCircle,
  drawRectangle,
  GROUND_PLANE,
  initBooleanKernel,
  makePlane,
  Model,
  orientSolidsOutward,
  pushPull,
  reverseFaces,
  shapesOf,
  translation,
  volume,
  type FaceId,
  type Vec3,
} from '../src/core';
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

describe('inside-out solids', () => {
  it('orientSolidsOutward turns only the solids that face in', () => {
    const m = new Model();
    const a = box(m, 0, 0, 0, 100, 100, 50);
    box(m, 300, 0, 0, 100, 100, 50);
    reverseFaces(m, a);
    expect(volume(m)).toBeCloseTo(0); // one inside out cancels the other
    expect(orientSolidsOutward(m)).toBe(1);
    expect(volume(m)).toBeCloseTo(BOX * 2);
    expect(orientSolidsOutward(m)).toBe(0);
  });

  it('Subtract turns an inside-out cutter the right way first and says so', () => {
    const h = harness();
    const a = box(h.model, 0, 0, 0, 100, 100, 50);
    const b = box(h.model, 50, 50, 20, 100, 100, 50);
    reverseFaces(h.model, b);
    const tool = use(h.controller, 'subtract');
    tool.pointerDown(ev(h.doc, [10, 10, 50], { face: a[0] }));
    tool.pointerDown(ev(h.doc, [140, 140, 70], { face: b[0] }));
    expect(h.controller.error).toBeNull();
    expectSolid(h.model);
    expect(volume(h.model)).toBeCloseTo(BOX - OVERLAP);
    expect(h.controller.notice).toMatch(/inside out and was turned the right way/);
  });

  it('Merge Shapes unifies an inside-out solid as a solid, not as a hole', () => {
    const h = harness();
    const a = box(h.model, 0, 0, 0, 100, 100, 50);
    const b = box(h.model, 50, 50, 20, 100, 100, 50);
    reverseFaces(h.model, a);
    h.controller.selection.set([a[0], b[0]], []);
    h.controller.mergeShapes('unify');
    expect(h.controller.error).toBeNull();
    expectSolid(h.model);
    expect(volume(h.model)).toBeCloseTo(BOX * 2 - OVERLAP);
    expect(h.controller.notice).toMatch(/inside out/);
  });
});

describe('Subtract keeping the cut-away shape (Ctrl)', () => {
  it('a loose cutter cut from loose geometry is kept as a group; keeping ends after the cut', () => {
    const h = harness();
    const a = box(h.model, 0, 0, 0, 100, 100, 50);
    const b = box(h.model, 50, 50, 20, 100, 100, 50);
    const tool = use(h.controller, 'subtract');
    expect(h.controller.toggleCopy()).toBe(true);
    expect(tool.copying?.()).toBe(true);
    expect(tool.hint()).toMatch(/cut-away shapes are kept/);
    tool.pointerDown(ev(h.doc, [10, 10, 50], { face: a[0] }));
    tool.pointerDown(ev(h.doc, [140, 140, 70], { face: b[0] }));
    expect(h.controller.error).toBeNull();
    expectSolid(h.model);
    expect(volume(h.model)).toBeCloseTo(BOX - OVERLAP);
    const kept = h.doc.groups.children(null);
    expect(kept).toHaveLength(1);
    expectSolid(kept[0].model);
    expect(volume(kept[0].model)).toBeCloseTo(BOX);
    expect(h.controller.notice).toMatch(/kept as a group/);
    expect(tool.copying?.()).toBe(false);
  });

  it('a group target keeps a loose cutter loose, and a group cutter stays as it was', () => {
    const h = harness();
    const m1 = new Model();
    box(m1, 0, 0, 0, 100, 100, 50);
    const g1 = h.doc.groups.add(m1, null, { name: 'Block' });
    const b = box(h.model, 50, 50, 20, 100, 100, 50);
    const m3 = new Model();
    box(m3, -50, -50, -20, 100, 100, 50);
    const g3 = h.doc.groups.add(m3, null, { name: 'Peg' });
    h.controller.selection.set([b[0]], [], [], [g1, g3]);
    const tool = use(h.controller, 'subtract');
    h.controller.toggleCopy();
    tool.pointerDown(ev(h.doc, [10, 10, 50], { face: null, group: g1 }));
    expect(h.controller.error).toBeNull();
    expect(volume(h.model)).toBeCloseTo(BOX); // the loose cutter is back, unchanged
    expect(h.doc.groups.get(g3)?.name).toBe('Peg');
    expect(volume(h.doc.groups.get(g3)!.model)).toBeCloseTo(BOX);
    const block = h.doc.groups.children(null).find((g) => g.name === 'Block')!;
    expect(volume(block.model)).toBeCloseTo(BOX - OVERLAP - 50 * 50 * 30);
  });
});

describe('Subtract on a component', () => {
  it('cutting one copy makes it a component of its own; the other copy is not cut', () => {
    const h = harness();
    const m1 = new Model();
    box(m1, 0, 0, 0, 100, 100, 50);
    const g1 = h.doc.groups.add(m1, null);
    const cid = h.doc.groups.makeComponent(g1, { name: 'Leg' });
    const g2 = h.doc.groups.addInstance(cid, null, composeAffine(translation([500, 0, 0]), h.doc.groups.get(g1)!.component!.place));
    const b = box(h.model, 50, 50, 20, 100, 100, 50);
    const tool = use(h.controller, 'subtract');
    tool.pointerDown(ev(h.doc, [10, 10, 50], { face: null, group: g1 }));
    tool.pointerDown(ev(h.doc, [140, 140, 70], { face: b[0] }));
    expect(h.controller.error).toBeNull();
    const [cut] = h.controller.selection.groups;
    const g = h.doc.groups.get(cut)!;
    expect(g.component).toBeDefined();
    expect(g.component!.id).not.toBe(cid);
    expect(g.name).toBe('Leg 2');
    expect(volume(g.model)).toBeCloseTo(BOX - OVERLAP);
    expect(volume(h.doc.groups.get(g2)!.model)).toBeCloseTo(BOX);
    expect(h.doc.groups.instances(cid).map((x) => x.id)).toEqual([g2]);
  });

  it('cutting the only copy keeps the component and its name', () => {
    const h = harness();
    const m1 = new Model();
    box(m1, 0, 0, 0, 100, 100, 50);
    const g1 = h.doc.groups.add(m1, null);
    h.doc.groups.makeComponent(g1, { name: 'Leg' });
    const b = box(h.model, 50, 50, 20, 100, 100, 50);
    h.controller.selection.set([b[0]], [], [], [g1]);
    const tool = use(h.controller, 'subtract');
    tool.pointerDown(ev(h.doc, [10, 10, 50], { face: null, group: g1 }));
    expect(h.controller.error).toBeNull();
    const [cut] = h.controller.selection.groups;
    expect(h.doc.groups.get(cut)!.name).toBe('Leg');
    expect(h.doc.groups.get(cut)!.component).toBeDefined();
    expect(h.doc.groups.components.size).toBe(1);
  });
});

describe('Merge Shapes (Unify) on a component', () => {
  function leg(h: ReturnType<typeof harness>) {
    const m1 = new Model();
    box(m1, 0, 0, 0, 100, 100, 50);
    const g1 = h.doc.groups.add(m1, null, { tag: h.doc.groups.tags.add('Legs') });
    const cid = h.doc.groups.makeComponent(g1, { name: 'Leg' });
    const m2 = new Model();
    box(m2, 50, 50, 20, 100, 100, 50);
    const g2 = h.doc.groups.add(m2, null, { name: 'Block' });
    return { g1, g2, cid };
  }

  it('keeps it a component (of its own when other copies are left) and keeps its tag', () => {
    const h = harness();
    const { g1, g2, cid } = leg(h);
    const other = h.doc.groups.addInstance(cid, null, composeAffine(translation([500, 0, 0]), h.doc.groups.get(g1)!.component!.place));
    h.controller.selection.set([], [], [], [g1, g2]);
    h.controller.mergeShapes('unify');
    expect(h.controller.error).toBeNull();
    const [made] = h.controller.selection.groups;
    const g = h.doc.groups.get(made)!;
    expect(g.component).toBeDefined();
    expect(g.component!.id).not.toBe(cid);
    expect(g.name).toBe('Leg 2');
    expect(g.tag).toBe(h.doc.groups.get(other)!.tag);
    expect(volume(g.model)).toBeCloseTo(BOX * 2 - OVERLAP);
    expect(volume(h.doc.groups.get(other)!.model)).toBeCloseTo(BOX);
  });

  it('merging the only copy keeps the component and its name', () => {
    const h = harness();
    const { g1, g2 } = leg(h);
    h.controller.selection.set([], [], [], [g1, g2]);
    h.controller.mergeShapes('unify');
    const [made] = h.controller.selection.groups;
    expect(h.doc.groups.get(made)!.name).toBe('Leg');
    expect(h.doc.groups.get(made)!.component).toBeDefined();
    expect(h.doc.groups.components.size).toBe(1);
  });
});

describe('one solid that looks like two (a box pulled out of a face)', () => {
  function bump(h: ReturnType<typeof harness>) {
    const a = box(h.model, 0, 0, 0, 100, 100, 50);
    const top = a.find((f) => h.model.face(f).normal[2] > 0.5)!;
    const r = drawRectangle(h.model, makePlane([0, 0, 50], [0, 0, 1]), [20, 20, 50], 30, 30, top).inner!;
    pushPull(h.model, r, 40);
    return { body: top, bump: r };
  }

  it('Intersect explains why it sees only one solid', () => {
    const h = harness();
    const { body, bump: r } = bump(h);
    h.controller.selection.set([body, r], []);
    h.controller.intersectSelection();
    expect(h.controller.error).toMatch(/Only one solid is selected: select two or more solids to intersect. A box drawn on another shape’s face is part of that shape/);
  });

  it('Subtract explains it when the second click is on the same solid', () => {
    const h = harness();
    const { body, bump: r } = bump(h);
    const tool = use(h.controller, 'subtract');
    tool.pointerDown(ev(h.doc, [10, 10, 50], { face: body }));
    tool.pointerDown(ev(h.doc, [30, 30, 90], { face: r }));
    expect(tool.notice?.()).toMatch(/part of the shape to keep.*Ctrl\+G/);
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
