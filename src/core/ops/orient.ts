import { volume } from '../check/measure';
import type { FaceId, Model } from '../model/Model';
import { tr } from '../../i18n';

/**
 * Turn every closed solid of `model` that is inside out (its faces facing in: a negative volume)
 * the right way round, each part on its own. Used before booleans on solids taken out of the
 * model (Merge Shapes, Subtract, Intersect), which would otherwise treat one as a hole. Returns
 * how many were turned.
 */
export function orientSolidsOutward(model: Model): number {
  const parts = insideOutSolids(model);
  for (const part of parts) reverseFaces(model, part);
  return parts.length;
}

/** The closed solids of `model` that are inside out (their faces facing in: a negative volume). */
export function insideOutSolids(model: Model): Set<FaceId>[] {
  const out: Set<FaceId>[] = [];
  const seen = new Set<FaceId>();
  for (const f of model.faces.keys()) {
    if (seen.has(f)) continue;
    const part = model.connectedFaces(f, false);
    for (const g of part) seen.add(g);
    if (model.isClosed(part) && volume(model, part) < 0) out.push(part);
  }
  return out;
}

/**
 * Turn a closed solid the right way round if it is inside out (before Push/Pull works on it:
 * Manifold would take an inside-out solid for a hole). Returns whether it was turned.
 */
export function orientSolidOutward(model: Model, part: Set<FaceId>): boolean {
  if (!model.isClosed(part) || volume(model, part) >= 0) return false;
  reverseFaces(model, part);
  return true;
}

/**
 * Reverse faces (turn them inside out): all at once, so a whole solid or surface can be turned
 * round. Reversing only some faces of a closed solid would make neighbouring faces run the same
 * way along a shared edge, which is refused (the model is left as it was).
 */
export function reverseFaces(model: Model, faces: Iterable<FaceId>): void {
  const rebuilt = [...new Set(faces)]
    .filter((f) => model.faces.has(f))
    .map((f) => {
      const face = model.face(f);
      return { id: f, normal: [-face.normal[0], -face.normal[1], -face.normal[2]] as [number, number, number], material: face.material, hidden: face.hidden, rings: model.faceVertexLoops(f).map((r) => [...r].reverse()) };
    });
  for (const r of rebuilt) model.removeFace(r.id);
  const added: FaceId[] = [];
  try {
    for (const r of rebuilt) added.push(model.addFace(r.rings[0], r.rings.slice(1), { normal: r.normal, id: r.id, material: r.material, hidden: r.hidden }));
  } catch {
    // Put everything back the way it was.
    for (const f of added) model.removeFace(f);
    for (const r of rebuilt) {
      const back = { normal: [-r.normal[0], -r.normal[1], -r.normal[2]] as [number, number, number], id: r.id, material: r.material };
      const rings = r.rings.map((ring) => [...ring].reverse());
      model.addFace(rings[0], rings.slice(1), back);
    }
    throw new Error(tr('Those faces are part of a closed solid: select all of its faces to reverse it'));
  }
}
