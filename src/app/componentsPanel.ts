import type { Model } from '../core/model/Model';
import type { ComponentDef, ComponentId } from '../doc/Groups';
import type { Document } from '../doc/Document';
import { componentPlaceable } from '../tools/PlaceTool';
import type { ComponentRow, ToolController } from '../tools/ToolController';
import { locale, tr } from '../i18n';
import { renderThumbnail } from '../view/thumbnails';
import { confirmDialog } from './dialogs';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
}

export type ComponentSort = 'name' | 'copies' | 'faces';

/** The rows to show: those whose name or description has every word typed, in the order chosen. */
export function arrangeComponents(rows: readonly ComponentRow[], query: string, sort: ComponentSort, library: boolean): ComponentRow[] {
  const words = query.toLocaleLowerCase(locale()).split(/\s+/).filter(Boolean);
  const byName = (a: ComponentRow, b: ComponentRow) => a.name.localeCompare(b.name, locale(), { numeric: true }) || a.id - b.id;
  return rows
    .filter((r) => library || !r.library)
    .filter((r) => {
      const text = `${r.name} ${r.description}`.toLocaleLowerCase(locale());
      return words.every((w) => text.includes(w));
    })
    .sort((a, b) => (sort === 'name' ? 0 : b[sort] - a[sort]) || byName(a, b));
}

const shapes = new WeakMap<Model, { version: number; key: string }>();

/** A short mark of a model's shape and paint, worked out again only when it has changed. */
function shapeKey(m: Model): string {
  const known = shapes.get(m);
  if (known?.version === m.version) return known.key;
  let h = 0;
  const mix = (n: number) => (h = (Math.imul(h, 31) + n) | 0);
  for (const v of m.vertices.values()) for (const x of v.pos) mix(Math.round(x * 100));
  const paints = new Map<string, number>();
  for (const f of m.faces.values()) {
    const paint = f.material ?? '';
    if (!paints.has(paint)) paints.set(paint, paints.size);
    mix(f.id * 7 + paints.get(paint)!);
  }
  const key = `${m.vertices.size}.${m.faces.size}.${h}.${[...paints.keys()].join()}`;
  shapes.set(m, { version: m.version, key });
  return key;
}

/** What a component's picture depends on: its shapes, and the colours of its paints. */
function pictureKey(doc: Document, def: ComponentDef): string {
  const colour = (id: string | undefined) => {
    const m = id === undefined ? undefined : doc.materials.get(id);
    return m ? `${m.color}${m.opacity}` : '';
  };
  return def.parts.map((p) => `${shapeKey(p.model)}:${p.hidden ? 'h' : ''}${colour(p.material)}:${[...new Set([...p.model.faces.values()].map((f) => f.material))].map(colour).join()}`).join('|');
}

/**
 * The Components panel: every component in this design, with a picture, its name, how many copies
 * there are and its faces. Pointing at one shows its copies in the model, a click selects them, a
 * double-click edits it; buttons place another copy, put it in place of what is selected, rename it
 * and delete it. (The Library is what can be brought into any design; this is what is in this one.)
 */
export class ComponentsPanel {
  private query = '';
  private sort: ComponentSort = 'name';
  private library = true;
  private list: HTMLElement | null = null;
  private count: HTMLElement | null = null;
  private search: HTMLInputElement | null = null;
  private libraryBox: HTMLInputElement | null = null;
  private shown = '';
  private rows = new Map<ComponentId, { row: HTMLElement; pick: HTMLButtonElement; replace: HTMLButtonElement }>();
  private readonly pictures = new Map<ComponentId, { key: string; url: string }>();
  private observer: IntersectionObserver | null = null;
  private queue: { id: ComponentId; img: HTMLImageElement }[] = [];
  private drawing = false;

  constructor(
    private readonly root: HTMLElement,
    private readonly controller: ToolController,
  ) {}

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  toggle(open = !this.isOpen): void {
    this.root.hidden = !open;
    if (!open) this.controller.hintComponent(null);
    this.shown = '';
    this.render();
  }

  /** Bring a component into view (Entity Info's Show in Components), whatever was filtered out. */
  show(id: ComponentId): void {
    this.query = '';
    this.library = true;
    if (this.search) this.search.value = '';
    if (this.libraryBox) this.libraryBox.checked = true;
    this.shown = '';
    this.render();
    this.rows.get(id)?.row.scrollIntoView({ block: 'nearest' });
    this.rows.get(id)?.pick.focus();
  }

