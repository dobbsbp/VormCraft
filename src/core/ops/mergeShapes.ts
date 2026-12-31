import { booleanInPlace, manifoldVolume, type SolidRef } from '../boolean/manifold';
import { fromPlane2D, planesCoincide, toPlane2D } from '../math/plane';
import { closestOnSegment, dist2, intersectSegments, pointInRegion, type Vec2 } from '../math/polygon2d';
import { TOL } from '../math/tolerance';
import { add, dot, length, scale, sub } from '../math/vec3';
import type { FaceId, HalfEdgeId, Model, VertexId } from '../model/Model';
import { assembleFaces, traceLoops } from '../model/region';
import { mergeCoplanarFaces, removeCollinearVertices, retagCurves, type CurveCandidate } from './cleanup';
import { extractGeometry } from './group';
import { orientSolidsOutward } from './orient';
import { tr } from '../../i18n';

/** Thrown when the selected shapes cannot be merged (the message says why). */
export class MergeError extends Error {}

/**
 * The shapes the given faces belong to: closed solids (each whole; a face of one of several
 * touching parts brings in all of them, each as a solid of its own) and flat faces that are not
 * part of a closed solid.
 */
export function shapesOf(model: Model, faces: Iterable<FaceId>): { solids: Set<FaceId>[]; flat: FaceId[] } {
  const solids: Set<FaceId>[] = [];
  const flat: FaceId[] = [];
  const seen = new Set<FaceId>();
  for (const f of faces) {
    if (seen.has(f) || !model.faces.has(f)) continue;
    const shell = model.connectedFaces(f);
    if (model.isClosed(shell)) {
      // Touching parts count as one object, but each part is a solid of its own.
      for (const g of shell) {
        if (seen.has(g)) continue;
        const part = model.connectedFaces(g, false);
        solids.push(part);
        for (const p of part) seen.add(p);
      }
    } else {
      flat.push(f);
      seen.add(f);
    }
  }
  return { solids, flat };
}

/**
 * Join closed solids into one (a boolean union): where they overlap the faces inside are removed,
 * where they touch face to face the touching faces go, and faces left lying in one plane are
 * merged. Returns the faces of the result.
 */
export function unifySolids(model: Model, solids: readonly Set<FaceId>[]): FaceId[] {
  if (solids.length < 2) throw new MergeError(tr('Select at least two solids to unify'));
  const curves = new Map<number, CurveCandidate>();
  for (const shell of solids) {
    for (const f of shell) {
      for (const h of model.faceHalfEdges(f)) {
        const c = model.he(h).curve;
        if (c !== null && !curves.has(c)) curves.set(c, { ...model.curves.get(c)! });
      }
    }
  }
  let target = new Set(solids[0]);
  for (const shell of solids.slice(1)) {
    const tool = extractGeometry(model, shell, []);
    const result = booleanInPlace(model, target, { model: tool, faces: [...tool.faces.keys()] }, 'union');
    const toolFaces = [...result.toolFaceIds.values()].filter((f) => model.faces.has(f));
    const touched = new Set<VertexId>(result.newVertices);
    mergeCoplanarFaces(model, toolFaces, touched);
    removeCollinearVertices(model, touched);
    target = new Set();
    for (const f of [...result.faces, ...toolFaces]) {
      if (model.faces.has(f) && !target.has(f)) for (const g of model.connectedFaces(f)) target.add(g);
    }
  }
  // Circles whose curve went with an extracted solid come back as new curves.
  const candidates = [...curves.values()].map((c) => (model.curves.has(c.id) ? c : { ...c, scratch: true as const }));
  retagCurves(model, target, candidates);
  return [...target];
}

/** The circles (true-curve tags) on the edges of some faces, copied so they can be put back after a boolean. */
function curvesOf(model: Model, faces: Iterable<FaceId>): CurveCandidate[] {
  const curves = new Map<number, CurveCandidate>();
  for (const f of faces) {
    for (const h of model.faceHalfEdges(f)) {
      const c = model.he(h).curve;
      if (c !== null && !curves.has(c)) curves.set(c, { ...model.curves.get(c)! });
    }
  }
  return [...curves.values()];
}

