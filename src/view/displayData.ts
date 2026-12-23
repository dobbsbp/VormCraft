import { cross, normalize, type Vec3 } from '../core/math/vec3';
import { facesWithCurveEdges, isEdgeShown, isSoftEdge } from '../core/model/surfaces';
import type { FaceId, HalfEdgeId, MaterialId, Model } from '../core/model/Model';

export { isSoftEdge };
import { triangulateFace } from '../core/triangulate';

/** A run of triangles drawn with one material (`null` = the default face colour). */
export interface DisplayGroup {
  /** First index (into `indices`) and number of indices. */
  start: number;
  count: number;
  material: MaterialId | null;
  /** Faces the person hid, drawn faded while hidden things are shown (last, after the rest). */
  hidden?: true;
}

/**
 * Everything the viewport draws, derived from the model. It is rebuilt after every model change
 * and never written back: picking resolves triangles and segments to model ids through it.
 */
export interface DisplayData {
  /** Vertex positions (xyz) for the face mesh; each face has its own vertices. */
  positions: Float32Array;
  /** Texture coordinates (uv) per vertex, in millimetres along the face (see `faceUVAxes`). */
  uvs: Float32Array;
  /** Three indices per triangle into `positions`. */
  indices: Uint32Array;
  /** Model face id of each triangle (index = triangle index from a raycast). */
  triangleFaces: Uint32Array;
  /** Triangles grouped by material, in order. */
  groups: DisplayGroup[];
  /** Two endpoints (6 floats) per visible edge, then per hidden edge when they are shown. */
  edgePositions: Float32Array;
  /** Model edge id (lower half-edge id of the pair) of each segment in `edgePositions`. */
  segmentEdges: Uint32Array;
  /** Segments from here on are hidden edges (drawn dashed); equal to the count when none are. */
  hiddenFrom: number;
}

/**
 * Directions on a face along which a texture runs (u across, v up): level faces use the red and
 * green axes; other faces run u level along the face and v up its slope, so textures such as
 * brick stand upright on walls.
 */
export function faceUVAxes(normal: Vec3): { u: Vec3; v: Vec3 } {
  if (Math.abs(normal[2]) > 0.999) return { u: [1, 0, 0], v: [0, 1, 0] };
  const u = normalize(cross([0, 0, 1], normal));
  return { u, v: cross(normal, u) };
}

/** `fallback`: paint for faces without their own (a group's paint). */
/**
 * With `showHidden`, edges hidden by the user come last (after `hiddenFrom`), to draw dashed and
 * pick, and hidden faces come last in a group of their own (`DisplayGroup.hidden`), drawn faded
 * and picked; otherwise hidden faces are left out.
 */
export function buildDisplayData(model: Model, fallback?: MaterialId, showHidden = false): DisplayData {
  const byMaterial = new Map<MaterialId | null, FaceId[]>();
  const hiddenFaces: FaceId[] = [];
  for (const f of model.faces.values()) {
    if (f.hidden) {
      if (showHidden) hiddenFaces.push(f.id);
      continue;
    }
    const key = f.material ?? fallback ?? null;
    if (!byMaterial.has(key)) byMaterial.set(key, []);
    byMaterial.get(key)!.push(f.id);
  }
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const triangleFaces: number[] = [];
  const groups: DisplayGroup[] = [];
  const runs: [MaterialId | null, FaceId[], boolean][] = [...byMaterial].map(([m, faces]) => [m, faces, false]);
  if (hiddenFaces.length) runs.push([null, hiddenFaces, true]);
  for (const [material, faces, hidden] of runs) {
    const start = indices.length;
    for (const f of faces) {
      const { u, v } = faceUVAxes(model.face(f).normal);
      const local = new Map<number, number>();
      for (const tri of triangulateFace(model, f)) {
        for (const vid of tri) {
          let i = local.get(vid);
          if (i === undefined) {
            const p = model.pos(vid);
            i = positions.length / 3;
            local.set(vid, i);
            positions.push(p[0], p[1], p[2]);
            uvs.push(p[0] * u[0] + p[1] * u[1] + p[2] * u[2], p[0] * v[0] + p[1] * v[1] + p[2] * v[2]);
          }
          indices.push(i);
        }
        triangleFaces.push(f);
      }
    }
    groups.push({ start, count: indices.length - start, material, ...(hidden ? { hidden: true as const } : {}) });
  }
  const edgePositions: number[] = [];
  const segmentEdges: number[] = [];
  const curvedFaces = facesWithCurveEdges(model);
  const hidden: HalfEdgeId[] = [];
  for (const e of model.edges()) {
    if (!isEdgeShown(model, e, curvedFaces)) {
      if (showHidden && model.he(e).hidden && !isSoftEdge(model, e, curvedFaces)) hidden.push(e);
      continue;
    }
    edgePositions.push(...model.pos(model.he(e).origin), ...model.pos(model.dest(e)));
    segmentEdges.push(e);
  }
  const hiddenFrom = segmentEdges.length;
  for (const e of hidden) {
    edgePositions.push(...model.pos(model.he(e).origin), ...model.pos(model.dest(e)));
    segmentEdges.push(e);
  }
  return {
    positions: Float32Array.from(positions),
    uvs: Float32Array.from(uvs),
    indices: Uint32Array.from(indices),
    triangleFaces: Uint32Array.from(triangleFaces),
    groups,
    edgePositions: Float32Array.from(edgePositions),
    segmentEdges: Uint32Array.from(segmentEdges),
    hiddenFrom,
  };
}

/** Triangles of a single face, as flat xyz positions (for the hover/selection overlay). */
export function faceTriangles(model: Model, face: FaceId): Float32Array {
  const out: number[] = [];
  for (const tri of triangulateFace(model, face)) for (const v of tri) out.push(...model.pos(v));
  return Float32Array.from(out);
}

/** Outline segments of a face (all of its loops), as flat xyz pairs. */
export function faceOutline(model: Model, face: FaceId): Float32Array {
  const out: number[] = [];
  for (const h of model.faceHalfEdges(face)) out.push(...model.pos(model.he(h).origin), ...model.pos(model.dest(h)));
  return Float32Array.from(out);
}

export function edgeSegment(model: Model, edge: HalfEdgeId): Float32Array {
  return Float32Array.from([...model.pos(model.he(edge).origin), ...model.pos(model.dest(edge))]);
}
