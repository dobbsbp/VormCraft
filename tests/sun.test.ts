import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Document } from '../src/doc/Document';
import { ALL_PARTS, applyScene, captureScene, DEFAULT_STYLE, type SceneView } from '../src/doc/Scenes';
import { CITIES, cityOf, dayFromNumber, dayOfYear, guessPlace, isZone, sameSun, startingSun, sunDirection, sunPosition, sunTimes, validSun, zoneOffset, type Sun } from '../src/doc/Sun';
import { parseDocument, serializeDocument } from '../src/io/fileFormat';
import { blocksSun, fitSun, shadowed, sunStrength } from '../src/view/sunlight';
import { harness } from './helpers/tools';

const place = (name: string) => {
  const { latitude, longitude, zone } = CITIES.find((c) => c.name === name)!;
  return { latitude, longitude, zone };
};
const sun = (name: string, month: number, day: number, hour: number, over: Partial<Sun> = {}): Sun => ({ on: true, month, day, minutes: hour * 60, place: place(name), north: 0, ...over });

describe('where the sun is', () => {
  it('is as high at noon as the almanac says', () => {
    // Noon height: 90° less the latitude, plus the sun's declination (23.44° at the June solstice).
    expect(sunPosition(sun('London', 6, 21, 13)).altitude).toBeCloseTo(61.9, 0);
    expect(sunPosition(sun('London', 12, 21, 12)).altitude).toBeCloseTo(15.1, 0);
    expect(sunPosition(sun('Sydney', 12, 21, 13)).altitude).toBeCloseTo(79.6, 0);
  });

  it('goes from east through south to west in the north, and through north in the south', () => {
    const at = (name: string, hour: number, month = 3) => sunPosition(sun(name, month, 20, hour)).azimuth;
    expect(at('Berlin', 7)).toBeGreaterThan(80);
    expect(at('Berlin', 7)).toBeLessThan(110);
    expect(Math.abs(at('Berlin', 12.2) - 180)).toBeLessThan(5);
    expect(at('Berlin', 17)).toBeGreaterThan(250);
    const noon = at('Sydney', 13, 12);
    expect(Math.min(noon, 360 - noon)).toBeLessThan(20);
    // Jakarta is south of the June sun and north of the December one.
    expect(Math.cos((at('Jakarta', 12, 6) * Math.PI) / 180)).toBeGreaterThan(0.9);
    expect(Math.cos((at('Jakarta', 12, 12) * Math.PI) / 180)).toBeLessThan(-0.9);
  });

  it('rises and sets when it should, summer time included', () => {
    const near = (s: Sun, rise: string, set: string) => {
      const t = sunTimes(s) as { rise: number; set: number };
      const min = (x: string) => Number(x.split(':')[0]) * 60 + Number(x.split(':')[1]);
      expect(Math.abs(t.rise - min(rise))).toBeLessThanOrEqual(4);
      expect(Math.abs(t.set - min(set))).toBeLessThanOrEqual(4);
    };
    near(sun('London', 6, 21, 12), '4:43', '21:21');
    near(sun('London', 12, 21, 12), '8:04', '15:53');
    near(sun('New York', 6, 21, 12), '5:25', '20:31');
    near(sun('Jakarta', 6, 21, 12), '6:01', '17:47');
    const north = (month: number) => sunTimes({ ...sun('London', month, 21, 12), place: { latitude: 75, longitude: 0, zone: 'Europe/London' } });
    expect([north(6), north(12)]).toEqual(['up', 'down']);
  });

  it('points into the model: up is blue, north green unless turned', () => {
    const s = sun('Berlin', 3, 20, 12.2);
    const d = sunDirection(s);
    expect(Math.hypot(...d)).toBeCloseTo(1);
    expect(d[1]).toBeLessThan(-0.7); // from the south
    expect(Math.abs(d[0])).toBeLessThan(0.08);
    // North turned to the red axis: the sun in the south is on the far side of it.
    const turned = sunDirection({ ...s, north: 90 });
    expect(turned[0]).toBeCloseTo(d[1]);
    expect(turned[2]).toBeCloseTo(d[2]);
  });

  it('knows its days, clocks and cities', () => {
    for (const n of [0, 58, 59, 364]) expect(dayOfYear(dayFromNumber(n).month, dayFromNumber(n).day)).toBe(n);
    expect(dayFromNumber(364)).toEqual({ month: 12, day: 31 });
    expect(zoneOffset(place('London'), 1, 1, 720)).toBe(0);
    expect(zoneOffset(place('London'), 7, 1, 720)).toBe(60);
    expect(zoneOffset({ latitude: 0, longitude: 107, zone: 'Mars/Base' }, 7, 1, 720)).toBe(420);
    for (const c of CITIES) {
      expect(isZone(c.zone), c.zone).toBe(true);
      // The city's clock agrees with its longitude: a slip in either would show.
      expect(Math.abs(zoneOffset(c, c.latitude < 0 ? 6 : 1, 1, 720) / 60 - c.longitude / 15), c.name).toBeLessThan(1.8);
      expect(validSun({ ...startingSun(), place: { latitude: c.latitude, longitude: c.longitude, zone: c.zone } })).not.toBeNull();
    }
    expect(cityOf(guessPlace('Asia/Jakarta'))?.name).toBe('Jakarta');
    expect(cityOf(guessPlace('Asia/Calcutta'))?.name).toBe('Delhi');
    expect(guessPlace('Europe/Brussels').zone).toMatch(/^Europe/);
    expect(cityOf(guessPlace('Nowhere/Atall'))?.name).toBe('London');
  });
});

