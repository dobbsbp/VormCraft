import { faceCentre } from '../core/check/measure';
import { GROUND_PLANE, makePlane, planesCoincide, projectToPlane, signedDistance } from '../core/math/plane';
import { TOL } from '../core/math/tolerance';
import { add, distance, dot, scale, sub, type Vec3 } from '../core/math/vec3';
import type { FaceId, Model } from '../core/model/Model';
import type { Guides } from '../doc/Guides';
import { AXES, closestRayLine, closestRaySegment, rayPlane } from './geom';
import type { InferenceHints, Projector, Ray, Snap, SnapKind } from './types';

export interface InferenceInput {
  model: Model;
  guides: Guides;
  projector: Projector;
  /** Cursor in CSS pixels. */
  cursor: [number, number];
  ray: Ray;
  /**
   * The face hit by the pick ray (not considering edges). Things behind it are hidden. `model` is
   * set when the face belongs to other geometry than `model` (a group's face).
   */
  faceHit: { face: FaceId; point: Vec3; distance: number; model?: Model } | null;
  /**
   * Geometry outside `model` that can still be snapped to (groups, and the rest of the model while
   * a group is open). Its points snap; its ids are not reported.
   */
  others?: readonly Model[];
  hints?: InferenceHints;
  /**
   * The bounds of a model in `others` (cached by the caller). With it, models nowhere near the
   * cursor on screen are skipped instead of testing every point and line in them, which made
   * every tool lag on a furnished room.
   */
  boundsOf?: (m: Model) => { min: Vec3; max: Vec3 } | null;
  /**
   * With a section cut: whether a point shows (is on the kept side of the plane). Points cut away
   * are not snapped to, as they cannot be seen.
   */
  shows?: (p: Vec3) => boolean;
  /** Pixel radius for point snaps (endpoints, midpoints, guide points). */
  pointTolerancePx?: number;
  /** Pixel radius for line snaps (edges, guides, axes). */
  lineTolerancePx?: number;
}

/**
 * Whether a point near the cursor is visible, given the face under the cursor. A point is hidden
 * only if it is behind that face: deeper along the ray than the hit AND behind the face's plane.
 * The plane test keeps everything lying on the face (its edges, corners, guides drawn on it)
 * visible even at grazing angles, where a few pixels of cursor offset put the hit point well in
 * front of them along the ray. There is no depth slack: it would let points just behind the
 * face (an axis running inside a solid, say) through.
 */
export function visibilityTest(model: Model, ray: Ray, faceHit: InferenceInput['faceHit']): (p: Vec3) => boolean {
  const occluder = faceHit?.distance ?? Infinity;
  const occluderPlane = faceHit ? (faceHit.model ?? model).facePlane(faceHit.face) : null;
  const towardCamera = occluderPlane && dot(occluderPlane.normal, ray.dir) > 0 ? -1 : 1;
  return (p: Vec3) => {
    if (dot(sub(p, ray.origin), ray.dir) <= occluder) return true;
    return !!occluderPlane && towardCamera * signedDistance(occluderPlane, p) >= -TOL;
  };
}

/** Snap kinds in priority order: the first kind with any candidate wins. */
export const SNAP_PRIORITY: readonly SnapKind[] = [
  'endpoint',
  'origin',
  'midpoint',
  'centre',
  'guideIntersection',
  'guidePoint',
  'axis',
  'onEdge',
  'onGuide',
  'onFace',
  'ground',
];

interface Candidate {
  snap: Snap;
  px: number;
}

/**
 * Inference snapping: find the most meaningful point under the cursor. Point-like snaps
 * (endpoints, midpoints, face centres for Move/Rotate/Scale, guide intersections and points) beat
 * where the axis through the start crosses an edge or a guide, which beats lines (the axis, an edge
 * or a guide, whichever is nearest the cursor), which beat lying on a face; the ground plane is the fallback. Geometry
 * hidden behind the face under the cursor is ignored. With a plane hint, the result is kept on
 * that plane (point snaps are projected onto it).
 */
