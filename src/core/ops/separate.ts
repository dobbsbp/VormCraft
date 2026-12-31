import { volume } from '../check/measure';
import { TOL } from '../math/tolerance';
import { dot, normalize, sub, type Vec3 } from '../math/vec3';
import type { FaceId, HalfEdgeId, Model, VertexId } from '../model/Model';
import { mergeCoplanarFaces, removeCollinearVertices } from './cleanup';
import { extractGeometry } from './group';
import { tr } from '../../i18n';

/** Why a part cannot be made a solid of its own (shown to the person as it is). */
export class SeparateError extends Error {}

/**
 * The part of a solid a face belongs to, for Make Separate Solid: the faces reached from `face`
 * without crossing an edge of a hole in a face (where a shape pulled out of a face, or pushed
 * into it, meets that face). A box pulled up from the top of another gives its top and walls.
 * Null when nothing stops the spread (the whole solid).
 */
export function partOfSolid(model: Model, face: FaceId): Set<FaceId> | null {
  const shell = model.connectedFaces(face, false);
  // Every edge (both halves) on a hole of a face of the solid.
  const holeEdges = new Set<HalfEdgeId>();
  for (const f of shell) {
    for (const l of model.face(f).holes) {
      for (const h of model.loopHalfEdges(l)) holeEdges.add(h).add(model.he(h).twin);
    }
  }
  const part = new Set<FaceId>([face]);
  const todo = [face];
  while (todo.length) {
    const f = todo.pop()!;
    for (const h of model.faceHalfEdges(f)) {
      if (holeEdges.has(h)) continue;
      const loop = model.he(model.he(h).twin).loop;
      if (loop === null) continue;
      const g = model.loop(loop).face;
      if (!part.has(g)) {
        part.add(g);
        todo.push(g);
      }
    }
  }
  return part.size < shell.size ? part : null;
}

/** Newell normal of a ring of points (not normalised). */
function ringNormal(points: readonly Vec3[]): Vec3 {
  let n: Vec3 = [0, 0, 0];
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    n = [n[0] + (a[1] - b[1]) * (a[2] + b[2]), n[1] + (a[2] - b[2]) * (a[0] + b[0]), n[2] + (a[0] - b[0]) * (a[1] + b[1])];
  }
  return n;
}

/**
 * Make Separate Solid: take `faces` (part of one closed solid: a box pulled up from the top of
 * another, say) out of the solid into a model of its own, closing both where they met. Where they
 * met must be flat (each loop of edges between the part and the rest lies in a plane). The rest
 * stays in `model`, its cut closed by a face that joins the faces it lies flush with. Returns the
 * new model (to become a group). Throws SeparateError (and leaves `model` as it was) when it
 * cannot be done.
 */
export function separateSolid(model: Model, faces: Iterable<FaceId>): Model {
  const part = new Set([...faces].filter((f) => model.faces.has(f)));
  if (!part.size) throw new SeparateError(tr('Select a face of the part to make separate'));
  const first = part.values().next().value as FaceId;
  const shell = model.connectedFaces(first, false);
  if (![...part].every((f) => shell.has(f))) throw new SeparateError(tr('Select faces of one solid only'));
  if (!model.isClosed(shell)) throw new SeparateError(tr('Only part of a closed solid can be made separate: this shape is not closed'));
  if (part.size === shell.size) throw new SeparateError(tr('That is the whole solid. Select only the part to make separate (or click one of its faces)'));

  // The edges where the part meets the rest, as the part's half-edges, chained into loops.
  const border = new Map<VertexId, HalfEdgeId>();
  for (const f of part) {
    for (const h of model.faceHalfEdges(f)) {
      const twinLoop = model.he(model.he(h).twin).loop;
      if (twinLoop !== null && !part.has(model.loop(twinLoop).face)) {
        if (border.has(model.he(h).origin)) throw new SeparateError(tr('Where this part meets the rest is not a simple outline: select its faces exactly'));
        border.set(model.he(h).origin, h);
      }
    }
  }
  const loops: VertexId[][] = [];
  const left = new Map(border);
  for (const [start] of border) {
    if (!left.has(start)) continue;
    const ring: VertexId[] = [];
    let v = start;
    while (left.has(v)) {
      const h = left.get(v)!;
      left.delete(v);
      ring.push(v);
      v = model.he(model.he(h).twin).origin;
    }
    if (v !== start) throw new SeparateError(tr('Where this part meets the rest is not a closed outline: select its faces exactly'));
    loops.push(ring);
  }
  for (const ring of loops) {
    const pts = ring.map((v) => model.pos(v));
    const n = normalize(ringNormal(pts));
    if (!Number.isFinite(n[0]) || pts.some((p) => Math.abs(dot(sub(p, pts[0]), n)) > TOL)) {
      throw new SeparateError(tr('Where this part meets the rest is not flat, so it cannot be closed with a face. Select faces whose edge with the rest lies flat'));
    }
  }

  const work = model.clone();
  const out = extractGeometry(work, part, []);
  // The rest: each cut closed with a face running the part's way round (the part's half-edges are
  // gone, so those are free), then joined to the faces it lies flush with.
  const caps: FaceId[] = [];
  const touched = new Set<VertexId>();
  try {
    for (const ring of loops) caps.push(work.addFace(ring));
    mergeCoplanarFaces(work, caps, touched);
    removeCollinearVertices(work, touched);
    // The part: closed the other way round.
    const partCaps: FaceId[] = [];
    for (const ring of loops) {
      const mine = ring.map((v) => out.findVertex(model.pos(v)));
      if (mine.some((v) => v === undefined)) throw new Error('lost a vertex');
      partCaps.push(out.addFace([...(mine as VertexId[])].reverse()));
    }
    const partTouched = new Set<VertexId>();
    mergeCoplanarFaces(out, partCaps, partTouched);
    removeCollinearVertices(out, partTouched);
  } catch {
    throw new SeparateError(tr('This part could not be closed off from the rest'));
  }
  // Both must be closed: the rest (from a face of the solid that stayed, which keeps its id) and the part.
  const stayed = [...shell].find((f) => !part.has(f) && work.faces.has(f));
  const closed = (m: Model, from: FaceId) => m.isClosed(m.connectedFaces(from, false));
  if (stayed === undefined || !closed(work, stayed) || [...out.faces.keys()].some((f) => !closed(out, f))) {
    throw new SeparateError(tr('This part could not be closed off from the rest'));
  }
  if (volume(out, new Set(out.faces.keys())) <= 0) {
    throw new SeparateError(tr('That is a hole in the solid (a pocket pushed in), not a part sticking out: there is nothing to make separate'));
  }
  model.copyFrom(work);
  return out;
}