describe('the sun in a design', () => {
  const s = sun('Jakarta', 6, 21, 15, { north: 30 });

  it('is saved, and left out when never set or damaged', () => {
    const doc = new Document();
    expect(serializeDocument(doc)).not.toContain('"sun"');
    doc.sun = s;
    expect(parseDocument(serializeDocument(doc)).sun).toEqual(s);
    for (const bad of [{ ...s, month: 13 }, { ...s, month: 2, day: 30 }, { ...s, minutes: 'noon' }, { ...s, place: { ...s.place, latitude: 100 } }, { ...s, on: 1 }, 'sunny']) {
      const file = { ...JSON.parse(serializeDocument(doc)), sun: bad };
      expect(parseDocument(JSON.stringify(file)).sun).toBeNull();
    }
  });

  it('setting it is one undo step, also after saving and opening; the same again is none', () => {
    const h = harness();
    h.controller.setSun(s);
    h.controller.setSun({ ...s, place: { ...s.place } });
    expect(h.controller.history.steps).toHaveLength(1);
    expect(h.controller.dirty).toBe(true);
    const again = parseDocument(serializeDocument(h.doc, { undo: h.controller.history.steps }));
    h.controller.undo();
    expect(h.doc.sun).toBeNull();
    h.controller.redo();
    expect(h.doc.sun).toEqual(s);
    const next = harness();
    next.controller.replaceDocument(again);
    expect(next.doc.sun).toEqual(s);
    next.controller.undo();
    expect(next.doc.sun).toBeNull();
    // A new design starts without.
    next.controller.setSun(s);
    next.controller.replaceDocument(new Document());
    expect(next.doc.sun).toBeNull();
  });

  it('the switch keeps the time and place', () => {
    const h = harness();
    h.controller.toggleShadows();
    expect(h.doc.sun).toMatchObject({ on: true, place: guessPlace() });
    h.controller.setSun(s);
    h.controller.toggleShadows();
    expect(h.doc.sun).toEqual({ ...s, on: false });
    h.controller.toggleShadows();
    expect(sameSun(h.doc.sun, s)).toBe(true);
  });

  it('scenes bring their own back; older scenes leave it alone', () => {
    const view = { displayStyle: () => DEFAULT_STYLE, setDisplayStyle: () => {}, cameraView: () => ({ position: [0, 0, 0], target: [0, 0, 1], fov: 50, projection: 'perspective', height: 1 }), setCameraView: () => {} } as unknown as SceneView;
    const doc = new Document();
    const capture = () => captureScene(view, doc.groups, doc.guides, doc.sections, doc);
    const without = doc.scenes.add({ name: 'Without', parts: ALL_PARTS, ...capture() });
    doc.sun = s;
    const morning = doc.scenes.add({ name: 'Afternoon', parts: ALL_PARTS, ...capture() });
    const plain = doc.scenes.add({ name: 'No style', parts: { ...ALL_PARTS, style: false }, ...capture() });
    const older = doc.scenes.add({ name: 'Older', parts: ALL_PARTS, ...capture() });
    delete doc.scenes.get(older)!.sun;
    const again = parseDocument(serializeDocument(doc));
    const go = (id: number) => (applyScene(again.scenes.get(id)!, view, again.groups, again.guides, 0, again.sections, again), again.sun);
    const other = { ...s, minutes: 480 };
    again.sun = other;
    expect(go(older)).toEqual(other);
    expect(go(plain)).toEqual(other);
    expect(go(morning)).toEqual(s);
    expect(go(without)).toEqual({ ...s, on: false });
  });
});

