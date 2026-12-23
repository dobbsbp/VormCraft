import { beforeAll, describe, expect, it } from 'vitest';
import { drawRectangle, findFaceAt, GROUND_PLANE, imprintSegments, initBooleanKernel, loopSegments, Model, pushPull, reverseFaces, solidReport } from '../src/core';
import { parseDocument, serializeDocument } from '../src/io/fileFormat';
import { boxSelect } from '../src/tools/boxSelect';
import { buildDisplayData } from '../src/view/displayData';
import { harness, use } from './helpers/tools';

beforeAll(async () => {
  await initBooleanKernel();
});

/** A 100 mm box on the ground at `x` along the red axis (the origin by default). */
function box(m: Model, x = 0): void {
  const f = drawRectangle(m, GROUND_PLANE, [x, 0, 0], 100, 100).inner!;
  pushPull(m, f, m.face(f).normal[2] > 0 ? 100 : -100);
}

const flat = { toScreen: (p: readonly number[]): [number, number] => [p[0], p[1]] };

describe('Hide (Ctrl+H) hides everything selected', () => {
  it('Select All then Hide: faces, lines and labels all go, and Unhide All brings them back', () => {
    const h = harness();
    const m = h.model;
    box(m);
    const label = h.doc.labels.add([0, 0, 100], [50, 50, 150], 'Lid');
    h.controller.selectAll();
    expect(h.controller.canHide()).toBe(true);
    h.controller.hideSelection();

    // Nothing is drawn, nothing can be selected.
    const shown = buildDisplayData(m);
    expect(shown.triangleFaces).toHaveLength(0);
    expect(shown.segmentEdges).toHaveLength(0);
    expect(h.doc.labels.shown()).toHaveLength(0);
    expect(h.controller.selection.size).toBe(0);
    h.controller.selectAll();
    expect(h.controller.selection.size).toBe(0);
    expect(boxSelect(m, flat, { from: [-10, -10], to: [110, 110] }, true).faces).toHaveLength(0);
    expect(h.controller.hiddenCount()).toEqual({ groups: 0, lines: 12, faces: 6, labels: 1, tags: 0 });

    // Still there: a solid, saved with the design, hidden when opened again.
    expect(solidReport(m)).toMatchObject({ solids: 1 });
    const again = parseDocument(serializeDocument(h.doc));
    expect([...again.root.faces.values()].filter((f) => f.hidden)).toHaveLength(6);
    expect(again.labels.items.get(label)!.hidden).toBeTruthy();

    // One undo step; Unhide All shows everything again.
    expect(h.controller.history.undoLabel).toBe('Hide');
    h.controller.undo();
    expect(buildDisplayData(m).triangleFaces.length).toBeGreaterThan(0);
    expect(h.doc.labels.shown()).toHaveLength(1);
    h.controller.redo();
    h.controller.unhideAll();
    expect(h.controller.hiddenCount()).toEqual({ groups: 0, lines: 0, faces: 0, labels: 0, tags: 0 });
    expect(buildDisplayData(m).triangleFaces.length).toBeGreaterThan(0);
    expect(h.doc.labels.shown()).toHaveLength(1);
  });

  it('one face clicked and hidden: the face goes, its outline stays (other faces use it)', () => {
    const h = harness();
    const m = h.model;
    box(m);
    const top = findFaceAt(m, [50, 50, 100])!;
    h.controller.selection.set([top], []);
    h.controller.hideSelection();
    expect(m.face(top).hidden).toBeTruthy();
    expect(new Set(buildDisplayData(m).triangleFaces).has(top)).toBe(false);
    expect(buildDisplayData(m).segmentEdges).toHaveLength(12);
    expect(h.controller.hiddenCount()).toMatchObject({ faces: 1, lines: 0 });
  });

  it('a hidden face stays hidden when it is split or turned round', () => {
    const m = new Model();
    box(m);
    const top = findFaceAt(m, [50, 50, 100])!;
    m.setFaceHidden(top, 1);
    const pieces = imprintSegments(m, top, loopSegments([[20, 20, 100], [80, 20, 100], [80, 80, 100], [20, 80, 100]]));
    expect(pieces.length).toBe(2);
    for (const p of pieces) expect(m.face(p).hidden).toBeTruthy();
    reverseFaces(m, [...m.faces.keys()]);
    expect([...m.faces.values()].filter((f) => f.hidden)).toHaveLength(2);
  });

  it('snapping leaves out the corners of a box hidden whole', () => {
    const h = harness();
    box(h.model);
    h.controller.selectAll();
    h.controller.hideSelection();
    use(h.controller, 'line');
    h.controller.pointerMove({ screen: [100, -100], ray: { origin: [100, 100, 1000], dir: [0, 0, -1] }, faceHit: null, edge: null, shift: false, ctrl: false, down: false });
    expect(h.controller.snap?.kind).not.toBe('endpoint');
  });
});