  /** Redraw if anything shown changed (cheap to call after every update). */
  render(): void {
    if (!this.isOpen) return;
    if (!this.list) this.build();
    const c = this.controller;
    const all = c.componentRows();
    const rows = arrangeComponents(all, this.query, this.sort, this.library);
    const pictures = new Map(rows.map((r) => [r.id, pictureKey(c.doc, c.doc.groups.components.get(r.id)!)]));
    const key = JSON.stringify([rows, [...pictures.values()], all.length]);
    // Keep typing in a name undisturbed until it is committed.
    const renaming = document.activeElement instanceof HTMLInputElement && document.activeElement.classList.contains('scene-rename') && this.root.contains(document.activeElement);
    if (key !== this.shown && !renaming) {
      this.shown = key;
      const top = this.root.scrollTop;
      const focused = [...this.rows].find(([, r]) => r.pick === document.activeElement)?.[0];
      this.observer?.disconnect();
      this.queue = [];
      this.rows.clear();
      this.list!.replaceChildren(...rows.map((r) => this.row(r, pictures.get(r.id)!)));
      this.root.scrollTop = top;
      if (focused !== undefined) this.rows.get(focused)?.pick.focus({ preventScroll: true });
      this.count!.textContent = all.length === 0 ? tr('No components yet. Select something and choose Make Component (right-click), or place an object from the Library.') : rows.length === 0 ? tr('Nothing found.') : tr('{n|# component|# components}', { n: rows.length });
      for (const id of this.pictures.keys()) if (!c.doc.groups.components.has(id)) this.pictures.delete(id);
    }
    // The selection only marks rows, so a double-click finds the same button twice.
    const selected = c.selectedComponents();
    for (const [id, r] of this.rows) {
      r.pick.setAttribute('aria-pressed', String(selected.has(id)));
      r.replace.disabled = !c.canReplaceWith(id);
    }
  }

