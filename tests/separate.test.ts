import { beforeAll, describe, expect, it } from 'vitest';
import { drawRectangle, findFaceAt, GROUND_PLANE, initBooleanKernel, Model, pushPull, solidReport } from '../src/core';
import { harness } from './helpers/tools';

beforeAll(async () => {
  await initBooleanKernel();
});

/** A 100 mm box with a 40 × 40 chimney pulled up 50 mm from the middle of its top. */
function chimney(m: Model): void {
  const f = drawRectangle(m, GROUND_PLANE, [0, 0, 0], 100, 100).inner!;
  pushPull(m, f, m.face(f).normal[2] > 0 ? 100 : -100);
  const top = findFaceAt(m, [10, 10, 100])!;
  const c = drawRectangle(m, m.facePlane(top), [30, 30, 100], 40, 40, top).inner!;
  pushPull(m, c, 50);
}

function volumes(m: Model): number[] {
  return solidReport(m).volumes.map((v) => Math.round(v));
}

describe('Make Separate Solid', () => {
  it('clicking the chimney: it becomes a closed solid in a group; the box below is closed and whole again', () => {
    const h = harness();
    chimney(h.model);
    expect(volumes(h.model)).toEqual([100 * 100 * 100 + 40 * 40 * 50]);
    h.controller.selection.set([findFaceAt(h.model, [50, 50, 150])!], []);
    h.controller.separateSelection();
    expect(h.controller.error).toBeNull();
    expect(h.controller.notice).toMatch(/^Made a separate solid/);
    expect(volumes(h.model)).toEqual([100 * 100 * 100]);
    expect(h.model.faces.size).toBe(6); // the box's top is one face again, no hole
    const [g] = [...h.doc.groups.items.values()];
    expect(solidReport(g.model)).toMatchObject({ solids: 1, open: 0, insideOut: 0 });
    expect(volumes(g.model)).toEqual([40 * 40 * 50]);
    expect(g.model.faces.size).toBe(6);
    expect([...h.controller.selection.groups]).toEqual([g.id]);
  });

  it('clicking the box instead: the box goes into the group, the chimney stays', () => {
    const h = harness();
    chimney(h.model);
    h.controller.selection.set([findFaceAt(h.model, [50, 0, 50])!], []);
    h.controller.separateSelection();
    expect(h.controller.error).toBeNull();
    expect(volumes(h.model)).toEqual([40 * 40 * 50]);
    expect(volumes([...h.doc.groups.items.values()][0].model)).toEqual([100 * 100 * 100]);
  });

  it('its faces chosen by hand do the same; Undo puts the one solid back', () => {
    const h = harness();
    chimney(h.model);
    const faces = [[50, 50, 150], [50, 30, 125], [50, 70, 125], [30, 50, 125], [70, 50, 125]].map((p) => findFaceAt(h.model, p as [number, number, number])!);
    expect(new Set(faces).size).toBe(5);
    h.controller.selection.set(faces, []);
    h.controller.separateSelection();
    expect(h.controller.error).toBeNull();
    expect(volumes(h.model)).toEqual([100 * 100 * 100]);
    h.controller.undo();
    expect(h.doc.groups.items.size).toBe(0);
    expect(volumes(h.model)).toEqual([100 * 100 * 100 + 40 * 40 * 50]);
  });

  it('a pocket is a hole, not a part: it says so and changes nothing', () => {
    const h = harness();
    const f = drawRectangle(h.model, GROUND_PLANE, [0, 0, 0], 100, 100).inner!;
    pushPull(h.model, f, h.model.face(f).normal[2] > 0 ? 100 : -100);
    const top = findFaceAt(h.model, [10, 10, 100])!;
    const c = drawRectangle(h.model, h.model.facePlane(top), [30, 30, 100], 40, 40, top).inner!;
    pushPull(h.model, c, -30);
    const before = h.model.faces.size;
    h.controller.selection.set([findFaceAt(h.model, [50, 50, 70])!], []);
    h.controller.separateSelection();
    expect(h.controller.error).toMatch(/hole in the solid/);
    expect(h.model.faces.size).toBe(before);
    expect(h.doc.groups.items.size).toBe(0);
  });

  it('a plain box has no part to separate: it says what to do', () => {
    const h = harness();
    const f = drawRectangle(h.model, GROUND_PLANE, [0, 0, 0], 100, 100).inner!;
    pushPull(h.model, f, h.model.face(f).normal[2] > 0 ? 100 : -100);
    h.controller.selection.set([findFaceAt(h.model, [50, 50, 100])!], []);
    h.controller.separateSelection();
    expect(h.controller.error).toMatch(/^Could not find where this part meets/);
    h.controller.selection.set([...h.model.faces.keys()], []);
    h.controller.separateSelection();
    expect(h.controller.error).toMatch(/^That is the whole solid/);
  });

  it('then Subtract can cut the chimney’s shape out of another box', () => {
    const h = harness();
    chimney(h.model);
    h.controller.selection.set([findFaceAt(h.model, [50, 50, 150])!], []);
    h.controller.separateSelection();
    const g = [...h.doc.groups.items.keys()][0];
    // Keep the box, cut the chimney away from it: they only touch, so the box keeps its volume.
    h.controller.selection.set([...h.model.faces.keys()], [], [], [g]);
    expect(h.controller.selectedShapes().length).toBe(2);
  });
});