type H = ReturnType<typeof harness>;
/** The faces of the box at `x` (as a triple-click selects them). */
const boxFaces = (h: H, x: number) => [...h.model.connectedGeometry(h.model.faceVertexLoops(findFaceAt(h.model, [x + 50, 50, 100])!)[0][0]).faces];
const shownFaces = (h: H) => [...h.model.faces.values()].filter((f) => !f.hidden).length;

describe('each Hide comes back on its own', () => {
  it('two hides are listed newest first; Unhide Last and Unhide of one bring back just that', () => {
    const h = harness();
    box(h.model);
    const label = h.doc.labels.add([0, 0, 100], [50, 50, 150], 'Lid');
    const top = findFaceAt(h.model, [50, 50, 100])!;
    h.controller.selection.set([top], []);
    h.controller.hideSelection();
    h.controller.selection.set([], [], [], [], [], [label]);
    h.controller.hideSelection();
    const sets = h.controller.hideSets();
    expect(sets).toHaveLength(2);
    expect(sets[0]).toMatchObject({ labels: 1, faces: 0 });
    expect(sets[1]).toMatchObject({ faces: 1, labels: 0 });
    expect(sets[0].id).toBeGreaterThan(sets[1].id);
    expect(sets[0].time).toBe(sets[0].id);

    // Saved: each keeps its own hide.
    const again = parseDocument(serializeDocument(h.doc));
    expect(again.root.face(top).hidden).toBe(sets[1].id);
    expect(again.labels.items.get(label)!.hidden).toBe(sets[0].id);

    // Unhide Last: only the label (the newest).
    h.controller.unhideLast();
    expect(h.controller.notice).toMatch(/Shown again: 1 label/);
    expect(h.doc.labels.items.get(label)!.hidden).toBeUndefined();
    expect(h.model.face(top).hidden).toBe(sets[1].id);
    // Undone, then the older one on its own.
    h.controller.undo();
    expect(h.doc.labels.items.get(label)!.hidden).toBe(sets[0].id);
    h.controller.unhideSet(sets[1].id);
    expect(h.model.face(top).hidden).toBeUndefined();
    expect(h.doc.labels.items.get(label)!.hidden).toBe(sets[0].id);
    expect(h.controller.hideSets().map((x) => x.id)).toEqual([sets[0].id]);
  });

  it('lines hidden by older versions come under one set, "hidden earlier", and files stay readable by them', () => {
    const h = harness();
    box(h.model);
    const e = [...h.model.edges()][0];
    h.model.setEdgeHidden(h.model.he(e).origin, h.model.dest(e), 1);
    expect(h.controller.hideSets()).toEqual([{ id: 1, time: null, faces: 0, lines: 1, groups: 0, labels: 0 }]);
    // A line hidden now: 1 where older versions look (they hide it too), its hide after that.
    const f = [...h.model.edges()][1];
    h.controller.selection.set([], [f]);
    h.controller.hideSelection();
    const file = JSON.parse(serializeDocument(h.doc)) as { edges: unknown[][] };
    const saved = file.edges.filter((x) => x[4] === 1);
    expect(saved.map((x) => x.length).sort()).toEqual([5, 6]);
    expect(saved.find((x) => x.length === 6)![5]).toBe(h.controller.hideSets()[0].id);
  });
});

