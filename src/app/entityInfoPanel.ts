import { faceArea } from '../core/check/measure';
import { describeSolid, solidReport, volumeLines, type SolidReport } from '../core/check/solid';
import { distance } from '../core/math/vec3';
import { modelBounds } from '../core/ops/group';
import type { ComponentId } from '../doc/Groups';
import type { ToolController } from '../tools/ToolController';
import { formatArea, formatLength, formatLengths, formatVolume } from '../tools/units';
import { counted } from '../i18n/counts';
import { tr } from '../i18n';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
}


/**
 * Entity Info: facts about the selection (a group's name, contents, size and paint; faces' area
 * and paint; volumes of solids and groups; whether shapes are proper solids; edges' length and
 * smoothing; a point's position), and renaming and tagging a group.
 */
export class EntityInfoPanel {
  private shown = '';

  constructor(
    private readonly root: HTMLElement,
    private readonly controller: ToolController,
    /** Show a component in the Components panel. */
    private readonly showComponent: (id: ComponentId) => void = () => {},
  ) {}

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  toggle(open = !this.isOpen): void {
    this.root.hidden = !open;
    this.shown = '';
    this.render();
  }

  render(): void {
    if (!this.isOpen) return;
    const c = this.controller;
    const sel = c.selection;
    const key = JSON.stringify([[...sel.faces], [...sel.edges], [...sel.points], [...sel.groups], sel.guides.size, sel.labels.size, c.revision, c.doc.editing]);
    if (key === this.shown) return;
    if (this.shown && this.root.contains(document.activeElement) && (document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement)) return;
    this.shown = key;

    const close = el('button', { type: 'button', className: 'panel-close', title: tr('Close'), ariaLabel: tr('Close entity info') }, '×');
    close.addEventListener('click', () => this.toggle(false));
    this.root.replaceChildren(el('div', { className: 'panel-head' }, el('h2', {}, tr('Entity Info')), close), ...this.body());
  }

  private row(label: string, value: string | Node): HTMLElement {
    return el('div', { className: 'panel-field info-row' }, el('span', {}, label), typeof value === 'string' ? el('span', { className: 'info-value' }, value) : value);
  }

  /** The volume of a group's solids, with those of the groups inside it. */
  private groupVolume(id: number): number {
    return this.controller.doc.groups.subtree(id).reduce((a, g) => a + solidReport(g.model).volumes.reduce((x, v) => x + v, 0), 0);
  }

  private volumeRows(things: { name: string; volume: number }[]): HTMLElement[] {
    return volumeLines(things, (v) => formatVolume(v)).map(([label, value]) => this.row(label, value));
  }

  /** Whether the shapes are proper solids, and a button to show where one is open. */
  private solidRows(r: SolidReport): HTMLElement[] {
    const text = describeSolid(r);
    if (!text) return [];
    const row = this.row(tr('Solid'), text);
    row.classList.toggle('problem', r.open + r.insideOut + r.pressed + r.unfilled.length > 0);
    if (!r.openEdges.length) return [row];
    const show = el('button', { type: 'button', className: 'panel-button' }, tr('Select open edges'));
    show.addEventListener('click', () => this.controller.selectOpenEdges());
    return [row, el('div', { className: 'panel-row' }, show)];
  }

  /** The selected group's tag, to change (or a new tag to make for it). */
  private tagRow(current: number | undefined): HTMLElement {
    const c = this.controller;
    const select = el('select', { title: tr('The group’s tag: hide a tag in the Tags panel to hide every group carrying it') });
    select.append(el('option', { value: '' }, tr('Untagged')), ...c.doc.groups.tags.items.map((t) => el('option', { value: String(t.id), selected: t.id === current }, t.hidden ? tr('{name} (hidden)', { name: t.name }) : t.name)), el('option', { value: 'new' }, tr('New tag…')));
    if (current === undefined) select.value = '';
    select.addEventListener('change', () => {
      if (select.value === 'new') {
        const id = c.addTag();
        if (id !== null) c.tagSelection(id);
      } else c.tagSelection(select.value === '' ? undefined : Number(select.value));
    });
    return el('label', { className: 'panel-field' }, el('span', {}, tr('Tag')), select);
  }