describe('the sun in the view', () => {
  it('fades out near the horizon', () => {
    expect(sunStrength([0, 0, 1])).toBe(1);
    expect(sunStrength([1, 0, 0])).toBe(0);
    expect(sunStrength([0.7, 0, -0.7])).toBe(0);
    const low = sunStrength([Math.cos(0.06), 0, Math.sin(0.06)]);
    expect(low).toBeGreaterThan(0.2);
    expect(low).toBeLessThan(0.8);
  });

  it('its picture covers the model and every shadow on the ground, from any side', () => {
    const min: [number, number, number] = [1000, -500, 0];
    const max: [number, number, number] = [3000, 400, 2500];
    for (const dir of [[0, 0, 1], [0.6, 0, 0.8], [-0.5, -0.5, Math.SQRT1_2], [0, 0.995, 0.0998]] as [number, number, number][]) {
      const fit = fitSun(dir, min, max);
      // three.js's own shadow camera, set as the layer sets it.
      const cam = new THREE.OrthographicCamera(fit.left, fit.right, fit.top, fit.bottom, 0, fit.far);
      cam.position.copy(fit.eye);
      cam.lookAt(fit.target);
      cam.updateMatrixWorld();
      for (let i = 0; i < 8; i++) {
        const p = new THREE.Vector3(i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]);
        const onGround = p.clone().addScaledVector(new THREE.Vector3(...dir), -p.z / dir[2]);
        for (const q of [p, onGround]) {
          const n = q.clone().project(cam);
          for (const c of [n.x, n.y, n.z]) expect(Math.abs(c)).toBeLessThanOrEqual(1);
        }
        expect(onGround.x).toBeGreaterThanOrEqual(fit.ground!.min[0]);
        expect(onGround.y).toBeLessThanOrEqual(fit.ground!.max[1]);
      }
    }
    expect(fitSun([0, 0, 1], [0, 0, -50], [10, 10, 0]).ground).toBeNull();
  });

  it('glass and faded faces let the sun through, solid paint does not', () => {
    const paint = (solidity?: number) => Object.assign(new THREE.MeshLambertMaterial(), { userData: solidity === undefined ? {} : { solidity } });
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), [paint(1), paint(0.4), paint()]);
    expect((mesh.material as THREE.Material[]).map(blocksSun)).toEqual([true, false, false]);
    shadowed(mesh);
    const depth = new THREE.MeshDepthMaterial();
    const drawn = [0, 1, 2].map((materialIndex) => {
      const group = { start: 0, count: 30, materialIndex };
      const call = (f: unknown) => (f as (...a: unknown[]) => void).call(mesh, null, mesh, null, null, null, depth, group);
      call(mesh.onBeforeShadow);
      const count = group.count;
      call(mesh.onAfterShadow);
      expect(group.count).toBe(30);
      return count;
    });
    expect(drawn).toEqual([30, 0, 0]);
    // Faces are kept from shading themselves.
    expect(depth.polygonOffset).toBe(true);
  });
});