describe('Hide Others', () => {
  it('hides everything but the selection; Show Others brings back just those, not what was hidden before', () => {
    const h = harness();
    box(h.model, 0);
    box(h.model, 300);
    box(h.model, 600);
    // The third box is hidden first, the second made a group.
    h.controller.selection.set(boxFaces(h, 600), []);
    h.controller.hideSelection();
    h.controller.selection.set(boxFaces(h, 300), []);
    h.controller.makeGroup();
    const label = h.doc.labels.add([0, 0, 100], [50, 50, 150], 'Lid');
    // Keep the first box (its faces; its lines stay as its outline).
    h.controller.selection.set(boxFaces(h, 0), []);
    h.controller.hideOthers();
    expect(h.controller.error).toBeNull();
    expect(h.controller.notice).toMatch(/Showing only the selection/);
    expect(shownFaces(h)).toBe(6);
    expect(buildDisplayData(h.model).segmentEdges).toHaveLength(12);
    expect([...h.doc.groups.items.values()].every((g) => g.hidden)).toBe(true);
    expect(h.doc.labels.items.get(label)!.hidden).toBeTruthy();
    expect(h.controller.isolatedSet).not.toBeNull();
    expect(h.controller.history.undoLabel).toBe('Hide others');

    h.controller.showOthers();
    expect(h.controller.isolatedSet).toBeNull();
    expect([...h.doc.groups.items.values()].some((g) => g.hidden)).toBe(false);
    expect(h.doc.labels.items.get(label)!.hidden).toBeUndefined();
    // The third box, hidden before, stays hidden.
    expect(shownFaces(h)).toBe(6);
    expect(h.controller.hiddenCount()).toMatchObject({ faces: 6 });
  });

  it('with nothing selected it says what to do', () => {
    const h = harness();
    box(h.model);
    h.controller.hideOthers();
    expect(h.controller.error).toMatch(/Select what to keep showing/);
  });
});

describe('Unhide All inside a group', () => {
  it('brings back only what is hidden in the open group; closed, it brings back the rest', () => {
    const h = harness();
    box(h.model, 0);
    box(h.model, 300);
    h.controller.selection.set(boxFaces(h, 300), []);
    h.controller.makeGroup();
    const group = [...h.doc.groups.items.keys()][0];
    // A face hidden at the top level, and one inside the group.
    h.controller.selection.set([findFaceAt(h.model, [50, 50, 100])!], []);
    h.controller.hideSelection();
    h.controller.enterGroup(group);
    // (A group's geometry is in its own coordinates: its top is the face facing up.)
    h.controller.selection.set([[...h.doc.model.faces.values()].find((x) => x.normal[2] > 0.99)!.id], []);
    h.controller.hideSelection();
    expect(h.controller.hiddenCount().faces).toBe(2);

    h.controller.unhideAll();
    expect(h.controller.notice).toMatch(/Shown again in this group: 1 face\. Things hidden outside it stay hidden/);
    expect(h.controller.hiddenCount().faces).toBe(1);
    h.controller.unhideAll();
    expect(h.controller.notice).toMatch(/Nothing is hidden in this group/);

    h.controller.exitGroup();
    h.controller.unhideAll();
    expect(h.controller.hiddenCount().faces).toBe(0);
  });
});

describe('Show hidden things, to bring back a few', () => {
  it('hidden faces are drawn faded and can be box-selected; Ctrl+H on them shows them again', () => {
    const h = harness();
    box(h.model);
    h.controller.selectAll();
    h.controller.hideSelection();
    expect(buildDisplayData(h.model).triangleFaces).toHaveLength(0);
    // Shown: one draw group of the hidden faces, marked for the faded look.
    const shown = buildDisplayData(h.model, undefined, true);
    expect(shown.groups).toEqual([expect.objectContaining({ hidden: true })]);
    expect(new Set(shown.triangleFaces).size).toBe(6);
    h.controller.showHidden = true;
    expect(boxSelect(h.model, flat, { from: [-10, -10], to: [110, 110] }, true, undefined, true).faces).toHaveLength(6);
    expect(boxSelect(h.model, flat, { from: [-10, -10], to: [110, 110] }, true).faces).toHaveLength(0);

    // Pick the top and Ctrl+H: it comes back and stays selected.
    const top = findFaceAt(h.model, [50, 50, 100])!;
    h.controller.selection.set([top], []);
    expect(h.controller.canUnhide()).toBe(true);
    h.controller.hideSelection();
    expect(h.model.face(top).hidden).toBeUndefined();
    expect(h.controller.selection.faces.has(top)).toBe(true);
    expect(h.controller.history.undoLabel).toBe('Unhide');
    expect(h.controller.hiddenCount().faces).toBe(5);
  });
});
