import { volume } from '../check/measure';
import type { FaceId, Model } from '../model/Model';

/**
 * Turn every closed solid of `model` that is inside out (its faces facing in: a negative volume)
 * the right way round, each part on its own. Used before booleans on solids taken out of the
 * model (Merge Shapes, Subtract, Intersect), which would otherwise treat one as a hole. Returns
 * how many were turned.
 */
export function orientSolidsOutward(model: Model): number {
  let turned = 0;
  const seen = new Set<FaceId>();
  for (const f of [...model.faces.keys()]) {
    if (seen.has(f) || !model.faces.has(f)) continue;
    const part = model.connectedFaces(f, false);
    for (const g of part) seen.add(g);
    if (!model.isClosed(part) || volume(model, part) >= 0) continue;
    reverseFaces(model, part);
    turned++;
  }
  return turned;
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
      return { id: f, normal: [-face.normal[0], -face.normal[1], -face.normal[2]] as [number, number, number], material: face.material, rings: model.faceVertexLoops(f).map((r) => [...r].reverse()) };
    });
  for (const r of rebuilt) model.removeFace(r.id);
  const added: FaceId[] = [];
  try {
    for (const r of rebuilt) added.push(model.addFace(r.rings[0], r.rings.slice(1), { normal: r.normal, id: r.id, material: r.material }));
  } catch {
    // Put everything back the way it was.
    for (const f of added) model.removeFace(f);
    for (const r of rebuilt) {
      const back = { normal: [-r.normal[0], -r.normal[1], -r.normal[2]] as [number, number, number], id: r.id, material: r.material };
      const rings = r.rings.map((ring) => [...ring].reverse());
      model.addFace(rings[0], rings.slice(1), back);
    }
    throw new Error('Those faces are part of a closed solid: select all of its faces to reverse it');
  }
}