export function infer(input: InferenceInput): Snap | null {
  const { model, guides, projector, cursor, ray, faceHit } = input;
  const pointTol = input.pointTolerancePx ?? 13;
  const lineTol = input.lineTolerancePx ?? 9;
  const inFront = visibilityTest(model, ray, faceHit);
  const shows = input.shows;
  const visible = shows ? (p: Vec3) => shows(p) && inFront(p) : inFront;
  const px = (p: Vec3) => {
    const s = projector.toScreen(p);
    return s ? Math.hypot(s[0] - cursor[0], s[1] - cursor[1]) : Infinity;
  };
  const found = new Map<SnapKind, Candidate>();
  const offer = (snap: Snap, tol: number) => {
    if (!visible(snap.point)) return;
    const d = px(snap.point);
    if (d > tol) return;
    const prev = found.get(snap.kind);
    if (!prev || d < prev.px) found.set(snap.kind, { snap, px: d });
  };
  // With an arrow-key lock, where the locked line crosses an edge or a guide near where the cursor
  // points on the line: the line can end exactly on it. Only the distance along the line counts
  // (moving across it does not change where a locked line ends), so it takes no careful aiming.
  const ref = input.hints?.reference;
  const lock = ref ? input.hints?.lock : undefined;
  const pointed = lock && ref ? closestRayLine(ray, ref, lock.dir) : null;
  const pointedOnScreen = pointed ? projector.toScreen(pointed.point) : null;
  const lockTol = pointTol;
  let crossing: Candidate | null = null;
  const offerCrossing = (snap: Snap) => {
    if (!ref || !lock || distance(snap.point, ref) <= TOL || !visible(snap.point)) return;
    const d = alongLinePx(projector, cursor, snap.point, lock.dir, distance(snap.point, ref));
    if (d <= lockTol && (!crossing || d < crossing.px)) crossing = { snap: { ...snap, axis: lock.axis, from: ref, locked: true }, px: d };
  };

  // With no lock, where the red, green or blue axis through the start crosses an edge or a guide: a
  // point like any other, so a line drawn along an axis can end exactly on the edge it reaches.
  // With a plane hint, only crossings on that plane (projected onto it, others would be on neither).
  const free = ref && !lock && !input.hints?.lockPlane ? ref : null;
  const hintPlane = input.hints?.plane;
  let axisCrossing: Candidate | null = null;
  const offerAxisCrossings = (kind: SnapKind, p: Vec3, dir: Vec3, holds: (x: Vec3) => boolean, ids: Partial<Snap>) => {
    if (!free) return;
    for (const axis of [0, 1, 2] as const) {
      const x = intersectLines(free, AXES[axis], p, dir);
      if (!x || !holds(x) || distance(x, free) <= TOL) continue;
      if (hintPlane && Math.abs(signedDistance(hintPlane, x)) > TOL) continue;
      const d = px(x);
      if (d > pointTol || (axisCrossing && d >= axisCrossing.px) || !visible(x)) continue;
      axisCrossing = { snap: { ...ids, kind, point: x, axis, from: free }, px: d };
    }
  };

  const reach = Math.max(pointTol, lineTol);
  for (const m of [model, ...(input.others ?? [])]) {
    const own = m === model;
    if (!own && input.boundsOf) {
      const b = input.boundsOf(m);
      // (Locked, a group near where the cursor points on the line counts too.)
      if (!nearOnScreen(b, projector, cursor, reach) && !(pointedOnScreen && nearOnScreen(b, projector, pointedOnScreen, lockTol))) continue;
    }
    for (const v of m.vertices.values()) {
      // A corner only of hidden lines is hidden too.
      for (const h of m.outgoing(v.id)) {
        if (m.he(h).hidden) continue;
        offer({ kind: 'endpoint', point: v.pos }, pointTol);
        break;
      }
    }
    for (const e of m.edges()) {
      if (m.he(e).hidden) continue;
      const a = m.pos(m.he(e).origin);
      const b = m.pos(m.dest(e));
      offer({ kind: 'midpoint', point: scale(add(a, b), 0.5), ...(own ? { edge: e } : {}) }, pointTol);
      const on = closestRaySegment(ray, a, b);
      if (on) offer({ kind: 'onEdge', point: on, ...(own ? { edge: e } : {}) }, lineTol);
      if (lock && ref) {
        const x = intersectLines(ref, lock.dir, a, sub(b, a));
        if (x && onSegment(x, a, b)) {
          // Named for what it lands on: a corner, the edge's midpoint, or somewhere along it.
          const kind: SnapKind = distance(x, a) <= TOL || distance(x, b) <= TOL ? 'endpoint' : distance(x, scale(add(a, b), 0.5)) <= TOL ? 'midpoint' : 'onEdge';
          offerCrossing({ kind, point: x, ...(own ? { edge: e } : {}) });
        }
      }
      offerAxisCrossings('onEdge', a, sub(b, a), (x) => onSegment(x, a, b), own ? { edge: e } : {});
    }
  }

  if (guides.visible) {
    const lines = guides.lines();
    for (let i = 0; i < lines.length; i++) {
      const g = lines[i];
      const on = closestRayLine(ray, g.point, g.dir);
      if (on && on.t > 0) offer({ kind: 'onGuide', point: on.point, guide: g.id }, lineTol);
      if (lock && ref) {
        const x = intersectLines(ref, lock.dir, g.point, g.dir);
        if (x) offerCrossing({ kind: 'onGuide', point: x, guide: g.id });
      }
      offerAxisCrossings('onGuide', g.point, g.dir, () => true, { guide: g.id });
      for (let j = i + 1; j < lines.length; j++) {
        const x = intersectLines(g.point, g.dir, lines[j].point, lines[j].dir);
        if (x) offer({ kind: 'guideIntersection', point: x, guide: g.id }, pointTol);
      }
      for (const e of model.edges()) {
        if (model.he(e).hidden) continue;
        const a = model.pos(model.he(e).origin);
        const b = model.pos(model.dest(e));
        const x = intersectLines(g.point, g.dir, a, sub(b, a));
        if (x && onSegment(x, a, b)) offer({ kind: 'guideIntersection', point: x, guide: g.id, edge: e }, pointTol);
      }
    }
    for (const p of guides.points()) offer({ kind: 'guidePoint', point: p.pos, guide: p.id }, pointTol);
  }

  // The model origin, and the red/green/blue axes: through the tool's start point if it has one,
  // otherwise the model axes through the origin.
  const ORIGIN: Vec3 = [0, 0, 0];
  offer({ kind: 'origin', point: ORIGIN }, pointTol);
  for (const p of input.hints?.points ?? []) offer({ kind: 'endpoint', point: p }, pointTol);
  const axisFrom = ref ?? ORIGIN;
  AXES.forEach((axis, i) => {
    const on = closestRayLine(ray, axisFrom, axis);
    if (on && on.t > 0 && distance(on.point, axisFrom) > TOL) offer({ kind: 'axis', point: on.point, axis: i as 0 | 1 | 2, from: axisFrom }, lineTol);
  });

  // The centre of the face under the cursor, caught from a little further away than a corner.
  if (faceHit && input.hints?.centres) {
    const point = faceCentre(faceHit.model ?? model, faceHit.face);
    offer({ kind: 'centre', point, ...(faceHit.model ? {} : { face: faceHit.face }) }, pointTol * 1.6);
  }

  if (faceHit) {
    const onFace: Snap = faceHit.model
      ? { kind: 'onFace', point: faceHit.point, normal: faceHit.model.face(faceHit.face).normal }
      : { kind: 'onFace', point: faceHit.point, face: faceHit.face };
    found.set('onFace', { snap: onFace, px: 0 });
  }
  const ground = rayPlane(ray, GROUND_PLANE);
  if (ground) found.set('ground', { snap: { kind: 'ground', point: ground }, px: 0 });

  if (lock && ref) return lockedSnap(found, ray, ref, lock, crossing);
  const lockPlane = input.hints?.lockPlane;
  if (lockPlane && ref) return perpendicularSnap(found, ray, ref, lockPlane.normal);

  // A crossing says more than either line it is on, but corners, midpoints and other points win.
  const both = axisCrossing as Candidate | null;
  if (both && !POINT_KINDS.some((k) => found.has(k))) return both.snap;

  // Lines compete by distance: the axis, a line in the model or a guide nearest the cursor wins (a
  // model line by a pixel), so pointing at an existing line while drawing lands on it rather than
  // sliding along the axis past it.
  const lines = LINE_KINDS.filter((k) => found.has(k));
  const nearest = (k: SnapKind) => found.get(k)!.px - (k === 'onEdge' ? 1 : 0);
  const keep = lines.reduce<SnapKind | null>((best, k) => (best === null || nearest(k) < nearest(best) ? k : best), null);
  for (const k of lines) if (k !== keep) found.delete(k);

  let best: Snap | null = null;
  for (const kind of SNAP_PRIORITY) {
    const c = found.get(kind);
    if (c) {
      best = c.snap;
      break;
    }
  }
  return constrainToPlane(best, input, model);
}

