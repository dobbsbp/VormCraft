import Module, { type Manifold, type ManifoldToplevel, type Mesh64 } from 'manifold-3d';
import { makePlane, toPlane2D, type Plane } from '../math/plane';
import { SpatialHash } from '../math/spatialHash';
import { scale, type Vec3 } from '../math/vec3';
import type { FaceId, HalfEdgeId, MaterialId, Model, VertexId } from '../model/Model';
import { assembleFaces, traceLoops } from '../model/region';
import { triangulateFaces } from '../triangulate';

let kernel: ManifoldToplevel | null = null;

/**
 * Load the Manifold WebAssembly module. Call once at startup (and in test setup). Bundled apps
 * pass the URL their bundler serves `manifold.wasm` from; Node finds it next to the package.
 */
export async function initBooleanKernel(opts: { wasmUrl?: string } = {}): Promise<void> {
  if (kernel) return;
  const { wasmUrl } = opts;
  const wasm = await Module(wasmUrl ? { locateFile: () => wasmUrl } : undefined);
  wasm.setup();
  kernel = wasm;
}

export const booleanKernelReady = (): boolean => kernel !== null;

function getKernel(): ManifoldToplevel {
  if (!kernel) throw new Error('Boolean kernel is not initialised: call initBooleanKernel() first');
  return kernel;
}

export type BooleanOp = 'union' | 'subtract' | 'intersect';

/** A closed solid given as faces of some model (the target model, or a scratch model for tools). */
export interface SolidRef {
  model: Model;
  faces: Iterable<FaceId>;
}

function toManifold(solid: SolidRef, faceIdOf: (f: FaceId) => number): Manifold {
  const k = getKernel();
  const tri = triangulateFaces(solid.model, solid.faces);
  // Positions straight from the model in double precision (tri.positions is float32, for display).
  const positions = new Float64Array(tri.vertexIds.length * 3);
  tri.vertexIds.forEach((v, i) => positions.set(solid.model.pos(v), i * 3));
  const mesh = new k.Mesh64({
    numProp: 3,
    vertProperties: positions,
    triVerts: tri.indices,
    faceID: Uint32Array.from(tri.faceIds, faceIdOf),
  });
  // manifold-3d 4 throws a ManifoldError for an invalid mesh (3.x returned one with a bad status).
  let m: Manifold;
  try {
    m = new k.Manifold(mesh);
  } catch (err) {
    if (err instanceof k.ManifoldError) throw new Error(`Solid is not a valid manifold (${err.code}); run the watertight check`);
    throw err;
  }
  const status = m.status();
  if (status !== 'NoError') {
    m.delete();
    throw new Error(`Solid is not a valid manifold (${status}); run the watertight check`);
  }
  return m;
}

/** Volume of a solid computed by Manifold (used for containment checks). */
export function manifoldVolume(op: BooleanOp | null, a: SolidRef, b?: SolidRef): number {
  return withManifolds((keep) => {
    const ma = keep(toManifold(a, (f) => f));
    if (!op || !b) return ma.volume();
    return keep(applyOp(ma, keep(toManifold(b, (f) => f)), op)).volume();
  });
}

/**
 * Run `fn`, freeing every Manifold object it keeps when it ends, also when it throws (they live
 * in WebAssembly memory, which the garbage collector does not free).
 */
function withManifolds<T>(fn: (keep: (m: Manifold) => Manifold) => T): T {
  const made: Manifold[] = [];
  try {
    return fn((m) => {
      made.push(m);
      return m;
    });
  } finally {
    for (const m of made) m.delete();
  }
}

function applyOp(a: Manifold, b: Manifold, op: BooleanOp): Manifold {
  if (op === 'union') return a.add(b);
  if (op === 'subtract') return a.subtract(b);
  return a.intersect(b);
}

/** The result would have two faces back to back (or more than two faces on one edge), which the model cannot hold. */
export class NonManifoldResult extends Error {
  constructor() {
    super('That would leave two faces back to back, which VormCraft cannot model. Try a slightly different distance.');
  }
}

export interface BooleanResult {
  /** Faces of the result in the target model. */
  faces: FaceId[];
  /** Target-model face id assigned to each tool face (the id is only present if that face survived). */
  toolFaceIds: Map<FaceId, FaceId>;
  /** Vertices created by the boolean (not snapped to existing target vertices). */
  newVertices: VertexId[];
}

/**
 * Replace the closed solid `targetFaces` in `model` by `target op tool`. Faces that survive keep their
 * ids (Manifold carries face ids through), so selection and neighbours stay meaningful. Result
 * vertices are snapped back to the exact original vertices (keeping their ids); new vertices are
 * Manifold's own, in double precision.
 */
