import { TOL } from './tolerance';
import { distance, type Vec3 } from './vec3';

interface Entry<T> {
  p: Vec3;
  value: T;
  order: number;
  x: number;
  y: number;
  z: number;
}

/** Point lookup by proximity, for snapping vertices that should coincide. */
export class SpatialHash<T> {
  private readonly cells = new Map<number, Entry<T>[]>();
  private count = 0;

  constructor(private readonly tol = TOL) {}

  /** A number per cell. Different cells may share one, so entries remember their own cell. */
  private key(x: number, y: number, z: number): number {
    return (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) | 0;
  }

  insert(p: Vec3, value: T): void {
    const s = this.tol * 4;
    const x = Math.floor(p[0] / s);
    const y = Math.floor(p[1] / s);
    const z = Math.floor(p[2] / s);
    const k = this.key(x, y, z);
    const entry = { p, value, order: this.count++, x, y, z };
    const list = this.cells.get(k);
    if (list) list.push(entry);
    else this.cells.set(k, [entry]);
  }

  /** Visit the entries of every cell within tolerance of p (cells are 4 tol wide, so usually one). */
  private near(p: Vec3, visit: (e: Entry<T>, d: number) => void): void {
    const s = this.tol * 4;
    const r = this.tol * 1.5; // a little over tol, for rounding
    const x1 = Math.floor((p[0] + r) / s);
    const y1 = Math.floor((p[1] + r) / s);
    const z1 = Math.floor((p[2] + r) / s);
    for (let x = Math.floor((p[0] - r) / s); x <= x1; x++)
      for (let y = Math.floor((p[1] - r) / s); y <= y1; y++)
        for (let z = Math.floor((p[2] - r) / s); z <= z1; z++) {
          const list = this.cells.get(this.key(x, y, z));
          if (list) for (const e of list) if (e.x === x && e.y === y && e.z === z) visit(e, distance(e.p, p));
        }
  }

  /** The closest stored value within tolerance, if any. */
  find(p: Vec3): T | undefined {
    let best: T | undefined;
    let bestD = this.tol;
    this.near(p, (e, d) => {
      if (d <= bestD) {
        bestD = d;
        best = e.value;
      }
    });
    return best;
  }

  /** Every stored value within tolerance (in the order they were stored). */
  findAll(p: Vec3): T[] {
    const out: Entry<T>[] = [];
    this.near(p, (e, d) => {
      if (d <= this.tol) out.push(e);
    });
    return out.sort((a, b) => a.order - b.order).map((e) => e.value);
  }
}