/**
 * Perpendicular lock: the point stays on the plane through the reference at right angles to the
 * edge. A hovered point is projected onto that plane; otherwise the ray meets it.
 */
function perpendicularSnap(found: Map<SnapKind, Candidate>, ray: Ray, ref: Vec3, normal: Vec3): Snap | null {
  const base = { kind: 'perpendicular' as const, from: ref, locked: true };
  const onPlane = (p: Vec3) => sub(p, scale(normal, dot(sub(p, ref), normal)));
  for (const k of POINT_KINDS) {
    const c = found.get(k);
    if (!c) continue;
    const point = onPlane(c.snap.point);
    if (distance(point, ref) > TOL) return { ...base, point };
  }
  const p = rayPlane(ray, makePlane(ref, normal));
  return p ? { ...base, point: p } : null;
}

const LINE_KINDS: readonly SnapKind[] = ['axis', 'onEdge', 'onGuide'];

/**
 * How far the cursor is from `p` along a line through it in direction `dir`, on screen: the part of
 * the cursor's offset that runs along the line as drawn (moving across the line does not count).
 * `size` sets the step used to find the line's direction on screen (in perspective it changes along
 * the line, so it is taken at `p`).
 */
function alongLinePx(projector: InferenceInput['projector'], cursor: [number, number], p: Vec3, dir: Vec3, size: number): number {
  const s = projector.toScreen(p);
  const step = Math.max(size * 0.01, TOL * 10);
  const t = projector.toScreen(add(p, scale(dir, step))) ?? projector.toScreen(sub(p, scale(dir, step)));
  if (!s || !t) return Infinity;
  const len = Math.hypot(t[0] - s[0], t[1] - s[1]);
  if (len < 1e-9) return Math.hypot(cursor[0] - s[0], cursor[1] - s[1]); // the line points at the eye
  return Math.abs(((cursor[0] - s[0]) * (t[0] - s[0]) + (cursor[1] - s[1]) * (t[1] - s[1])) / len);
}

