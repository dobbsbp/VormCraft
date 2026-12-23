import { beforeAll, describe, expect, it } from 'vitest';
import { FileCommands } from '../src/app/fileCommands';
import type { FileHost } from '../src/app/files';
import { DEFAULT_SETTINGS } from '../src/app/settings';
import { drawRectangle, findFaceAt, GROUND_PLANE, initBooleanKernel, Model, pushPull, reverseFaces, solidReport } from '../src/core';
import { Document } from '../src/doc/Document';
import { serializeDocument } from '../src/io/fileFormat';
import { harness } from './helpers/tools';

beforeAll(async () => {
  await initBooleanKernel();
});

/** A 100 mm box, turned inside out (all its faces facing in), as an older file could hold it. */
function insideOutBox(m: Model, x = 0): void {
  const f = drawRectangle(m, GROUND_PLANE, [x, 0, 0], 100, 100).inner!;
  pushPull(m, f, m.face(f).normal[2] > 0 ? 100 : -100);
  reverseFaces(m, [...m.connectedFaces(findFaceAt(m, [x + 50, 50, 100])!, false)]);
}

describe('inside-out solids', () => {
  it('Push/Pull turns one round first, then pulls the face the way it was dragged', () => {
    const m = new Model();
    insideOutBox(m);
    expect(solidReport(m).insideOut).toBe(1);
    const top = findFaceAt(m, [50, 50, 100])!;
    expect(m.face(top).normal[2]).toBeLessThan(0); // facing in: down
    // Dragged up by 50: against the inside-out face's own direction.
    pushPull(m, top, -50);
    const r = solidReport(m);
    expect(r).toMatchObject({ solids: 1, insideOut: 0, open: 0 });
    expect(r.volumes[0]).toBeCloseTo(100 * 100 * 150, 3);
    expect(findFaceAt(m, [50, 50, 150])).toBe(top);
  });

  it('an imported one (OBJ, STL, SketchUp) comes in the right way round', () => {
    const h = harness();
    const m = new Model();
    insideOutBox(m);
    const [g] = h.controller.importGroups([{ name: 'box.obj', model: m }]);
    expect(solidReport(h.doc.groups.get(g)!.model)).toMatchObject({ solids: 1, insideOut: 0 });
  });

  it('opening a file turns them round in the model and in groups, as one undo step, and says so', async () => {
    const h = harness();
    const saved = new Document();
    insideOutBox(saved.model, 0);
    const inGroup = new Model();
    insideOutBox(inGroup, 300);
    saved.groups.add(inGroup, null);
    const bytes = new TextEncoder().encode(serializeDocument(saved));
    const host: FileHost = { native: true, open: async () => null, openBinary: async () => null, save: async () => null, reveal: async () => {} } as unknown as FileHost;
    const files = new FileCommands(host, h.controller, { settings: () => ({ ...DEFAULT_SETTINGS, history: false }) });
    await files.openBytes('old.vorm', bytes);
    expect(h.controller.notice).toBe('Opened old.vorm. 2 solids were inside out and have been turned the right way round (Ctrl+Z puts them back).');
    const group = [...h.doc.groups.items.values()][0];
    expect(solidReport(h.doc.model).insideOut).toBe(0);
    expect(solidReport(group.model).insideOut).toBe(0);
    expect(h.controller.dirty).toBe(true);
    h.controller.undo();
    expect(solidReport(h.doc.model).insideOut).toBe(1);
    expect(solidReport([...h.doc.groups.items.values()][0].model).insideOut).toBe(1);
  });

  it('a file with none is opened as it was: no step, nothing changed', async () => {
    const h = harness();
    const saved = new Document();
    const f = drawRectangle(saved.model, GROUND_PLANE, [0, 0, 0], 100, 100).inner!;
    pushPull(saved.model, f, saved.model.face(f).normal[2] > 0 ? 100 : -100);
    const host = { native: true, open: async () => null, openBinary: async () => null, save: async () => null, reveal: async () => {} } as unknown as FileHost;
    const files = new FileCommands(host, h.controller, { settings: () => ({ ...DEFAULT_SETTINGS, history: false }) });
    await files.openBytes('fine.vorm', new TextEncoder().encode(serializeDocument(saved)));
    expect(h.controller.notice).toBe('Opened fine.vorm.');
    expect(h.controller.dirty).toBe(false);
    expect(h.controller.history.undoLabel).toBeNull();
  });
});