export function booleanInPlace(model: Model, targetFaces: ReadonlySet<FaceId>, tool: SolidRef, op: BooleanOp): BooleanResult {
  const toolFaces = [...tool.faces];
  const toolFaceIds = new Map(toolFaces.map((f) => [f, model.newId()]));
  const planes = new Map<number, Plane>();
  const normals = new Map<number, Vec3>();
  for (const f of targetFaces) {
    planes.set(f, model.facePlane(f));
    normals.set(f, model.face(f).normal);
  }
  // Subtraction turns the tool inside out, so its faces come back facing the other way.
  const flip = op === 'subtract' ? -1 : 1;
  for (const f of toolFaces) {
    const n = scale(tool.model.face(f).normal, flip);
    planes.set(toolFaceIds.get(f)!, makePlane(tool.model.facePlane(f).origin, n));
    normals.set(toolFaceIds.get(f)!, n);
  }

  const out = withManifolds((keep) => {
    const a = keep(toManifold({ model, faces: targetFaces }, (f) => f));
    const b = keep(toManifold({ model: tool.model, faces: toolFaces }, (f) => toolFaceIds.get(f)!));
    return keep(applyOp(a, b, op)).getMesh64();
  });

  const oldEdges: HalfEdgeId[] = [];
  const snap = new SpatialHash<VertexId>();
  for (const f of targetFaces) {
    for (const h of model.faceHalfEdges(f)) {
      oldEdges.push(h);
      const v = model.he(h).origin;
      snap.insert(model.pos(v), v);
    }
  }
  const materials = new Map<number, MaterialId>();
  const hidden = new Map<number, number>();
  for (const f of targetFaces) {
    const m = model.face(f).material;
    if (m !== undefined) materials.set(f, m);
    const h = model.face(f).hidden;
    if (h) hidden.set(f, h);
  }
  const saved = [...targetFaces].map((f) => ({ id: f, rings: model.faceVertexLoops(f), normal: model.face(f).normal, material: model.face(f).material, hidden: model.face(f).hidden }));
  for (const f of targetFaces) model.removeFace(f);
  const newVertices: VertexId[] = [];
  const faces: FaceId[] = [];
  try {
    rebuildFaces(model, out, planes, normals, snap, materials, hidden, newVertices, faces);
  } catch (err) {
    // Whatever went wrong, put the solid back as it was: take out the faces already made, then
    // the edges and vertices only they used.
    const made = faces.flatMap((f) => model.faceHalfEdges(f));
    for (const f of faces) model.removeFace(f);
    for (const s of saved) model.addFace(s.rings[0], s.rings.slice(1), { id: s.id, normal: s.normal, material: s.material, hidden: s.hidden });
    model.purgeFree(made);
    for (const v of newVertices) model.removeVertexIfIsolated(v);
    throw err;
  }
  model.purgeFree(oldEdges);
  return { faces, newVertices, toolFaceIds };
}

function rebuildFaces(
  model: Model,
  mesh: Mesh64,
  planes: Map<number, Plane>,
  normals: Map<number, Vec3>,
  snap: SpatialHash<VertexId>,
  materials: Map<number, MaterialId>,
  /** Faces hidden before, with their hide sets (their pieces stay hidden). */
  hidden: ReadonlyMap<number, number>,
  newVertices: VertexId[],
  /** Filled with the faces made, as they are made (so a failure part-way can take them out). */
  faces: FaceId[],
): void {
  const np = mesh.numProp;
  const nVerts = mesh.vertProperties.length / np;
  const nTris = mesh.triVerts.length / 3;
  const faceID = mesh.faceID;


  // Manifold may list one vertex more than once (`mergeFromVert` → `mergeToVert`): use one.
  const root = new Int32Array(nVerts).map((_, i) => i);
  for (let k = 0; k < (mesh.mergeFromVert?.length ?? 0); k++) root[mesh.mergeFromVert[k]] = mesh.mergeToVert[k];
  // Other result vertices at the same spot are different vertices: parts touching along an edge
  // or at a point. Each keeps a vertex of its own (the model's existing ones first), so every part
  // stays a proper solid.
  const used = new Set<VertexId>();
  const vid: VertexId[] = new Array(nVerts);
  const assign = (i: number): VertexId => {
    const p: Vec3 = [mesh.vertProperties[i * np], mesh.vertProperties[i * np + 1], mesh.vertProperties[i * np + 2]];
    const free = (q: Vec3) => snap.findAll(q).find((v) => !used.has(v));
    const existing = free(p);
    if (existing !== undefined) return existing;
    // Points come back in double precision (Mesh64), exact enough to use as they are: re-solving
    // them from their planes, as was needed with float32, moved none by more than 1e-11 mm.
    const v = model.addVertex(p);
    newVertices.push(v);
    snap.insert(p, v);
    return v;
  };
  for (let i = 0; i < nVerts; i++) {
    if (root[i] !== i) continue;
    vid[i] = assign(i);
    used.add(vid[i]);
  }
  for (let i = 0; i < nVerts; i++) if (root[i] !== i) vid[i] = vid[root[i]];

  // Boundary edges of each face-id group: directed triangle edges whose reverse is not in the group.
  const groups = new Map<number, Map<string, [VertexId, VertexId]>>();
  for (let t = 0; t < nTris; t++) {
    const [a, b, c] = [0, 1, 2].map((k) => vid[mesh.triVerts[t * 3 + k]]);
    if (a === b || b === c || c === a) continue;
    let g = groups.get(faceID[t]);
    if (!g) groups.set(faceID[t], (g = new Map()));
    for (const [x, y] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const rev = `${y}>${x}`;
      if (g.has(rev)) g.delete(rev);
      else g.set(`${x}>${y}`, [x, y]);
    }
  }

  // Touching parts have vertices of their own (above), so an edge used twice in one direction
  // means faces back to back, which the model cannot hold: refuse before changing anything.
  const owner = new Set<string>();
  for (const edges of groups.values()) {
    for (const k of edges.keys()) {
      if (owner.has(k)) throw new NonManifoldResult();
      owner.add(k);
    }
  }
  for (const [id, edges] of groups) {
    if (edges.size === 0) continue;
    const plane = planes.get(id);
    if (!plane) throw new Error(`Boolean result has unknown face id ${id}`);
    const pos2 = (v: VertexId) => toPlane2D(plane, model.pos(v));
    const { faces: rings } = assembleFaces(traceLoops([...edges.values()], pos2), pos2);
    rings.forEach((r, i) => {
      const reuse = i === 0 && !model.faces.has(id);
      faces.push(model.addFace(r.outer, r.holes, { normal: normals.get(id), id: reuse ? id : undefined, material: materials.get(id), hidden: hidden.get(id) }));
    });
  }
}