const POINT_KINDS: readonly SnapKind[] = ['endpoint', 'origin', 'midpoint', 'centre', 'guideIntersection', 'guidePoint'];

/**
 * Arrow-key lock: the point stays on the line through the reference in the locked direction.
 * Hovering a point (an endpoint, say) gives that point's position along the line, so you can
 * lock to red and then pick "as far as that corner". Where the line crosses an edge or a guide
 * near the cursor (`crossing`), it stops on it (still locked); a point nearer the cursor wins, and
 * a point right on the line (the midpoint of the edge it crosses) is given as itself.
 */
function lockedSnap(found: Map<SnapKind, Candidate>, ray: Ray, ref: Vec3, lock: NonNullable<InferenceHints['lock']>, crossing: Candidate | null): Snap | null {
  const kind: SnapKind = lock.axis === undefined ? 'parallel' : 'axis';
  const base = { kind, axis: lock.axis, from: ref, locked: true };
  for (const k of POINT_KINDS) {
    const c = found.get(k);
    if (!c) continue;
    const point = add(ref, scale(lock.dir, dot(sub(c.snap.point, ref), lock.dir)));
    // A point that projects onto the start itself says nothing about the distance: ignore it.
    if (distance(point, ref) <= TOL) continue;
    // A point right on the locked line (the midpoint of the edge it crosses, say) is that point.
    if (distance(point, c.snap.point) <= TOL) return { ...c.snap, axis: lock.axis, from: ref, locked: true };
    // The crossing when it is nearer, or the same place (it says more: the edge it lands on).
    if (crossing && (crossing.px <= c.px || distance(point, crossing.snap.point) <= TOL)) return crossing.snap;
    return { ...base, point };
  }
  if (crossing) return crossing.snap;
  const on = closestRayLine(ray, ref, lock.dir);
  return on ? { ...base, point: on.point } : null;
}

function constrainToPlane(snap: Snap | null, input: InferenceInput, model: Model): Snap | null {
  const plane = input.hints?.plane;
  if (!plane) return snap;
  if (snap && snap.kind !== 'onFace' && snap.kind !== 'ground') {
    return Math.abs(signedDistance(plane, snap.point)) <= TOL ? snap : { ...snap, point: projectToPlane(plane, snap.point) };
  }
  if (snap?.kind === 'onFace' && snap.face !== undefined && planesCoincide(model.facePlane(snap.face), plane)) return snap;
  const p = rayPlane(input.ray, plane);
  return p ? { kind: 'onPlane', point: p } : snap;
}

/**
 * Whether a box can have anything within `reach` pixels of the cursor: the cursor is inside the
 * screen rectangle around its projected corners, grown by `reach`. A box with a corner behind
 * the camera always counts (its projection is not bounded by the corners'). An empty model never does.
 */
export function nearOnScreen(b: { min: Vec3; max: Vec3 } | null, projector: Projector, cursor: [number, number], reach: number): boolean {
  if (!b) return false;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < 8; i++) {
    const s = projector.toScreen([i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]]);
    if (!s) return true;
    x0 = Math.min(x0, s[0]);
    y0 = Math.min(y0, s[1]);
    x1 = Math.max(x1, s[0]);
    y1 = Math.max(y1, s[1]);
  }
  return cursor[0] >= x0 - reach && cursor[0] <= x1 + reach && cursor[1] >= y0 - reach && cursor[1] <= y1 + reach;
}

/** Intersection of two 3D lines if they actually meet (within tolerance) and are not parallel. */
export function intersectLines(p: Vec3, u: Vec3, q: Vec3, v: Vec3): Vec3 | null {
  const r = closestRayLine({ origin: q, dir: v }, p, u);
  if (!r) return null;
  const onOther = add(q, scale(v, r.t));
  return distance(r.point, onOther) <= TOL ? r.point : null;
}

function onSegment(x: Vec3, a: Vec3, b: Vec3): boolean {
  const ab = distance(a, b);
  return Math.abs(distance(a, x) + distance(x, b) - ab) <= TOL;
}