/** Every face of `model` when they are all closed solids (one or more), else why not. */
function solidFaces(model: Model, what: string): FaceId[] {
  const faces = [...model.faces.keys()];
  const { solids, flat } = shapesOf(model, faces);
  if (solids.length === 0 || flat.length) throw new MergeError(tr('The {what} is not a closed solid (it has open edges or loose faces), so it cannot be cut. Run the watertight check to find the gaps.', { what }));
  return faces;
}

/**
 * Subtract (cut the tool away from the target) or intersect (keep only the space both fill) two
 * closed solids, each in a model of its own. `target` is changed in place and `tool` is left as it
 * was, except that an inside-out solid in either is turned the right way first. Cut faces lying
 * level with a neighbour are merged, true circle edges are kept. Throws a
 * MergeError when the shapes do not overlap or nothing would be left. Returns the result's faces.
 */
export function cutSolids(target: Model, tool: Model, op: 'subtract' | 'intersect'): FaceId[] {
  const targetFaces = solidFaces(target, op === 'subtract' ? tr('shape to cut from') : tr('first shape'));
  const toolFaces = solidFaces(tool, op === 'subtract' ? tr('shape to cut away') : tr('second shape'));
  // An inside-out solid would count as a hole: turn it the right way first (face ids are kept).
  orientSolidsOutward(target);
  orientSolidsOutward(tool);
  const a: SolidRef = { model: target, faces: targetFaces };
  const b: SolidRef = { model: tool, faces: toolFaces };
  const volA = manifoldVolume(null, a);
  const volB = manifoldVolume(null, b);
  const common = manifoldVolume('intersect', a, b);
  // Shapes only touching (or apart) share no volume: a cut there would change nothing.
  const tiny = Math.max(1e-9 * Math.min(volA, volB), 1e-6);
  if (common <= tiny) {
    throw new MergeError(
      op === 'subtract'
        ? tr('Those shapes do not overlap, so there is nothing to cut away. Move the shape to cut away into the other shape first.')
        : tr('Those shapes do not overlap, so they have no space in common to keep.'),
    );
  }
  if (op === 'subtract' && volA - common <= tiny) throw new MergeError(tr('The shape to cut away covers the whole other shape, so nothing would be left.'));

  // Circles of the target keep their ids; the tool's come from another model, so they are added
  // as new curves where an edge still matches them.
  const candidates = [...curvesOf(target, targetFaces), ...curvesOf(tool, toolFaces).map((c) => ({ ...c, scratch: true as const }))];
  const result = booleanInPlace(target, new Set(targetFaces), b, op);
  const fromTool = [...result.toolFaceIds.values()].filter((f) => target.faces.has(f));
  const touched = new Set<VertexId>(result.newVertices);
  mergeCoplanarFaces(target, fromTool, touched);
  removeCollinearVertices(target, touched);
  const faces = new Set([...target.faces.keys()]);
  if (faces.size === 0) throw new MergeError(tr('Nothing would be left of the shapes.'));
  const known = candidates.map((c) => (c.scratch || target.curves.has(c.id) ? c : { ...c, scratch: true as const }));
  retagCurves(target, faces, [...known, ...slidCircles(target, faces, known)]);
  return [...faces];
}

/**
 * A cylinder cut by a flat face leaves its circle at a new height (the rim of a drilled hole):
 * each known circle moved along its axis to every height where result vertices lie on it.
 */
function slidCircles(model: Model, faces: Iterable<FaceId>, circles: readonly CurveCandidate[]): CurveCandidate[] {
  const vertices = new Set<VertexId>();
  for (const f of faces) for (const ring of model.faceVertexLoops(f)) for (const v of ring) vertices.add(v);
  const out: CurveCandidate[] = [];
  for (const c of circles) {
    const heights = new Map<number, number>();
    for (const v of vertices) {
      const rel = sub(model.pos(v), c.center);
      const d = dot(rel, c.normal);
      const r = length(sub(rel, scale(c.normal, d)));
      if (Math.abs(r - c.radius) <= TOL * 10 && Math.abs(d) > TOL) heights.set(Math.round(d / TOL), d);
    }
    for (const d of heights.values()) out.push({ ...c, center: add(c.center, scale(c.normal, d)), scratch: true });
  }
  return out;
}

