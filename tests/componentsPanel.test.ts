import { beforeAll, describe, expect, it } from 'vitest';
import { arrangeComponents } from '../src/app/componentsPanel';
import { drawRectangle, GROUND_PLANE, initBooleanKernel, Model, pushPull, rotation, scaling, solidReport, translation, type Vec3 } from '../src/core';
import { modelBounds } from '../src/core/ops/group';
import { composeAffine, type Affine } from '../src/core/ops/transform';
import { LIBRARY, itemSource, placingOf } from '../src/library';
import { parseDocument, serializeDocument } from '../src/io/fileFormat';
import { componentPlaceable, insertPlaceable } from '../src/tools/PlaceTool';
import { contextMenuItems } from '../src/tools/contextMenu';
import { ev, harness } from './helpers/tools';

beforeAll(async () => {
  await initBooleanKernel();
});

function boxModel(w: number, d: number, h: number, at: Vec3 = [0, 0, 0]): Model {
  const m = new Model();
  const f = drawRectangle(m, GROUND_PLANE, [at[0], at[1], 0], w, d).inner!;
  pushPull(m, f, m.face(f).normal[2] > 0 ? h : -h);
  return m;
}

/** A design with two components: a chair (three copies) and a table (one). */
function design() {
  const h = harness();
  const { groups } = h.doc;
  const chair = groups.add(boxModel(100, 100, 50), null, { name: 'Chair' });
  const chairs = groups.makeComponent(chair);
  const a = groups.addInstance(chairs, null, translation([500, 0, 0]));
  const b = groups.addInstance(chairs, null, composeAffine(translation([1000, 0, 0]), rotation([0, 0, 0], [0, 0, 1], Math.PI / 2)));
  const table = groups.add(boxModel(300, 200, 80, [0, 1000, 0]), null, { name: 'Table' });
  const tables = groups.makeComponent(table, { source: 'library:round-table' });
  return { ...h, groups, chair, a, b, table, chairs, tables };
}
type Design = ReturnType<typeof design>;
const bounds = (h: Design, id: number) => modelBounds(h.doc.groups.subtree(id).map((g) => g.model))!;
const middle = (h: Design, id: number): Vec3 => {
  const b = bounds(h, id);
  return [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.min[2]];
};
const close = (x: Vec3, y: Vec3) => x.forEach((v, i) => expect(v).toBeCloseTo(y[i], 6));
const solid = (h: Design) => {
  for (const g of h.doc.groups.items.values()) {
    const r = solidReport(g.model);
    expect([r.open, r.insideOut, r.pressed]).toEqual([0, 0, 0]);
  }
};

