import type { Vec3 } from '../core/math/vec3';
import { tr } from '../i18n';

export type LabelId = number;

/**
 * A text label with a leader line from the point it describes to where the text sits; or, with
 * `end`, a dimension: it measures from `anchor` to `end`, its line runs parallel to that through
 * `position` (the middle, where the value sits), and `text` is the person's own text, empty for
 * the measured length.
 */
export interface Label {
  readonly id: LabelId;
  anchor: Vec3;
  position: Vec3;
  text: string;
  end?: Vec3;
  /** Hidden by the person (Hide): not drawn or selected, but kept and saved. Which Hide hid it (`HideSetId`). */
  hidden?: number;
}

/**
 * Text labels (Text tool) and dimensions (Dimension tool). Like guides they are not geometry, but
 * they are saved and undoable.
 */
export class Labels {
  readonly items = new Map<LabelId, Label>();
  private nextId = 1;

  add(anchor: Vec3, position: Vec3, text: string, end?: Vec3): LabelId {
    const id = this.nextId++;
    this.items.set(id, end ? { id, anchor, position, text, end } : { id, anchor, position, text });
    return id;
  }

  /** Move where a label's text sits (for a dimension: the middle of its line). */
  setPosition(id: LabelId, position: Vec3): void {
    const l = this.items.get(id);
    if (!l) throw new Error(tr('That label no longer exists'));
    l.position = position;
  }

  setText(id: LabelId, text: string): void {
    const l = this.items.get(id);
    if (!l) throw new Error(tr('That label no longer exists'));
    l.text = text;
  }

  /** Hide a label (as part of hide set `hidden`) or show it again (false). */
  setHidden(id: LabelId, hidden: number | false): void {
    const l = this.items.get(id);
    if (!l) throw new Error(tr('That label no longer exists'));
    if (hidden) l.hidden = hidden;
    else delete l.hidden;
  }

  /** The labels that are not hidden. */
  shown(): Label[] {
    return [...this.items.values()].filter((l) => !l.hidden);
  }

  delete(id: LabelId): void {
    this.items.delete(id);
  }

  clone(): Labels {
    const c = new Labels();
    c.nextId = this.nextId;
    for (const [k, v] of this.items) c.items.set(k, { ...v });
    return c;
  }

  copyFrom(other: Labels): void {
    const c = other.clone();
    this.nextId = c.nextId;
    this.items.clear();
    for (const [k, v] of c.items) this.items.set(k, v);
  }
}