  private build(): void {
    const close = el('button', { type: 'button', className: 'panel-close', title: tr('Close'), ariaLabel: tr('Close components') }, '×');
    close.addEventListener('click', () => this.toggle(false));
    const search = (this.search = el('input', { type: 'search', className: 'library-search', placeholder: tr('Search components…'), ariaLabel: tr('Search components…'), spellcheck: false }));
    search.addEventListener('input', () => {
      this.query = search.value;
      this.render();
    });
    search.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key !== 'Escape') return;
      search.value = this.query = '';
      this.render();
    });
    const sort = el('select', {}, el('option', { value: 'name' }, tr('Name')), el('option', { value: 'copies' }, tr('Most copies')), el('option', { value: 'faces' }, tr('Most faces')));
    sort.value = this.sort;
    sort.addEventListener('change', () => {
      this.sort = sort.value as ComponentSort;
      this.render();
    });
    const box = (this.libraryBox = el('input', { type: 'checkbox', checked: this.library }));
    box.addEventListener('change', () => {
      this.library = box.checked;
      this.render();
    });
    this.count = el('p', { className: 'panel-note' });
    this.list = el('ol', { className: 'component-list' });
    this.list.addEventListener('mouseleave', () => this.controller.hintComponent(null));
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          const img = e.target as HTMLImageElement;
          this.observer!.unobserve(img);
          this.draw(Number(img.dataset.component), img);
        }
      },
      { root: this.root },
    );
    this.root.replaceChildren(
      el('div', { className: 'panel-head' }, el('h2', {}, tr('Components')), close),
      el('p', { className: 'panel-note' }, tr('The components in this design. Click one to select its copies, double-click to edit it.')),
      search,
      el('label', { className: 'panel-field sort-field' }, el('span', {}, tr('Sort by')), sort),
      el('label', { className: 'panel-check' }, box, tr('Show Library objects')),
      this.count,
      this.list,
    );
  }

  private row(r: ComponentRow, pictureKey: string): HTMLElement {
    const c = this.controller;
    const img = el('img', { className: 'component-thumb', alt: '', width: 56, height: 56 });
    img.dataset.component = String(r.id);
    const known = this.pictures.get(r.id);
    // An older picture stays until the new one is drawn.
    if (known) img.src = known.url;
    if (known?.key !== pictureKey) this.observer!.observe(img);

    const name = el('span', { className: 'component-name' }, r.name);
    const facts = [tr('{copies|# copy|# copies}', { copies: r.copies }), tr('{n|# face|# faces}', { n: r.faces }), r.hidden ? tr('{n} hidden', { n: r.hidden }) : ''].filter(Boolean).join(' · ');
    const text = el('span', { className: 'component-text' }, name, el('span', { className: 'component-facts' }, facts));
    if (r.library) text.append(el('span', { className: 'component-badge' }, r.changed ? tr('Library, changed') : tr('Library')));
    const pick = el('button', { type: 'button', className: 'component-pick', title: [r.description, tr('Click to select every copy; double-click to edit')].filter(Boolean).join('\n') }, img, text);
    pick.addEventListener('click', () => c.selectCopies([r.id]));
    pick.addEventListener('dblclick', () => c.editComponent(r.id));

    const button = (label: string, title: string, run: () => void) => {
      const b = el('button', { type: 'button', className: 'component-action', title }, label);
      b.addEventListener('click', run);
      return b;
    };
    const replace = button(tr('Replace'), tr('Put {name} in place of each selected group or component, where it stands', { name: r.name }), () => c.replaceSelection(r.id));
    const actions = el(
      'div',
      { className: 'component-actions' },
      button(tr('Place'), tr('Place another copy: click here, then click in the model'), () => void this.place(r.id)),
      replace,
      button(tr('Rename'), tr('Rename the component and its copies'), () => this.rename(pick, r)),
      button(tr('Delete'), tr('Delete every copy'), () => void this.remove(r)),
    );
    const li = el('li', { className: 'component-row' }, pick, actions);
    li.addEventListener('mouseenter', () => c.hintComponent(r.id));
    this.rows.set(r.id, { row: li, pick, replace });
    return li;
  }

  private async place(id: ComponentId): Promise<void> {
    const c = this.controller;
    const def = c.doc.groups.components.get(id);
    if (!def) return;
    const item = componentPlaceable(def);
    // Library doors and windows still cut their opening, and lamps hang from the point clicked.
    if (def.source?.startsWith('library:')) {
      const lib = await import('../library');
      Object.assign(item, lib.placingOf(lib.LIBRARY, def.source));
    }
    c.place(item);
    if (window.innerWidth < 900) this.toggle(false);
  }

  private async remove(r: ComponentRow): Promise<void> {
    const message = tr('This deletes {copies|its only copy|all # copies}, hidden ones included. You can undo it.', { copies: r.copies });
    if (await confirmDialog(tr('Delete {name}?', { name: r.name }), message, tr('Delete'))) this.controller.deleteComponent(r.id);
  }

  /** Swap the row's button for a text field; Enter or leaving it renames, Esc cancels. */
  private rename(pick: HTMLButtonElement, r: ComponentRow): void {
    const input = el('input', { type: 'text', value: r.name, spellcheck: false, className: 'scene-rename', ariaLabel: tr('Name') });
    let done = false;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      const value = input.value.trim();
      input.replaceWith(pick);
      this.shown = '';
      if (save && value && value !== r.name) this.controller.renameComponent(r.id, value);
      this.render();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
    pick.replaceWith(input);
    input.focus();
    input.select();
  }

  /** Draw pictures one at a time between frames, so the panel stays responsive. */
  private draw(id: ComponentId, img: HTMLImageElement): void {
    this.queue.push({ id, img });
    if (this.drawing) return;
    this.drawing = true;
    const next = () => {
      const job = this.queue.shift();
      if (!job) {
        this.drawing = false;
        return;
      }
      const { doc } = this.controller;
      const def = doc.groups.components.get(job.id);
      if (def) {
        try {
          const paint = (m: string | undefined) => (m === undefined ? undefined : doc.materials.get(m));
          const url = renderThumbnail(
            componentPlaceable(def).parts.map((p) => {
              const own = paint(p.material);
              return { model: p.model, color: own?.color ?? '#ffffff', opacity: own?.opacity, paintOf: (f) => paint(p.model.face(f).material) };
            }),
            112,
          );
          if (url) {
            this.pictures.set(job.id, { key: pictureKey(doc, def), url });
            job.img.src = url;
          }
        } catch (err) {
          console.error(`Picture of component ${job.id}`, err);
        }
      }
      setTimeout(next, 0);
    };
    setTimeout(next, 0);
  }
}
