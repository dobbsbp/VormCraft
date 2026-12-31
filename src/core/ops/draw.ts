import { fromPlane2D, planesCoincide, signedDistance, toPlane2D, type Plane } from '../math/plane';
import { boxOf, interiorPoint, pointInPolygon, pointInRegion, signedArea, type Vec2 } from '../math/polygon2d';
import { TOL } from '../math/tolerance';
import { distance, dot, newellNormal, scale, type Vec3 } from '../math/vec3';
import type { CurveId, FaceId, Model } from '../model/Model';
import { drawEdges } from './edges';
import { imprintSegments, loopSegments } from './imprint';
import { tr } from '../../i18n';

export interface DrawResult {
  /** Every face created or reshaped by the drawing. */
  faces: FaceId[];
  /** The face enclosed by the drawn outline, if one was formed. */
  inner: FaceId | undefined;
}

/** Rectangle corners on a plane, from a corner along u (width) and v (length). Either may be negative. */
export function rectanglePoints(plane: Plane, corner: Vec3, width: number, length: number): Vec3[] {
  const [x, y] = toPlane2D(plane, corner);
  const pts = [
    fromPlane2D(plane, [x, y]),
    fromPlane2D(plane, [x + width, y]),
    fromPlane2D(plane, [x + width, y + length]),
    fromPlane2D(plane, [x, y + length]),
  ];
  return width * length < 0 ? pts.reverse() : pts;
}

/** Regular polygon inscribed in a circle, CCW about the plane normal, first vertex `startAngle` from u. */
export function circlePoints(plane: Plane, center: Vec3, radius: number, segments: number, startAngle = 0): Vec3[] {
  const [cx, cy] = toPlane2D(plane, center);
  const pts: Vec3[] = [];
  for (let i = 0; i < segments; i++) {
    const a = startAngle + (2 * Math.PI * i) / segments;
    pts.push(fromPlane2D(plane, [cx + radius * Math.cos(a), cy + radius * Math.sin(a)]));
  }
  return pts;
}

/**
 * Which faces lying in the drawing plane come near the outline (their boxes overlap or touch): one
 * facing the same way as the plane, one facing the other way (the underside of a solid).
 */
function facesInPlane(model: Model, plane: Plane, poly2: readonly Vec2[]): { same: FaceId[]; opposite: boolean } {
  const box = boxOf(poly2);
  const same: FaceId[] = [];
  let opposite = false;
  for (const f of model.faces.keys()) {
    const fp = model.facePlane(f);
    if (!planesCoincide(fp, plane)) continue;
    const b = boxOf(model.faceVertexLoops(f)[0].map((v) => toPlane2D(plane, model.pos(v))));
    if (b.minX > box.maxX + TOL || b.maxX < box.minX - TOL || b.minY > box.maxY + TOL || b.maxY < box.minY - TOL) continue;
    if (dot(fp.normal, plane.normal) > 0) same.push(f);
    else opposite = true;
  }
  return { same, opposite };
}

/**
 * Draw a closed outline. On a host face it is imprinted (splitting the face); otherwise it becomes
 * a new face whose normal is the plane normal.
 *
 * With `through` (the drawing tools, unless Shift is held), an outline that crosses or overlaps
 * other faces in its plane is drawn through them as the Line tool would draw it: they are split
 * where it crosses them and the outline's own area is filled too, so two overlapping rectangles
 * give three faces. Without it, an outline started on a face stays on that face (clipped to it),
 * and one started beside it lies over it as a face of its own. Faces in the plane that face the
 * other way (the underside of a solid standing there) are never cut: the outline then becomes a
 * face of its own as before.
 */
export function drawPolygon(model: Model, plane: Plane, points: readonly Vec3[], opts: { hostFace?: FaceId; curve?: CurveId; through?: boolean } = {}): DrawResult {
  if (points.length < 3) throw new Error(tr('A polygon needs at least 3 points'));
  const poly2 = points.map((p) => toPlane2D(plane, p));
  if (Math.abs(signedArea(poly2)) <= TOL * TOL) throw new Error(tr('Polygon has no area'));
  if (opts.through) {
    const near = facesInPlane(model, plane, poly2);
    if (near.same.length && !near.opposite) {
      // Drawn on a copy first: an outline running off the face of a solid would make a flap on
      // the solid's edge (three faces at one edge), so there it stays on the face, as without.
      const work = model.clone();
      const regions = near.same.map((f) => work.faceVertexLoops(f).map((r) => r.map((v) => toPlane2D(plane, work.pos(v)))));
      const { faces } = drawEdges(work, [...points, points[0]], { curve: opts.curve ?? null });
      const inPlane = [...work.faces.keys()].filter((f) => planesCoincide(work.facePlane(f), plane, true));
      const solidCorners = cornersOffPlane(work, plane);
      if (!inPlane.some((f) => flap(work, f, plane, regions, solidCorners))) {
        model.copyFrom(work);
        return { faces, inner: faces.find((f) => insideOutline(model, f, plane, poly2)) };
      }
    }
  }
  if (opts.hostFace !== undefined) {
    const faces = imprintSegments(model, opts.hostFace, loopSegments(points, opts.curve ?? null));
    return { faces, inner: faces.find((f) => insideOutline(model, f, plane, poly2)) };
  }
  const ordered = dot(newellNormal(points), plane.normal) < 0 ? [...points].reverse() : [...points];
  let ids = ordered.map((p) => model.vertexAt(p));
  const taken = (err: unknown) => /already bounds/.test(String(err));
  let face: FaceId;
  try {
    face = model.addFace(ids, [], { normal: plane.normal });
  } catch (err) {
    if (!taken(err)) throw err;
    try {
      // Drawn exactly over an opening whose outline runs the other way: the face faces out of it.
      face = model.addFace([...ids].reverse(), [], { normal: scale(plane.normal, -1) });
      ids = [...ids].reverse();
    } catch (err2) {
      if (!taken(err2)) throw err2;
      // Along an edge that already has a face on each side: the new face touches it there, with
      // corners of its own (see `Model.coincidentVertices`).
      ids = ordered.map((p) => model.addVertex(p));
      face = model.addFace(ids, [], { normal: plane.normal });
    }
  }
  if (opts.curve !== undefined) ids.forEach((v, i) => model.setEdgeCurve(v, ids[(i + 1) % ids.length], opts.curve!));
  return { faces: [face], inner: face };
}