describe('the components in a design', () => {
  it('lists each with its copies, hidden ones too', () => {
    const h = design();
    h.groups.get(h.a)!.hidden = true;
    expect(h.controller.componentRows()).toEqual([
      { id: h.chairs, name: 'Chair', description: '', library: false, changed: false, faces: 6, copies: 3, hidden: 1 },
      { id: h.tables, name: 'Table', description: '', library: true, changed: false, faces: 6, copies: 1, hidden: 0 },
    ]);
  });

  it('searches names and descriptions, sorts, and leaves out Library objects', () => {
    const row = (id: number, name: string, copies: number, faces: number, more = {}) => ({ id, name, copies, faces, hidden: 0, description: '', library: false, changed: false, ...more });
    const rows = [row(1, 'Shelf 10', 2, 50), row(2, 'Shelf 2', 9, 6), row(3, 'Lamp', 4, 900, { library: true, description: 'Above the shelf' })];
    const ids = (...a: [string, 'name' | 'copies' | 'faces', boolean]) => arrangeComponents(rows, ...a).map((r) => r.id);
    expect(ids('', 'name', true)).toEqual([3, 2, 1]);
    expect(ids('', 'copies', true)).toEqual([2, 3, 1]);
    expect(ids('', 'faces', true)).toEqual([3, 1, 2]);
    expect(ids('shelf', 'name', true)).toEqual([3, 2, 1]);
    expect(ids('SHELF above', 'name', true)).toEqual([3]);
    expect(ids('', 'name', false)).toEqual([2, 1]);
  });

  it('selects every copy where you are working, and says what was left out', () => {
    const h = design();
    h.groups.get(h.a)!.hidden = true;
    h.controller.selectCopies([h.chairs]);
    expect([...h.controller.selection.groups]).toEqual([h.chair, h.b]);
    expect(h.controller.notice).toMatch(/2 copies selected; 1 more/);
    expect(h.controller.selectedComponents()).toEqual(new Set([h.chairs]));
    // Copies somewhere else: the group around them is opened.
    const room = h.groups.add(new Model(), null, { name: 'Room' });
    h.groups.get(h.table)!.parent = room;
    h.controller.selectCopies([h.tables]);
    expect(h.doc.editing).toBe(room);
    expect([...h.controller.selection.groups]).toEqual([h.table]);
    // All hidden: nothing is selected, and it says why.
    h.groups.get(h.table)!.hidden = true;
    h.controller.selection.clear();
    h.controller.selectCopies([h.tables]);
    expect(h.controller.selection.groups.size).toBe(0);
    expect(h.controller.notice).toMatch(/hidden/);
  });

  it('the right-click menu selects all copies of what is selected', () => {
    const h = design();
    h.controller.selection.set([], [], [], [h.a]);
    const host = { entityInfo() {}, mergeShapes() {} };
    const select = contextMenuItems(h.controller, host).find((e) => e !== 'separator' && e.label === 'Select') as { items: { label: string; run(): void; disabled?: boolean }[] };
    const all = select.items.find((i) => i.label === 'All Copies')!;
    expect(all.disabled).toBe(false);
    all.run();
    expect(h.controller.selection.groups).toEqual(new Set([h.chair, h.a, h.b]));
  });

  it('pointing at one outlines its copies that show', () => {
    const h = design();
    h.groups.get(h.a)!.hidden = true;
    h.controller.hintComponent(h.chairs);
    expect(h.controller.preview().groups).toEqual([h.chair, h.b]);
    h.controller.hintComponent(null);
    expect(h.controller.preview().groups ?? []).toEqual([]);
  });

  it('opens a copy to edit: the selected one, from wherever you are', () => {
    const h = design();
    h.controller.selection.set([], [], [], [h.b]);
    h.controller.editComponent(h.chairs);
    expect(h.doc.editing).toBe(h.b);
    h.controller.editComponent(h.tables);
    expect(h.doc.editing).toBe(h.table);
  });
});

describe('placing another copy', () => {
  it('adds a linked copy standing on the point clicked', () => {
    const h = design();
    h.controller.place(componentPlaceable(h.groups.components.get(h.chairs)!));
    const tool = h.controller.tool;
    tool.pointerMove!(ev(h.doc, [2000, 300, 0]));
    tool.pointerDown!(ev(h.doc, [2000, 300, 0]));
    const made = h.groups.instances(h.chairs).at(-1)!;
    expect(h.groups.instances(h.chairs)).toHaveLength(4);
    close(middle(h, made.id), [2000, 300, 0]);
    solid(h);
    h.controller.undo();
    expect(h.doc.groups.instances(h.chairs)).toHaveLength(3);
  });

  it('inside another component it becomes a plain group in every copy; inside itself it is refused', () => {
    const h = design();
    h.controller.enterGroup(h.a);
    const click = (cid: number) => {
      h.controller.place(componentPlaceable(h.doc.groups.components.get(cid)!));
      h.controller.tool.pointerDown!(ev(h.doc, [500, 500, 0]));
    };
    expect(() => click(h.chairs)).toThrow(/cannot hold a copy of itself/);
    expect(h.doc.groups.instances(h.chairs)).toHaveLength(3);
    click(h.tables);
    for (const id of [h.chair, h.a, h.b]) {
      expect(h.doc.groups.children(id)).toHaveLength(1);
      expect(h.doc.groups.children(id)[0].component).toBeUndefined();
    }
    expect(h.doc.groups.instances(h.tables)).toHaveLength(1);
  });

  it('leaves hidden parts out of the outline, and shows parts in the paint around them', () => {
    const h = design();
    const def = h.groups.components.get(h.chairs)!;
    def.parts[0].material = 'm1';
    def.parts.push({ key: 1, parent: 0, name: 'Seat', model: boxModel(10, 10, 10) }, { key: 2, parent: 0, name: 'Off', hidden: true, model: boxModel(10, 10, 10) }, { key: 3, parent: 2, name: 'In it', model: boxModel(10, 10, 10) });
    expect(componentPlaceable(def).parts.map((p) => [p.name, p.material])).toEqual([['Chair', 'm1'], ['Seat', 'm1']]);
  });

  it('Library doors, windows and lamps are placed as from the Library', () => {
    for (const item of LIBRARY) {
      const wanted = (variant?: string, values?: Record<string, number>) => ({ hangs: item.hangs, opening: item.opening?.(variant, values) });
      for (const v of item.variants?.map((x) => x.id) ?? [undefined]) expect(placingOf(LIBRARY, itemSource(item, v)), item.id).toEqual(wanted(v));
    }
    const window = LIBRARY.find((i) => i.id === 'window')!;
    const width = window.params!.find((p) => /width/i.test(p.id))!;
    const variant = window.variants?.[0].id;
    const plain = placingOf(LIBRARY, itemSource(window, variant)).opening!;
    const source = `library:window${variant ? `:${variant}` : ''}:custom:${width.id}=${plain.width + 100}`;
    expect(placingOf(LIBRARY, source).opening!.width).toBe(plain.width + 100);
    expect(placingOf(LIBRARY, 'library:gone')).toEqual({});
  });
});

