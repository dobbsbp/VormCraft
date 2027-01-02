import * as THREE from 'three';
import type { Vec3 } from '../core/math/vec3';

/** Lower than this (degrees) the sun gives no shadows: they would run on for ever. */
const LOWEST = 1;
/** Between there and this height the sun and its shadows fade in. */
const FULL = 6;
const GROUND_DARKNESS = 0.38;
/** Paint more see-through than this lets the sun through (glass). */
const CASTS = 0.7;

/** How strong sunlight is for a direction to the sun (0: down, 1: well up). */
export function sunStrength(toSun: Vec3): number {
  const altitude = (Math.asin(Math.max(-1, Math.min(1, toSun[2]))) * 180) / Math.PI;
  return Math.max(0, Math.min(1, (altitude - LOWEST) / (FULL - LOWEST)));
}

/** What the sun's shadow picture must cover, and the piece of ground that shadows can reach. */
export interface SunFit {
  /** Where the sun's camera is, and the point it looks at. */
  eye: THREE.Vector3;
  target: THREE.Vector3;
  left: number;
  right: number;
  top: number;
  bottom: number;
  far: number;
  /** The ground (z = 0) under the model and its shadows; null when the model is all below it. */
  ground: { min: [number, number]; max: [number, number] } | null;
}

/** Fit the sun's view tightly round the model (`min` to `max`), so shadows are as sharp as they can be. */
export function fitSun(toSun: Vec3, min: Vec3, max: Vec3): SunFit {
  const dir = new THREE.Vector3(...toSun).normalize();
  const target = new THREE.Vector3((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
  // The same axes three.js gives the shadow camera when it looks from the sun to the target.
  const axes = new THREE.Matrix4().lookAt(dir, new THREE.Vector3(), new THREE.Vector3(0, 1, 0));
  const inverse = axes.clone().invert();
  const view = new THREE.Box3();
  const ground = new THREE.Box2();
  for (let i = 0; i < 8; i++) {
    const p = new THREE.Vector3(i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]);
    view.expandByPoint(p.clone().sub(target).applyMatrix4(inverse));
    const above = Math.max(0, p.z);
    const hit = p.clone().addScaledVector(dir, -above / dir.z);
    if (above > 0) {
      ground.expandByPoint(new THREE.Vector2(p.x, p.y)).expandByPoint(new THREE.Vector2(hit.x, hit.y));
      view.expandByPoint(hit.sub(target).applyMatrix4(inverse));
    }
  }
  const pad = Math.max(1, view.getSize(new THREE.Vector3()).length() * 0.01);
  return {
    eye: target.clone().addScaledVector(dir, view.max.z + pad),
    target,
    left: view.min.x - pad,
    right: view.max.x + pad,
    bottom: view.min.y - pad,
    top: view.max.y + pad,
    far: view.max.z - view.min.z + 2 * pad,
    ground: max[2] > 1e-3 ? { min: [ground.min.x - pad, ground.min.y - pad], max: [ground.max.x + pad, ground.max.y + pad] } : null,
  };
}

/** Whether a face drawn with this material keeps the sun out. */
export const blocksSun = (m: THREE.Material): boolean => (m.userData.solidity ?? 0) >= CASTS;

/** Let a mesh cast and catch shadows; its see-through parts (glass, faded faces) cast none. */
export function shadowed(mesh: THREE.Mesh): void {
  mesh.castShadow = mesh.receiveShadow = true;
  let count = 0;
  mesh.onBeforeShadow = (_r, _o, _c, _s, _g, depth, group) => {
    // Pushed away from the sun by the slope of the face, or faces would shade themselves in
    // stripes. (three.js's normalBias would do, but flat faces here carry no normals.)
    Object.assign(depth, { polygonOffset: true, polygonOffsetFactor: 3, polygonOffsetUnits: 4 });
    // three.js draws the shadow picture a paint at a time: an empty one for those left out.
    const g = group as unknown as { count: number; materialIndex: number } | null;
    if (!g) return;
    count = g.count;
    const m = Array.isArray(mesh.material) ? mesh.material[g.materialIndex] : mesh.material;
    if (!blocksSun(m)) g.count = 0;
  };
  mesh.onAfterShadow = (_r, _o, _c, _s, _g, _d, group) => {
    if (group) (group as unknown as { count: number }).count = count;
  };
}

/**
 * The sun and the shadows it casts: on the model itself, and on the ground (the plane of the red
 * and green axes), which shows nothing but the shadows. The shadow picture is drawn again only
 * when the model or the sun changes, not for every frame.
 */
export class SunLayer {
  /** Add this to the scene. */
  readonly object = new THREE.Group();
  private readonly light = new THREE.DirectionalLight(0xfff6e8, 0);
  private readonly ground: THREE.Mesh<THREE.PlaneGeometry, THREE.ShadowMaterial>;

  constructor(renderer: THREE.WebGLRenderer) {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    const size = renderer.capabilities.maxTextureSize >= 8192 ? 4096 : 2048;
    this.light.castShadow = true;
    this.light.shadow.mapSize.set(size, size);
    this.light.shadow.autoUpdate = false;
    // Pushed back a little further than faces are, so a face lying on the ground wins.
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ depthWrite: false, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }));
    this.ground.receiveShadow = true;
    // Before see-through faces, which are then drawn over it.
    this.ground.renderOrder = -10;
    this.object.add(this.light, this.light.target, this.ground);
    this.object.visible = false;
  }

  /** Show the sun from this direction on a model this big, or null for none. Returns its strength. */
  set(toSun: Vec3 | null, bounds: { min: Vec3; max: Vec3 } | null): number {
    const strength = toSun && bounds ? sunStrength(toSun) : 0;
    this.object.visible = strength > 0;
    if (!strength) return 0;
    const fit = fitSun(toSun!, bounds!.min, bounds!.max);
    this.light.intensity = 2.1 * strength;
    this.light.position.copy(fit.eye);
    this.light.target.position.copy(fit.target);
    const { camera, mapSize } = this.light.shadow;
    Object.assign(camera, { left: fit.left, right: fit.right, top: fit.top, bottom: fit.bottom, near: 0, far: fit.far });
    camera.updateProjectionMatrix();
    // One dot of the shadow picture, in millimetres: a face this close behind another is not in its shadow.
    const dot = Math.max(fit.right - fit.left, fit.top - fit.bottom) / mapSize.x;
    this.light.shadow.bias = -dot / fit.far;
    this.light.shadow.needsUpdate = true;
    this.ground.visible = fit.ground !== null;
    if (fit.ground) {
      const { min, max } = fit.ground;
      this.ground.scale.set(max[0] - min[0], max[1] - min[1], 1);
      this.ground.position.set((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, 0);
      this.ground.material.opacity = GROUND_DARKNESS * strength;
    }
    return strength;
  }

  dispose(): void {
    this.light.dispose();
    this.ground.geometry.dispose();
    this.ground.material.dispose();
  }
}
