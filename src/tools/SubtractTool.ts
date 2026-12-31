import type { FaceId } from '../core/model/Model';
import type { GroupId } from '../doc/Groups';
import type { Preview, SolidShape, Tool, ToolContext, ToolEvent } from './types';
import { tr } from '../i18n';

/**
 * Why shapes that look separate count as one solid (Subtract and Intersect): a box drawn on
 * another shape's face, and pulled out, is part of that shape.
 */
export const ONE_SOLID =
  tr('A box drawn on another shape’s face is part of that shape, not a solid of its own. Draw it apart from other faces (and Move it into place), or make each shape a group (Ctrl+G), to cut or intersect with it.');

/** Two shapes are the same shape (the same group, or the same faces). */
function sameShape(a: SolidShape, b: SolidShape): boolean {
  if ('group' in a || 'group' in b) return 'group' in a && 'group' in b && a.group === b.group;
  return a.faces.length > 0 && b.faces.includes(a.faces[0]);
}

/**
 * Subtract (Shapes menu). With two or more shapes selected, one click on the shape to keep cuts
 * all the other selected shapes away from it. Otherwise: click the shape to keep, then the shape
 * to cut away. Cut-away shapes are removed and leave their form cut out of the kept one. Shapes
 * are closed solids of the geometry being edited, or groups. Escape starts again.
 */
export class SubtractTool implements Tool {
  readonly id = 'subtract';
  readonly name = tr('Subtract');
  private keep: SolidShape | null = null;
  private hover: SolidShape | null = null;
  private message: string | null = null;
  /** Ctrl: keep the cut-away shapes (for the next cut, as Move's copy mode is for the next move). */
  private keepCutters = false;

  constructor(
    private readonly ctx: ToolContext,
    /** The solid shape under the cursor (see ToolController.solidShapeAt). */
    private readonly shapeAt: (face: FaceId | null, group: GroupId | null) => SolidShape | null,
    /** The solid shapes in the selection (see ToolController.selectedShapes). */
    private readonly selected: () => SolidShape[],
    /** Cut `cutters` from `keep` (one undo step; a failure is reported by the controller), removing them unless `keepCutters`. */
    private readonly cut: (keep: SolidShape, cutters: SolidShape[], keepCutters: boolean) => void,
  ) {}

  /** The selected shapes to choose from, when there are two or more and no shape is picked yet. */
  private choices(): SolidShape[] {
    if (this.keep !== null) return [];
    const shapes = this.selected();
    return shapes.length >= 2 ? shapes : [];
  }

  hint(): string {
    const ctrl = this.keepCutters ? tr(' The cut-away shapes are kept (Ctrl to switch off).') : tr(' Ctrl: keep the cut-away shapes.');
    const n = this.choices().length;
    if (n) return tr('Subtract: {n} shapes are selected. Click the one to keep; the {extra} cut away from it.{ctrl}', { n, extra: n === 2 ? tr('other is') : tr('others are'), ctrl });
    return this.keep === null
      ? tr('Subtract: click the shape to keep (the one to cut into). Or select the shapes first, then click the one to keep.{ctrl}', { ctrl })
      : tr('Now click the shape to cut away: it leaves its form cut out of the first shape. Esc starts again.{ctrl}', { ctrl });
  }

  toggleCopy(): boolean {
    this.keepCutters = !this.keepCutters;
    return this.keepCutters;
  }

  copying(): boolean {
    return this.keepCutters;
  }

  vcbLabel(): string {
    return '';
  }

  vcbValue(): string {
    return '';
  }

  inference() {
    return {};
  }

  pointerMove(e: ToolEvent): void {
    this.hover = this.shapeAt(e.face, e.group);
  }

  // A click that picks nothing is answered in the status bar (not as an error, which would cancel
  // the tool and forget the shape already picked).
  pointerDown(e: ToolEvent): void {
    this.message = null;
    const shape = this.shapeAt(e.face, e.group);
    if (shape === null) {
      this.message = tr('Click a closed solid or a group. Flat faces and open surfaces cannot be cut.');
      return;
    }
    const choices = this.choices();
    // Selected shapes: the one clicked is kept, the rest are cut away. A click on a shape that is
    // not selected starts the two-click way instead.
    if (choices.some((s) => sameShape(s, shape))) {
      this.hover = null;
      this.cut(shape, choices.filter((s) => !sameShape(s, shape)), this.keepCutters);
      return;
    }
    if (this.keep === null) {
      this.keep = shape;
      return;
    }
    if (sameShape(this.keep, shape)) {
      // Two clicks on what looks like two shapes but is one solid (a box pulled out of a face)
      // land here too, so say why as well.
      this.message = tr('That is part of the shape to keep: click the other shape, the one to cut away. {ONE_SOLID}', { ONE_SOLID });
      return;
    }
    const keep = this.keep;
    this.keep = null;
    this.hover = null;
    this.cut(keep, [shape], this.keepCutters);
  }

  notice(): string | null {
    const m = this.message;
    this.message = null;
    return m;
  }

  typed(): void {
    throw new Error(tr('Subtract takes no typed value: click the shapes'));
  }

  cancel(): void {
    this.keep = null;
  }

  // After a change (a cut included) keeping the cut-away shapes ends, as Move's copy mode does.
  reset(): void {
    this.keep = null;
    this.hover = null;
    this.keepCutters = false;
  }

  preview(): Preview {
    const model = this.ctx.doc.model;
    const faces: FaceId[] = [];
    const groups: GroupId[] = [];
    for (const s of [this.keep, this.hover]) {
      if (s === null) continue;
      if ('group' in s) groups.push(s.group);
      else faces.push(...s.faces.filter((f) => model.faces.has(f)));
    }
    return { faces, groups };
  }
}