describe('replacing with a component', () => {
  it('each keeps where it stands, its turn, size, tag and own name; one undo step', () => {
    const h = design();
    const place: Affine = composeAffine(translation([1000, 0, 0]), composeAffine(rotation([0, 0, 0], [0, 0, 1], Math.PI / 2), scaling([0, 0, 0], [2, 2, 2])));
    h.groups.get(h.b)!.component!.place = place;
    h.groups.rebuild(h.b);
    const tag = h.groups.tags.add('Seats');
    h.groups.get(h.b)!.tag = tag;
    h.groups.get(h.b)!.name = 'By the door';
    const loose = h.groups.add(boxModel(40, 60, 10, [3000, 0, 0]), null);
    const before = [h.a, h.b, loose].map((id) => middle(h, id));
    h.controller.selection.set([], [], [], [h.a, h.b, loose, h.table]);
    const steps = h.controller.history.steps.length;
    expect(h.controller.canReplaceWith(h.tables)).toBe(true);
    h.controller.replaceSelection(h.tables);
    expect(h.controller.error).toBeNull();
    expect(h.controller.history.steps).toHaveLength(steps + 1);
    [h.a, h.b, loose].forEach((id, i) => {
      expect(h.doc.groups.get(id)!.component!.id).toBe(h.tables);
      close(middle(h, id), before[i]);
    });
    // Turned a quarter and twice the size: 300 × 200 × 80 becomes 400 × 600 × 160.
    const b = bounds(h, h.b);
    close([b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]], [400, 600, 160]);
    expect(h.doc.groups.get(h.b)).toMatchObject({ tag, name: 'By the door' });
    expect([h.a, loose].map((id) => h.doc.groups.get(id)!.name)).toEqual(['Table', 'Table']);
    expect([...h.controller.selection.groups]).toEqual([h.a, h.b, loose]);
    solid(h);
    h.controller.undo();
    expect(h.doc.groups.get(h.a)!.component!.id).toBe(h.chairs);
    expect(h.doc.groups.get(loose)!.component).toBeUndefined();
  });

  it('a mirrored copy is replaced by a mirrored one, still a proper solid', () => {
    const h = design();
    h.groups.get(h.a)!.component!.place = scaling([700, 0, 0], [-1, 1, 1]);
    h.groups.rebuild(h.a);
    h.controller.selection.set([], [], [], [h.a]);
    h.controller.replaceSelection(h.tables);
    expect(h.doc.groups.get(h.a)!.component!.place.m[0]).toBeCloseTo(-1);
    solid(h);
  });

  it('is not offered for its own copies, or inside a component', () => {
    const h = design();
    h.controller.selection.set([], [], [], [h.a]);
    expect(h.controller.canReplaceWith(h.chairs)).toBe(false);
    h.groups.add(boxModel(10, 10, 10), h.chair);
    h.controller.enterGroup(h.chair);
    h.controller.selection.set([], [], [], h.groups.children(h.chair).map((g) => g.id));
    expect(h.controller.canReplaceWith(h.tables)).toBe(false);
  });
});