  /** A copy's component: its name and description, to change for every copy. */
  private componentRows(id: ComponentId | undefined): HTMLElement[] {
    const c = this.controller;
    const def = id === undefined ? undefined : c.doc.groups.components.get(id);
    if (!def) return [];
    const name = el('input', { type: 'text', value: def.name, spellcheck: false, title: tr('The component’s name. Copies have it too, unless they were given a name of their own.') });
    const about = el('textarea', { value: def.description ?? '', rows: 2, placeholder: tr('What it is for (optional)') });
    for (const field of [name, about]) field.addEventListener('keydown', (e) => e.stopPropagation());
    name.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') name.blur();
    });
    name.addEventListener('change', () => (name.value.trim() ? c.renameComponent(def.id, name.value) : (name.value = def.name)));
    about.addEventListener('change', () => c.describeComponent(def.id, about.value));
    return [el('label', { className: 'panel-field stacked' }, el('span', {}, tr('Component')), name), el('label', { className: 'panel-field stacked' }, el('span', {}, tr('Description')), about)];
  }

  private materialName(id: string | undefined): string {
    return id === undefined ? tr('Default') : (this.controller.doc.materials.get(id)?.name ?? tr('Default'));
  }

  private body(): HTMLElement[] {
    const c = this.controller;
    const { doc, selection: sel } = c;
    const model = doc.model;
    const out: HTMLElement[] = [];

    if (sel.groups.size === 1 && sel.faces.size === 0 && sel.edges.size === 0) {
      const [id] = sel.groups;
      const g = doc.groups.get(id);
      if (!g) return out;
      const name = el('input', { type: 'text', value: g.name, spellcheck: false });
      name.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') name.blur();
      });
      name.addEventListener('change', () => (name.value.trim() ? c.renameGroup(id, name.value) : (name.value = g.name)));
      const sub = doc.groups.subtree(id);
      const faces = sub.reduce((n, x) => n + x.model.faces.size, 0);
      const edges = sub.reduce((n, x) => n + [...x.model.edges()].length, 0);
      const b = modelBounds(sub.map((x) => x.model));
      const copies = g.component ? doc.groups.instances(g.component.id).length : 0;
      const edit = el('button', { type: 'button', className: 'panel-button' }, g.component ? tr('Edit component') : tr('Edit group'));
      edit.addEventListener('click', () => c.enterGroup(id));
      const buttons = [edit];
      if (g.component && copies > 1) {
        const unique = el('button', { type: 'button', className: 'panel-button' }, tr('Make unique'));
        unique.addEventListener('click', () => c.makeUnique());
        buttons.push(unique);
      }
      if (g.component) {
        const { id: cid } = g.component;
        const show = el('button', { type: 'button', className: 'panel-button' }, tr('Show in Components'));
        show.addEventListener('click', () => this.showComponent(cid));
        buttons.push(show);
      }
      out.push(
        el('p', { className: 'panel-note' }, g.component ? tr('Component: {copies|the only copy|# linked copies (editing one changes them all)}', { copies }) : tr('Group')),
        el('label', { className: 'panel-field' }, el('span', {}, tr('Name')), name),
        ...this.componentRows(g.component?.id),
        this.row(tr('Contents'), [tr('{n|# face|# faces}', { n: faces }), tr('{n|# edge|# edges}', { n: edges }), sub.length > 1 ? tr('{n|# group|# groups} inside', { n: sub.length - 1 }) : ''].filter(Boolean).join(', ')),
        this.row(tr('Size'), b ? formatLengths(b.max.map((x, i) => x - b.min[i]), ' × ') : tr('empty')),
        ...this.volumeRows([{ name: g.name, volume: this.groupVolume(id) }]),
        this.row(tr('Paint'), this.materialName(g.material)),
        this.tagRow(g.tag),
        ...this.solidRows(solidReport(g.model)),
        el('div', { className: 'panel-row' }, ...buttons),
      );
      return out;
    }

    if (sel.size === 0) {
      out.push(
        el('p', { className: 'panel-note' }, tr('Nothing selected. Click something to see its details.')),
        this.row(tr('Editing'), doc.editing === null ? tr('Top level') : (doc.groups.get(doc.editing)?.name ?? '')),
        this.row(tr('Faces'), String(model.faces.size)),
        this.row(tr('Groups'), String(doc.groups.children(doc.editing).length)),
      );
      return out;
    }

    const faces = [...sel.faces].filter((f) => model.faces.has(f));
    const edges = [...sel.edges].filter((e) => model.halfEdges.has(e));
    const points = [...sel.points].filter((v) => model.vertices.has(v));
    const parts = [counted(sel.groups.size, 'group'), counted(faces.length, 'face'), counted(edges.length, 'edge'), counted(points.length, 'point'), counted(sel.guides.size, 'guide'), counted(sel.labels.size, 'label')].filter(Boolean);
    out.push(el('p', { className: 'panel-note' }, parts.join(', ')));
    if (points.length === 1) out.push(this.row(tr('Position'), formatLengths(model.pos(points[0]), ', ')));
    const report = faces.length ? solidReport(model, faces) : null;
    // Each selected group, and each solid the selected faces belong to, with its volume.
    out.push(
      ...this.volumeRows([
        ...[...sel.groups].map((id) => ({ name: doc.groups.get(id)?.name ?? tr('Group'), volume: this.groupVolume(id) })),
        ...(report?.volumes.map((volume, i) => ({ name: tr('Solid {i}', { i: i + 1 }), volume })) ?? []),
      ]),
    );
    if (report) {
      const paints = new Set(faces.map((f) => model.face(f).material));
      out.push(
        this.row(faces.length === 1 ? tr('Area') : tr('Total area'), formatArea(faces.reduce((a, f) => a + faceArea(model, f), 0))),
        this.row(tr('Paint'), paints.size === 1 ? this.materialName([...paints][0]) : tr('Mixed')),
        ...this.solidRows(report),
      );
    }
    if (edges.length) {
      const len = edges.reduce((a, e) => a + distance(model.pos(model.he(e).origin), model.pos(model.dest(e))), 0);
      out.push(this.row(edges.length === 1 ? tr('Length') : tr('Total length'), formatLength(len)));
      if (edges.length === 1) {
        const soft = model.he(edges[0]).soft;
        out.push(this.row(tr('Smoothing'), soft === undefined ? tr('Automatic') : soft ? tr('Soft (hidden)') : tr('Always shown')));
      }
    }
    return out;
  }
}
