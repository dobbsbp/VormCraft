import { TOL } from '../core/math/tolerance';
import { add, dot, scale, sub, type Vec3 } from '../core/math/vec3';
import type { FaceId } from '../core/model/Model';
import { pushPull } from '../core/ops/pushPull';
import type { DocumentSnapshot } from '../doc/Document';
import { closestRayLine } from './geom';
import type { Preview, PreviewLines, Tool, ToolContext, ToolEvent } from './types';
import { formatLength, parseLength } from './units';
import { tr } from '../i18n';

/** Cosine of the angle (5°) within which the view counts as looking straight along the push. */
const HEAD_ON = Math.cos((5 * Math.PI) / 180);

/**
 * Push/Pull: click a face, move along its normal, click to finish, or type a distance + Enter
 * (positive = out, adds material; negative = in, removes it). Moving onto other geometry snaps the
 * distance to it, which is how you push exactly flush to the far side for a through-hole.
 * Double-click a face to repeat the last distance. Typing after finishing changes the last push.
 * Press Ctrl for a new starting face: an edge loop stays where the face was, so the new sides are
 * faces of their own (ends with the push, as in SketchUp).
 */
export class PushPullTool implements Tool {
  readonly id = 'pushpull';
  readonly name = tr('Push/Pull');
  readonly dragIsClick = true;
  private hover: FaceId | null = null;
  private copy = false;
  private active: { face: FaceId; normal: Vec3; start: Vec3; distance: number } | null = null;
  private last: { base: DocumentSnapshot; face: FaceId; distance: number; copy: boolean } | null = null;

  constructor(private readonly ctx: ToolContext) {}

  hint(): string {
    const mode = this.copy ? tr('New starting face (Ctrl to switch off). ') : '';
    return this.active
      ? tr('{mode}Move to set the distance and click, or type it and press Enter (negative pushes in).', { mode })
      : tr('{mode}Click a face to push or pull it. Double-click a face to repeat the last distance. Press Ctrl to keep an edge where the face was.', { mode });
  }

  toggleCopy(): boolean {
    this.copy = !this.copy;
    return this.copy;
  }

  copying(): boolean {
    return this.copy;
  }

  vcbLabel(): string {
    return tr('Distance');
  }

  vcbValue(): string {
    if (this.active) return formatLength(this.active.distance);
    return this.last ? formatLength(this.last.distance) : '';
  }

  inference() {
    return {};
  }

  pointerMove(e: ToolEvent): void {
    if (!this.active) {
      this.hover = e.face;
      return;
    }
    this.active.distance = this.distanceAt(e);
  }

  /** Signed distance along the face normal for the cursor: snapped geometry if any, else the ray. */
  private distanceAt(e: ToolEvent): number {
    const a = this.active!;
    const s = e.snap;
    const snapsToGeometry = s && s.kind !== 'ground' && s.kind !== 'onPlane' && !(s.kind === 'onFace' && s.face === a.face);
    if (snapsToGeometry) {
      const d = dot(sub(s.point, a.start), a.normal);
      // Geometry in the face's own plane (the rest of a face the pushed face was cut from, its
      // edges and corners) would pin the distance at zero: follow the cursor instead.
      if (Math.abs(d) > TOL) return d;
    }
    // Looking (almost) straight along the push, the cursor says nothing about depth: keep the
    // distance (type one, or orbit a little) rather than jump about.
    if (Math.abs(dot(e.ray.dir, a.normal)) > HEAD_ON) return a.distance;
    const r = closestRayLine(e.ray, a.start, a.normal);
    return r ? r.s : a.distance;
  }

  pointerDown(e: ToolEvent): void {
    if (!this.active) {
      if (e.face === null) return;
      const model = this.ctx.doc.model;
      this.active = { face: e.face, normal: model.face(e.face).normal, start: e.facePoint ?? e.snap?.point ?? model.pos(model.faceVertexLoops(e.face)[0][0]), distance: 0 };
      return;
    }
    this.active.distance = this.distanceAt(e);
    if (Math.abs(this.active.distance) <= TOL) {
      this.active = null; // clicked without moving: nothing to do
      return;
    }
    this.commit(this.active.face, this.active.distance);
  }

  doubleClick(e: ToolEvent): void {
    if (this.active || e.face === null || !this.last) return;
    this.commit(e.face, this.last.distance, undefined, this.copy || this.last.copy);
  }

  typed(text: string): void {
    const d = parseLength(text);
    if (d === undefined || Math.abs(d) <= TOL) throw new Error(tr('Type a distance (e.g. 20, or -20 to push in)'));
    if (this.active) this.commit(this.active.face, d);
    else if (this.last) this.commit(this.last.face, d, this.last.base, this.last.copy);
    else throw new Error(tr('Click a face first, then type the distance'));
  }

  private commit(face: FaceId, distance: number, base?: DocumentSnapshot, copy = this.copy): void {
    this.active = null;
    const before = this.ctx.apply(() => pushPull(this.ctx.doc.model, face, distance, { newStart: copy }), base);
    this.last = { base: before, face, distance, copy };
    this.copy = false;
  }

  cancel(): void {
    this.active = null;
  }

  reset(): void {
    this.cancel();
    this.last = null;
    this.copy = false;
  }

  preview(): Preview {
    if (!this.active) return this.hover !== null && this.ctx.doc.model.faces.has(this.hover) ? { faces: [this.hover] } : {};
    const { face, normal, distance } = this.active;
    const model = this.ctx.doc.model;
    const lines: PreviewLines[] = [];
    if (Math.abs(distance) > TOL) {
      const shift = scale(normal, distance);
      const pts: Vec3[] = [];
      for (const ring of model.faceVertexLoops(face)) {
        ring.forEach((v, i) => {
          const a = model.pos(v);
          const b = model.pos(ring[(i + 1) % ring.length]);
          pts.push(add(a, shift), add(b, shift), a, add(a, shift));
          if (this.copy) pts.push(a, b);
        });
      }
      lines.push({ points: pts, color: 'preview', width: 2 });
    }
    return { faces: [face], lines };
  }
}