/**
 * Merge flat faces lying in one plane into the region they cover together: overlapping or
 * touching faces become one face (holes kept where nothing covers them), faces apart stay apart.
 * The result faces the way the first face does and takes its paint. Returns the new faces.
 */
export function mergeFlatFaces(model: Model, faces: readonly FaceId[]): FaceId[] {
  if (faces.length < 2) throw new MergeError(tr('Select at least two flat faces to merge'));
  const plane = model.facePlane(faces[0]);
  const { normal, material } = model.face(faces[0]);
  const hidden = faces.every((f) => model.face(f).hidden) ? model.face(faces[0]).hidden : undefined;
  for (const f of faces) {
    if (!planesCoincide(plane, model.facePlane(f))) throw new MergeError(tr('Flat faces can only be merged when they lie in one plane'));
  }

  // Each face's region in the plane, wound counter-clockwise (outer) about the first face's normal.
  const regions = faces.map((f) => {
    const flip = dot(model.face(f).normal, normal) < 0;
    const rings = model.faceVertexLoops(f).map((r) => {
      const ring = r.map((v) => toPlane2D(plane, model.pos(v)));
      return flip ? ring.reverse() : ring;
    });
    return { outer: rings[0], holes: rings.slice(1) };
  });
  const covered = (p: Vec2) => regions.some((r) => pointInRegion(p, r.outer, r.holes) === 'inside');

  const segments: [Vec2, Vec2][] = [];
  for (const r of regions) for (const ring of [r.outer, ...r.holes]) ring.forEach((a, i) => segments.push([a, ring[(i + 1) % ring.length]]));

  // Cut every segment where others cross or touch it; keep the pieces with the merged region on
  // their left only (its boundary), directed so the region stays on the left.
  const boundary = new Map<string, [Vec2, Vec2]>();
  const key = (p: Vec2) => `${Math.round(p[0] / TOL)},${Math.round(p[1] / TOL)}`;
  for (const [a, b] of segments) {
    const cuts: Vec2[] = [a, b];
    for (const [c, d] of segments) for (const p of intersectSegments(a, b, c, d)) if (!cuts.some((q) => dist2(p, q) <= TOL)) cuts.push(p);
    cuts.sort((p, q) => closestOnSegment(p, a, b).t - closestOnSegment(q, a, b).t);
    for (let i = 0; i + 1 < cuts.length; i++) {
      const [p, q] = [cuts[i], cuts[i + 1]];
      const len = dist2(p, q);
      if (len <= TOL) continue;
      const eps = Math.min(len / 4, 1e-3 * Math.max(1, len), 0.05);
      const mid: Vec2 = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
      const left: Vec2 = [mid[0] - ((q[1] - p[1]) / len) * eps, mid[1] + ((q[0] - p[0]) / len) * eps];
      const right: Vec2 = [mid[0] + ((q[1] - p[1]) / len) * eps, mid[1] - ((q[0] - p[0]) / len) * eps];
      const inLeft = covered(left);
      if (inLeft === covered(right)) continue;
      const piece: [Vec2, Vec2] = inLeft ? [p, q] : [q, p];
      boundary.set(`${key(piece[0])}>${key(piece[1])}`, piece);
    }
  }
  if (boundary.size === 0) throw new MergeError(tr('Those faces cover no area together'));

  const released: HalfEdgeId[] = faces.flatMap((f) => model.faceHalfEdges(f));
  for (const f of faces) model.removeFace(f);
  const vertex = (p: Vec2) => model.vertexAt(fromPlane2D(plane, p));
  const edges = [...boundary.values()].map(([p, q]) => [vertex(p), vertex(q)] as const).filter(([a, b]) => a !== b);
  const pos2 = (v: VertexId) => toPlane2D(plane, model.pos(v));
  const { faces: rings } = assembleFaces(traceLoops(edges, pos2), pos2);
  const merged = rings.map((r, i) => model.addFace(r.outer, r.holes, { normal, id: i === 0 ? faces[0] : undefined, material, hidden }));
  model.purgeFree(released);
  const touched = new Set<VertexId>(merged.flatMap((f) => model.faceVertexLoops(f).flat()));
  removeCollinearVertices(model, touched);
  return merged.filter((f) => model.faces.has(f));
}