describe('deleting and describing a component', () => {
  it('deletes every copy, hidden, nested or open, as one undo step', () => {
    const h = design();
    const room = h.groups.add(boxModel(10, 10, 10), null, { name: 'Room' });
    h.groups.get(h.a)!.parent = room;
    h.groups.get(h.b)!.hidden = true;
    h.controller.enterGroup(h.chair);
    h.controller.deleteComponent(h.chairs);
    expect(h.doc.editing).toBeNull();
    expect(h.doc.groups.components.has(h.chairs)).toBe(false);
    expect([...h.doc.groups.items.keys()].sort()).toEqual([h.table, room].sort());
    h.controller.undo();
    expect(h.doc.groups.instances(h.chairs)).toHaveLength(3);
  });

  it('a description is saved, kept by Make Unique, and undone', () => {
    const h = design();
    h.controller.describeComponent(h.chairs, ' Oak, from the market ');
    const saved = parseDocument(serializeDocument(h.doc)).groups.components;
    expect(saved.get(h.chairs)!.description).toBe('Oak, from the market');
    expect(saved.get(h.tables)!.description).toBeUndefined();
    h.controller.selection.set([], [], [], [h.a]);
    h.controller.makeUnique();
    expect(h.doc.groups.components.get(h.doc.groups.get(h.a)!.component!.id)!.description).toBe('Oak, from the market');
    h.controller.undo();
    h.controller.undo();
    expect(h.doc.groups.components.get(h.chairs)!.description).toBeUndefined();
  });
});

describe('a Library object that was edited', () => {
  const source = 'library:stool';
  function stools() {
    const h = harness();
    const put = (x: number, turn = 0): number => {
      let id = 0;
      h.controller.editDocument('Place', () => {
        id = insertPlaceable(h.doc, { name: 'Stool', source, parts: [{ name: 'Stool', model: boxModel(100, 100, 50) }] }, composeAffine(translation([x, 0, 0]), rotation([0, 0, 0], [0, 0, 1], turn)));
      });
      return id;
    };
    const raise = (id: number) => {
      h.controller.enterGroup(id);
      const top = [...h.doc.model.faces.values()].find((f) => f.normal[2] > 0.9)!.id;
      h.ctx.apply(() => pushPull(h.doc.model, top, 30), undefined, 'Push/Pull');
      h.controller.exitGroup();
    };
    const height = (id: number) => modelBounds([h.doc.groups.get(id)!.model])!.max[2];
    const cid = (id: number) => h.doc.groups.get(id)!.component!.id;
    return { ...h, put, raise, height, cid };
  }

  it('the Library gives the original again, apart from the changed ones', () => {
    const h = stools();
    const [a, b] = [h.put(0), h.put(500, 0.7)];
    expect(h.cid(b)).toBe(h.cid(a));
    h.raise(b);
    const [c, d] = [h.put(1000), h.put(1500)];
    expect([a, b, c, d].map((id) => Math.round(h.height(id)))).toEqual([80, 80, 50, 50]);
    expect(h.cid(c)).not.toBe(h.cid(a));
    expect(h.cid(d)).toBe(h.cid(c));
    expect(h.controller.componentRows().map((r) => [r.copies, r.library, r.changed])).toEqual([[2, true, true], [2, true, false]]);
    // Editing one kind leaves the other alone, and Replace puts the original back.
    h.controller.selection.set([], [], [], [a, b]);
    h.controller.replaceSelection(h.cid(c));
    expect([a, b].map((id) => Math.round(h.height(id)))).toEqual([50, 50]);
    expect(h.doc.groups.components.size).toBe(1);
  });

  it('the mark is saved, and undone with the change', () => {
    const h = stools();
    const a = h.put(0);
    h.raise(a);
    const again = parseDocument(serializeDocument(h.doc));
    expect(again.groups.components.get(h.cid(a))).toMatchObject({ source, changed: true });
    h.controller.undo();
    expect(h.doc.groups.components.get(h.cid(a))!.changed).toBeUndefined();
    expect(h.cid(h.put(500))).toBe(h.cid(a));
  });

  it('painting inside counts as a change; what leaves it as it was does not', () => {
    const h = stools();
    const a = h.put(0, 0.7);
    const def = () => h.doc.groups.components.get(h.cid(a))!;
    h.controller.enterGroup(a);
    h.controller.editDocument('Nothing', () => {});
    expect(def().changed).toBeUndefined();
    h.controller.editDocument('Paint', () => {
      const red = h.doc.materials.add({ name: 'Red', color: '#ff0000', opacity: 1 });
      h.doc.model.face([...h.doc.model.faces.keys()][0]).material = red;
      h.doc.model.touch();
    });
    expect(def().changed).toBe(true);
  });
});