/** Corners in the plane that belong to a face not in the plane (the rim of a solid standing on it). */
function cornersOffPlane(model: Model, plane: Plane): Vec3[] {
  const out: Vec3[] = [];
  for (const v of model.vertices.keys()) {
    const p = model.pos(v);
    if (Math.abs(signedDistance(plane, p)) > TOL) continue;
    const off = [...model.outgoing(v)].some((h) =>
      [h, model.he(h).twin].some((side) => {
        const loop = model.he(side).loop;
        return loop !== null && !planesCoincide(model.facePlane(model.loop(loop).face), plane);
      }),
    );
    if (off) out.push(p);
  }
  return out;
}

/**
 * Whether face f is new area (outside every face that was in the plane before, `regions`) that
 * meets a solid's rim (`corners`, by position: a flap may have corners of its own there): a
 * flap standing off the edge of a solid.
 */
function flap(model: Model, f: FaceId, plane: Plane, regions: readonly Vec2[][][], corners: readonly Vec3[]): boolean {
  const fp = model.facePlane(f);
  const rings = model.faceVertexLoops(f).map((r) => r.map((v) => toPlane2D(fp, model.pos(v))));
  const p = toPlane2D(plane, fromPlane2D(fp, interiorPoint(rings[0], rings.slice(1))));
  if (regions.some(([outer, ...holes]) => pointInRegion(p, outer, holes) === 'inside')) return false;
  return model.faceVertexLoops(f).some((ring) => ring.some((v) => corners.some((c) => distance(c, model.pos(v)) <= TOL)));
}

/** Whether face f lies inside the outline poly2 (a point within it does). */
function insideOutline(model: Model, f: FaceId, plane: Plane, poly2: readonly Vec2[]): boolean {
  const fp = model.facePlane(f);
  const rings = model.faceVertexLoops(f).map((r) => r.map((v) => toPlane2D(fp, model.pos(v))));
  const p = fromPlane2D(fp, interiorPoint(rings[0], rings.slice(1)));
  return pointInPolygon(toPlane2D(plane, p), poly2) === 'inside';
}

export function drawRectangle(model: Model, plane: Plane, corner: Vec3, width: number, length: number, hostFace?: FaceId, through = false): DrawResult {
  return drawPolygon(model, plane, rectanglePoints(plane, corner, width, length), { hostFace, through });
}

export const DEFAULT_CIRCLE_SEGMENTS = 24;

export function drawCircle(model: Model, plane: Plane, center: Vec3, radius: number, segments = DEFAULT_CIRCLE_SEGMENTS, hostFace?: FaceId, through = false): DrawResult {
  if (radius <= TOL) throw new Error(tr('Circle radius must be positive'));
  if (segments < 3) throw new Error(tr('A circle needs at least 3 segments'));
  const curve = model.addCurve({ kind: 'circle', center, normal: plane.normal, radius, segments });
  return drawPolygon(model, plane, circlePoints(plane, center, radius, segments), { hostFace, curve, through });
}

export const DEFAULT_POLYGON_SIDES = 6;

/**
 * A regular polygon (straight sides, no true curve) inscribed in a circle of `radius`, with its
 * first corner `startAngle` radians from the plane's u axis.
 */
export function drawRegularPolygon(model: Model, plane: Plane, center: Vec3, radius: number, sides: number, startAngle = 0, hostFace?: FaceId, through = false): DrawResult {
  if (radius <= TOL) throw new Error(tr('Polygon radius must be positive'));
  if (sides < 3) throw new Error(tr('A polygon needs at least 3 sides'));
  return drawPolygon(model, plane, circlePoints(plane, center, radius, sides, startAngle), { hostFace, through });
}
