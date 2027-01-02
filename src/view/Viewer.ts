import { tr } from '../i18n';
import * as THREE from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import type { Vec3 } from '../core/math/vec3';
import type { FaceId, HalfEdgeId, MaterialId, Model, VertexId } from '../core/model/Model';
import { modelBounds } from '../core/ops/group';
import { planeFrame, sectionCut } from '../core/ops/section';
import { DEFAULT_BACKDROP, type Backdrop } from '../doc/Backdrop';
import type { Document } from '../doc/Document';
import type { GroupId } from '../doc/Groups';
import type { Guide, GuideId, Guides } from '../doc/Guides';
import type { LabelId, Labels } from '../doc/Labels';
import { SECTION_EPS, sectionKeeps, type SectionId } from '../doc/Sections';
import { sectionFrames } from '../tools/sectionPick';
import type { Material, Materials } from '../doc/Materials';
import { DEFAULT_STYLE, type CameraView, type DisplayStyle, type FaceStyle, type SceneView } from '../doc/Scenes';
import { dimensionLayout } from '../tools/dimension';
import type { PointerSample } from '../tools/ToolController';
import type { Preview, PreviewColor, PreviewLines, Projector, Ray, Snap } from '../tools/types';
import { formatLength } from '../tools/units';
import { surfaceOutline } from '../core/model/surfaces';
import { BackdropLayer } from './backdrop';
import { shadowed, SunLayer } from './sunlight';
import { sunDirection, type Sun } from '../doc/Sun';
import { buildDisplayData, edgeSegment, faceTriangles, type DisplayData } from './displayData';
import { dragModeFor, Navigator, SmoothDrag, SmoothZoom, ViewHistory, type CameraState, type DragMode, type StandardView } from './navigation';
import { useFastRaycast } from './fastRaycast';
import { cachedModelKey } from '../core/model/modelKey';
import { pickHits } from './picking';
import { cameraProjector, screenRay } from './projector';
import { DOUBLE_TAP_MS, DOUBLE_TAP_PX, Glide, midpoint, TAP_SLOP_PX, twoFingerStep, type ScreenPoint } from './touchGestures';
import { SNAP_LABELS, THEME } from './theme';

export type PointerKind = 'move' | 'down' | 'up' | 'dblclick';

/** Everything drawn on top of the model, rebuilt by the app whenever it changes. */
export interface Overlay {
  selectedFaces: Iterable<FaceId>;
  selectedEdges: Iterable<HalfEdgeId>;
  /** Selected points (vertices where lines meet), drawn as squares. */
  selectedPoints?: Iterable<VertexId>;
  selectedLabels: Iterable<LabelId>;
  selectedGuides: Iterable<GuideId>;
  selectedGroups: Iterable<GroupId>;
  /** Selected section planes (their outlines are drawn in the selection colour). */
  selectedSections?: Iterable<SectionId>;
  preview: Preview;
  snap: Snap | null;
}

const PREVIEW_COLORS: Record<PreviewColor, number> = {
  preview: THEME.preview,
  axisX: THEME.axisX,
  axisY: THEME.axisY,
  axisZ: THEME.axisZ,
  parallel: THEME.parallel,
  guide: THEME.guide,
  select: THEME.select,
  scaleBox: THEME.scaleBox,
  section: THEME.section,
};


/** The light from all round, and the one that goes with the camera. */
const SKYLIGHT = 1.4;
const HEADLIGHT = 1.6;

/** Drawn geometry of one model other than the one being edited. */
interface Layer {
  owner: GroupId | null;
  data: DisplayData;
  front: THREE.Mesh;
  back: THREE.Mesh;
  edges: THREE.LineSegments;
  /** What it was drawn from (`Viewer.layerKey`): the same key keeps the drawing. */
  key: string;
}

/**
 * The 3D viewport. It draws a display copy of the model (rebuilt by `refresh()` after every model
 * change), handles navigation (middle/right mouse, wheel), forwards left-button input to the tools
 * as picked samples, and draws the tools' overlay.
 */
export class Viewer implements SceneView {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  /** The eye: navigation moves it. In parallel projection `ortho` draws what it looks at. */
  readonly camera = new THREE.PerspectiveCamera(35, 1, 1, 1e5);
  private readonly ortho = new THREE.OrthographicCamera();
  readonly nav = new Navigator(this.camera);
  private faceStyle: FaceStyle = DEFAULT_STYLE.faces;
  private background = DEFAULT_STYLE.background;
  /** Sky and ground behind the model (or, when off, the plain background colour). */
  private backdrop: Backdrop = DEFAULT_BACKDROP;
  private readonly backdropLayer = new BackdropLayer();
  private readonly sunLayer: SunLayer;
  /** The sun being chosen in its window, shown in place of the design's. */
  private sunShown: Sun | null = null;

  /** Left-button pointer input for the tools, already picked. */
  onPointer: (kind: PointerKind, sample: PointerSample) => void = () => {};
  /** The graphics driver reset ('lost') and the view came back ('restored'). */
  onGraphicsReset: (state: 'lost' | 'restored') => void = () => {};

  /**
   * The graphics the view runs on: the GPU's name, and whether it is a software fallback (no
   * hardware acceleration: slow; usually missing or broken graphics drivers).
   */
  graphicsInfo(): { renderer: string; software: boolean } {
    const gl = this.renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    return { renderer, software: /swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic/i.test(renderer) };
  }

  /** A right-click (pressed and released without dragging): open the context menu here. */
  onContextMenu: (sample: PointerSample, client: [number, number]) => void = () => {};
  /** A text label was clicked (Shift held or not). */
  onLabelClick: (id: LabelId, shift: boolean) => void = () => {};
  /** A text label was right-clicked (open the menu for it). */
  onLabelContextMenu: (id: LabelId, client: [number, number]) => void = () => {};
  /** A label or dimension is being dragged (`done` on release): the pick ray under the cursor. */
  onLabelDrag: (id: LabelId, ray: Ray, done: boolean) => void = () => {};
  /** A label or dimension was double-clicked (change its text). */
  onLabelDoubleClick: (id: LabelId) => void = () => {};
  /** When set (Orbit/Pan/Zoom tools), the left button navigates instead of going to the tools. */
  leftDragNavigation: DragMode | null = null;
  /**
   * Viewer mode: touch (and pen) navigates (one finger pans; two fingers pinch to zoom and move to
   * orbit, both at once; a flick glides on; double-tap centres), nothing goes to the tools, and
   * there is no right-click menu. The mouse keeps its middle/right buttons and wheel.
   */
  viewerMode = false;

  private data: DisplayData | null = null;
  /** What the model being edited was last drawn from: the same key keeps the drawing. */
  private dataKey = '';
  /** A number per material definition object, for keys that change when a material does. */
  private readonly materialIds = new WeakMap<object, number>();
  private readonly frontMesh: THREE.Mesh;
  private readonly backMesh: THREE.Mesh;
  /** Default face colours (front, and back as a cue), then one pair per material in use. */
  private readonly defaultFront: THREE.MeshLambertMaterial;
  private readonly defaultBack: THREE.MeshLambertMaterial;
  /** Hidden faces while hidden things are shown: faint, see-through, both sides. */
  private readonly hiddenFace = new THREE.MeshBasicMaterial({ color: 0xe4e8ee, transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide });
  /** The back mesh's slot for them: nothing (the front mesh draws both sides once). */
  private readonly hiddenFaceBack = new THREE.MeshBasicMaterial({ visible: false });
  private readonly paints = new Map<MaterialId, { def: Material; style: FaceStyle; front: THREE.MeshLambertMaterial; back: THREE.MeshLambertMaterial; texture: THREE.Texture | null }>();
  private readonly edges: THREE.LineSegments;
  /** The same edges drawn through faces, dashed (Back Edges view, K). */
  private readonly backEdges: THREE.LineSegments;
  /** Lines the user hid, drawn dashed (and pickable) while `showHiddenLines` is on. */
  private readonly hiddenEdges: THREE.LineSegments;
  private hiddenLinesShown = false;
  /** Geometry other than the model being edited: groups, and the rest of the model while a group is open. */
  private readonly layerGroup = new THREE.Group();
  private layers: Layer[] = [];
  /** How the rest of the model looks while a group is open. */
  private readonly fadedFace = new THREE.MeshBasicMaterial({ color: THEME.faceFront, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  private readonly fadedEdge = new THREE.LineBasicMaterial({ color: THEME.edge, transparent: true, opacity: 0.18 });
  private readonly layerEdge = new THREE.LineBasicMaterial({ color: THEME.edge });
  /** Bounds of everything drawn. */
  private sphere: THREE.Sphere | null = null;
  private readonly overlayGroup = new THREE.Group();
  /**
   * The selection (tinted faces, edges, group boxes): drawn again only when the selection or the
   * model changes (`selectionKey`), not on every mouse move like the rest of the overlay.
   */
  private readonly selectionGroup = new THREE.Group();
  /** What `selectionGroup` shows; null after a model change, so it is drawn again. */
  private selectionKey: string | null = null;
  private readonly guideGroup = new THREE.Group();
  private readonly sectionGroup = new THREE.Group();
  /**
   * Drawn after the model without the section cut, so they show on the cut-away side too: the
   * section planes' outlines (`freeSection`) and the tools' previews and outline highlights
   * (`freeOverlay`), such as a plane being moved up past the cut.
   */
  private readonly unclipped = new THREE.Group();
  /** The guide lines out to the horizon, drawn after the model (see `toHorizon`). */
  private readonly horizonGuides = new THREE.Group();
  /** The axes and guide lines out to the horizon, drawn after the model (see `toHorizon`). */
  private readonly horizon = new THREE.Group().add(buildHorizonAxes(), this.horizonGuides);
  /** A section plane being moved (`Preview.sectionMove`): it cuts the view in place of the active one. */
  private sectionLive: { id: SectionId; point: Vec3; normal: Vec3 } | null = null;
  private readonly freeSection = new THREE.Group();
  private readonly freeOverlay = new THREE.Group();
  private readonly lineMaterials: LineMaterial[] = [];
  /**
   * Overlay materials, one per look, kept for the viewer's life. The overlay is rebuilt on every
   * mouse move; disposing its materials each time made three.js free and recompile their shaders,
   * which made moving things (the Move tool's preview) lag.
   */
  private readonly sharedMaterials = new Map<string, THREE.Material>();
  /**
   * Preview lines drawn moved (`PreviewLines.transform`), by the tool's points array: kept while
   * the tool hands back the same array, so moving a whole room only moves its outline.
   */
  private keptLines = new Map<Vec3[], LineSegments2>();
  private readonly svg: SVGSVGElement;
  private readonly boxEl: HTMLDivElement;
  private overlay: Overlay = { selectedFaces: [], selectedEdges: [], selectedLabels: [], selectedGuides: [], selectedGroups: [], preview: {}, snap: null };
  private readonly labelLayer: HTMLDivElement;
  private readonly labelEls = new Map<LabelId, HTMLDivElement>();
  private readonly headlight = new THREE.DirectionalLight(0xffffff, HEADLIGHT);

  private drag: { mode: DragMode; x: number; y: number; startX: number; startY: number; button: number; viewsBefore: number; pivot: THREE.Vector3; depth: number; pointerId: number } | null = null;
  private leftDown = false;
  /** Last middle-button press, to detect a double middle-click (re-centre). */
  private lastOrbitPress: { time: number; x: number; y: number } | null = null;
  private recenterAnimation = 0;
  /** Views to go back to (Previous View). */
  private readonly views = new ViewHistory();
  /** When the wheel last zoomed: a burst of wheel steps counts as one view change. */
  private lastWheel = 0;
  /** Wheel zoom still to come, eased over a few frames, toward the point under the cursor. */
  private readonly wheelZoom = new SmoothZoom();
  private wheelFocus = new THREE.Vector3();
  /** Where the cursor was when `wheelFocus` was picked. */
  private wheelScreen: [number, number] = [NaN, NaN];
  /** The camera animation the wheel zoom belongs to; any other navigation stops it. */
  private wheelRun = -1;
  /** Orbit/pan/zoom-drag movement still to come, eased over a few frames, and what it moves. */
  private readonly dragEase = new SmoothDrag();
  private dragEaseOf: { mode: DragMode; pivot: THREE.Vector3; depth: number } | null = null;
  /**
   * The last mouse event while the view was easing: hover picking waits until the view stops,
   * since picking a busy model takes longer than a frame and would make the easing stutter.
   */
  private hoverEvent: PointerEvent | WheelEvent | null = null;
  /** The camera animation the drag easing belongs to; any other navigation stops it. */
  private dragEaseRun = -1;
  private renderQueued = false;
  private readonly resizeObserver: ResizeObserver;
  /** Fingers (and pens) down in Viewer mode: pointer id → client position. */
  private readonly touches = new Map<number, ScreenPoint>();
  /** The current touch gesture: the fingers it follows (one: pan; two: zoom and orbit). */
  private touchGesture: { ids: number[]; last: ScreenPoint[]; pivot: THREE.Vector3; depth: number } | null = null;
  /** A single finger that may still be a tap, and the last tap (for double-tap). */
  private tap: { x: number; y: number; moved: boolean } | null = null;
  private lastTap: { time: number; x: number; y: number } | null = null;
  private readonly glide = new Glide();
  private glideRun = 0;

  constructor(
    private readonly container: HTMLElement,
    private readonly doc: Document,
  ) {
    // Ask for the faster graphics card on laptops that have two.
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    // A graphics driver reset (driver update, sleep, crash) loses the GPU copy of everything;
    // the model itself is safe, so redraw once the browser gives the context back.
    this.renderer.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.onGraphicsReset('lost');
    });
    this.renderer.domElement.addEventListener('webglcontextrestored', () => {
      for (const p of this.paints.values()) this.disposePaint(p);
      this.paints.clear();
      this.refresh();
      this.onGraphicsReset('restored');
    });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.domElement.classList.add('viewport-canvas');
    container.appendChild(this.renderer.domElement);
    this.scene.background = new THREE.Color(this.background);
    this.backdropLayer.set(this.backdrop);
    this.scene.add(this.backdropLayer.object);
    this.sunLayer = new SunLayer(this.renderer);
    this.scene.add(this.sunLayer.object);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, SKYLIGHT));
    this.camera.add(this.headlight);
    this.headlight.position.set(-0.4, 0.6, 1);
    this.scene.add(this.camera);

    const geometry = new THREE.BufferGeometry();
    this.defaultFront = faceMaterial(THEME.faceFront, THREE.FrontSide);
    this.defaultBack = faceMaterial(THEME.faceBack, THREE.BackSide);
    this.frontMesh = new THREE.Mesh(geometry, [this.defaultFront]);
    this.backMesh = new THREE.Mesh(geometry, [this.defaultBack]);
    useFastRaycast(this.frontMesh);
    useFastRaycast(this.backMesh);
    shadowed(this.frontMesh);
    shadowed(this.backMesh);
    this.edges = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: THEME.edge }));
    this.backEdges = new THREE.LineSegments(
      this.edges.geometry,
      new THREE.LineDashedMaterial({ color: THEME.edge, dashSize: 4, gapSize: 3, transparent: true, opacity: 0.45, depthTest: false }),
    );
    this.backEdges.visible = false;
    this.backEdges.renderOrder = -1;
    this.hiddenEdges = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineDashedMaterial({ color: THEME.edge, dashSize: 4, gapSize: 3, transparent: true, opacity: 0.6 }));
    this.scene.add(this.frontMesh, this.backMesh, this.edges, this.backEdges, this.hiddenEdges, this.layerGroup, buildAxes(), this.guideGroup, this.sectionGroup, this.selectionGroup, this.overlayGroup);
    this.unclipped.add(this.freeSection, this.freeOverlay);

    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.classList.add('viewport-overlay');
    this.boxEl = document.createElement('div');
    this.boxEl.className = 'selection-box';
    this.labelLayer = document.createElement('div');
    this.labelLayer.className = 'label-layer';
    container.append(this.svg, this.labelLayer, this.boxEl);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.bindInput();
    this.resize();
    this.refresh();
    this.nav.setView('iso', this.sceneSphere()); // the starting view: nothing to go back to
  }

  /** The model being edited (the tools' model). */
  private get model(): Model {
    return this.doc.model;
  }

  private get guides(): Guides {
    return this.doc.guides;
  }

  private get labels(): Labels {
    return this.doc.labels;
  }

  private get materials(): Materials {
    return this.doc.materials;
  }

  /** Rebuild the display copy from the model and guides. Call after every model change. */
  refresh(): void {
    const editing = this.doc.editing;
    const inherited = editing === null ? undefined : this.doc.groups.inheritedMaterial(editing);
    const materials = this.materialsKey();
    // Only what changed is drawn again: moving one object in a big design changes one group.
    const key = `${this.layerKey(this.model, false, inherited, materials)} ${this.hiddenLinesShown}`;
    const changed = key !== this.dataKey || !this.data;
    this.dataKey = key;
    if (changed) {
      const data = buildDisplayData(this.model, inherited, this.hiddenLinesShown);
      this.data = data;
      const g = freshGeometry(this.frontMesh, this.backMesh);
      g.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
      g.setIndex(new THREE.BufferAttribute(data.indices, 1));
      g.computeBoundingSphere();
      this.applyPaints(g, data, this.frontMesh, this.backMesh);
    }
    const data = this.data!;
    this.styleDefaults();
    const faces = this.faceStyle !== 'wireframe';
    this.frontMesh.visible = this.backMesh.visible = faces;
    this.rebuildLayers(materials);
    this.freeUnusedPaints();
    this.sphere = this.computeSphere();
    this.updateSun();
    if (changed) {
      const eg = freshGeometry(this.edges, this.backEdges);
      eg.setAttribute('position', new THREE.BufferAttribute(data.edgePositions, 3));
      eg.setDrawRange(0, data.hiddenFrom * 2);
      eg.computeBoundingSphere();
      const hg = freshGeometry(this.hiddenEdges);
      hg.setAttribute('position', new THREE.BufferAttribute(data.edgePositions.slice(data.hiddenFrom * 6), 3));
      hg.computeBoundingSphere();
      // Dashes follow the positions: worked out again only with them (each time adds a buffer).
      this.backEdges.computeLineDistances();
      this.hiddenEdges.computeLineDistances();
    }
    const dash = Math.max(this.sceneSphere().radius / 120, 0.5);
    for (const l of [this.backEdges, this.hiddenEdges]) Object.assign(l.material as THREE.LineDashedMaterial, { dashSize: dash, gapSize: dash * 0.75 });
    this.rebuildGuides();
    this.rebuildSection();
    this.selectionKey = null;
    this.rebuildOverlay();
  }

  /** One draw group per material; painted faces show their material on both sides. */
  private applyPaints(g: THREE.BufferGeometry, data: DisplayData, frontMesh: THREE.Mesh, backMesh: THREE.Mesh): void {
    g.clearGroups();
    const front: THREE.Material[] = [this.defaultFront];
    const back: THREE.Material[] = [this.defaultBack];
    const slot = new Map<MaterialId, number>();
    for (const group of data.groups) {
      if (group.hidden) {
        g.addGroup(group.start, group.count, front.length);
        front.push(this.hiddenFace);
        back.push(this.hiddenFaceBack);
        continue;
      }
      const paint = group.material === null ? null : this.paint(group.material);
      if (paint && !slot.has(group.material!)) {
        slot.set(group.material!, front.length);
        front.push(paint.front);
        back.push(paint.back);
      }
      g.addGroup(group.start, group.count, paint ? slot.get(group.material!)! : 0);
    }
    frontMesh.material = front;
    backMesh.material = back;
  }

  /** Free display materials whose document material was deleted or replaced by an edit. */
  private freeUnusedPaints(): void {
    for (const [id, p] of this.paints) {
      if (this.materials.get(id) === p.def) continue;
      this.disposePaint(p);
      this.paints.delete(id);
    }
  }

  /** The display materials for a document material (rebuilt when the material is edited). */
  private paint(id: MaterialId): { front: THREE.MeshLambertMaterial; back: THREE.MeshLambertMaterial } | null {
    const def = this.materials.get(id);
    if (!def) return null;
    const cached = this.paints.get(id);
    if (cached?.def === def && cached.style === this.faceStyle) return cached;
    if (cached) this.disposePaint(cached);
    let texture: THREE.Texture | null = null;
    // Shaded: colours only, textures shown as their colour.
    const textured = !!def.texture && this.faceStyle !== 'shaded';
    if (def.texture && textured) {
      texture = new THREE.TextureLoader().load(def.texture.image, () => this.requestRender());
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      texture.repeat.set(1 / def.texture.width, 1 / def.texture.height);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    }
    const make = (side: THREE.Side) => {
      const m = faceMaterial(textured ? 0xffffff : new THREE.Color(def.color), side);
      m.map = texture;
      this.seeThrough(m, def.opacity);
      return m;
    };
    const p = { def, style: this.faceStyle, front: make(THREE.FrontSide), back: make(THREE.BackSide), texture };
    this.paints.set(id, p);
    return p;
  }

  /** Transparency of a face material: its own opacity, and see-through faces in X-ray. */
  private seeThrough(m: THREE.Material, opacity: number): void {
    const o = this.faceStyle === 'xray' ? Math.min(opacity, 0.4) : opacity;
    Object.assign(m, { transparent: o < 1, opacity: o, depthWrite: o >= 1 });
    m.userData.solidity = opacity;
    m.needsUpdate = true;
  }

  private styleDefaults(): void {
    this.seeThrough(this.defaultFront, 1);
    this.seeThrough(this.defaultBack, 1);
  }

  private disposePaint(p: { front: THREE.Material; back: THREE.Material; texture: THREE.Texture | null }): void {
    p.front.dispose();
    p.back.dispose();
    p.texture?.dispose();
  }

  setOverlay(overlay: Overlay): void {
    this.overlay = overlay;
    this.rebuildOverlay();
  }

  /** Bounding sphere of the model, or a default working area around the origin when empty. */
  sceneSphere(): THREE.Sphere {
    return this.sphere?.clone() ?? new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1000);
  }

  /** Bounds of what the tools are drawing (previews and highlights), or an empty sphere. */
  private previewSphere(): THREE.Sphere {
    const box = new THREE.Box3();
    for (const g of [this.overlayGroup, this.freeOverlay]) if (g.children.length) box.union(new THREE.Box3().setFromObject(g));
    if (box.isEmpty()) return new THREE.Sphere();
    const s = box.getBoundingSphere(new THREE.Sphere());
    return Number.isFinite(s.radius) ? s : new THREE.Sphere();
  }

  private visibleBounds(): ReturnType<typeof modelBounds> {
    return modelBounds([this.doc.root, ...[...this.doc.groups.items.values()].filter((g) => !this.doc.groups.isHidden(g.id)).map((g) => g.model)]);
  }

  /** The sun and its shadows. With shadows on, the light that goes with the camera is turned down. */
  private updateSun(): void {
    const sun = this.sunShown ?? this.doc.sun;
    const on = !!sun?.on && this.faceStyle !== 'wireframe';
    const strength = this.sunLayer.set(on ? sunDirection(sun) : null, on ? this.visibleBounds() : null);
    // With the sun down, what light there is comes from the sky.
    this.headlight.intensity = on ? HEADLIGHT * (0.45 - 0.25 * strength) : HEADLIGHT;
  }

  /** Show a sun being chosen; null goes back to the design's own. */
  previewSun(sun: Sun | null): void {
    this.sunShown = sun;
    this.updateSun();
    this.requestRender();
  }

  /** Bounds of every model in the document, or null when there is no geometry. */
  private computeSphere(): THREE.Sphere | null {
    const b = this.visibleBounds();
    if (!b) return null;
    const box = new THREE.Box3(new THREE.Vector3(...b.min), new THREE.Vector3(...b.max));
    const s = box.getBoundingSphere(new THREE.Sphere());
    return Number.isFinite(s.radius) ? s : null;
  }

  /**
   * Draw the geometry outside the model being edited: groups (inside the open group, drawn
   * normally) and, while a group is open, the rest of the model (faded).
   */
  private rebuildLayers(materials: string): void {
    const old = new Map(this.layers.map((l) => [l.owner, l]));
    this.layerGroup.clear();
    this.layers = [];
    const editing = this.doc.editing;
    const owners: (GroupId | null)[] = [null, ...this.doc.groups.items.keys()];
    for (const owner of owners) {
      if (owner === editing || (owner !== null && this.doc.groups.isHidden(owner))) continue;
      const model = this.doc.modelOf(owner);
      if (model.faces.size === 0 && model.halfEdges.size === 0) continue;
      const faded = editing !== null && (owner === null || !this.doc.groups.isWithin(owner, editing));
      const inherited = owner === null ? undefined : this.doc.groups.inheritedMaterial(owner);
      const key = this.layerKey(model, faded, inherited, materials);
      const kept = old.get(owner);
      if (kept?.key === key) {
        old.delete(owner);
        this.layerGroup.add(kept.front, kept.back, kept.edges);
        this.layers.push(kept);
        continue;
      }
      const data = buildDisplayData(model, inherited);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
      geo.setIndex(new THREE.BufferAttribute(data.indices, 1));
      geo.computeBoundingSphere();
      const front = new THREE.Mesh(geo, faded ? this.fadedFace : [this.defaultFront]);
      const back = new THREE.Mesh(geo, faded ? this.fadedFace : [this.defaultBack]);
      useFastRaycast(front);
      useFastRaycast(back);
      if (!faded) {
        this.applyPaints(geo, data, front, back);
        shadowed(front);
        shadowed(back);
      } else back.visible = false;
      const edgeGeo = new THREE.BufferGeometry();
      edgeGeo.setAttribute('position', new THREE.BufferAttribute(data.edgePositions, 3));
      const edges = new THREE.LineSegments(edgeGeo, faded ? this.fadedEdge : this.layerEdge);
      if (faded) front.renderOrder = edges.renderOrder = 2;
      if (this.faceStyle === 'wireframe') front.visible = back.visible = false;
      this.layerGroup.add(front, back, edges);
      this.layers.push({ owner, data, front, back, edges, key });
    }
    for (const l of old.values()) {
      l.front.geometry.dispose();
      l.edges.geometry.dispose();
    }
  }

  /** What a model's drawing depends on, as a key: its contents, how it is shown and its paints. */
  private layerKey(model: Model, faded: boolean, inherited: MaterialId | null | undefined, materials: string): string {
    return `${cachedModelKey(model)} ${faded} ${inherited ?? ''} ${this.faceStyle} ${materials}`;
  }

  /** The material definitions, by identity: paints are made again when one is replaced. */
  private materialsKey(): string {
    const ids: number[] = [];
    for (const def of this.materials.items.values()) {
      let id = this.materialIds.get(def);
      if (id === undefined) this.materialIds.set(def, (id = ++materialCounter));
      ids.push(id);
    }
    return ids.join(',');
  }

  /** Whether things the user hid are shown (lines dashed, faces faded, labels greyed), so they can be picked and unhidden. */
  get showHiddenLines(): boolean {
    return this.hiddenLinesShown;
  }

  set showHiddenLines(on: boolean) {
    if (on === this.hiddenLinesShown) return;
    this.hiddenLinesShown = on;
    this.refresh();
    this.requestRender();
  }

  /** Show edges hidden behind faces as dashed lines. Returns the new state. */
  toggleBackEdges(): boolean {
    this.backEdges.visible = !this.backEdges.visible;
    this.requestRender();
    return this.backEdges.visible;
  }

  /** Smoothly slide the camera so `point` ends up in the middle of the screen. */
  recenterOn(point: THREE.Vector3): void {
    this.rememberView();
    this.animateTo({ position: this.nav.recenterPosition(point), quaternion: this.camera.quaternion.clone() });
  }

  /**
   * Glide the camera to a view over `ms` milliseconds (ease-out for short hops, ease-in-out for
   * scene transitions), with the field of view and parallel view height if given.
   */
  private animateTo(to: CameraState & { fov?: number; height?: number }, ms = 180, easeInOut = false): void {
    const from = { ...this.nav.state(), fov: this.camera.fov, height: this.nav.height };
    const start = performance.now();
    const id = ++this.recenterAnimation;
    const step = () => {
      if (id !== this.recenterAnimation) return; // a newer animation took over
      const t = ms <= 0 ? 1 : Math.min(1, (performance.now() - start) / ms);
      const ease = easeInOut ? (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2) : 1 - Math.pow(1 - t, 3);
      this.nav.setState({ position: from.position.clone().lerp(to.position, ease), quaternion: from.quaternion.clone().slerp(to.quaternion, ease) });
      if (to.fov !== undefined) {
        this.camera.fov = from.fov + (to.fov - from.fov) * ease;
        this.camera.updateProjectionMatrix();
      }
      if (to.height !== undefined) this.nav.height = from.height * Math.pow(to.height / from.height, ease);
      this.requestRender();
      if (t < 1) requestAnimationFrame(step);
      else this.onCameraSettled();
    };
    if (ms <= 0) step();
    else requestAnimationFrame(step);
  }

  /** Called when a camera glide ends (the slideshow waits for it). */
  onCameraSettled: () => void = () => {};

  /** The camera that draws and picks: the eye, or the orthographic one in parallel projection. */
  private view(): THREE.Camera {
    return this.nav.projection === 'parallel' ? this.ortho : this.camera;
  }

  /** How far ahead the camera's target is: the depth of the scene's centre (at least 1 mm). */
  private targetDepth(): number {
    const s = this.sceneSphere();
    return Math.max(s.center.clone().sub(this.camera.position).dot(this.nav.forward()), 1);
  }

  get projection(): 'perspective' | 'parallel' {
    return this.nav.projection;
  }

  /** Switch between perspective and parallel projection, keeping the scene the same size on screen. */
  setProjection(p: 'perspective' | 'parallel'): void {
    if (p === this.nav.projection) return;
    if (p === 'parallel') {
      this.nav.height = this.nav.heightAt(this.targetDepth());
      this.syncOrtho();
    }
    this.nav.projection = p;
    this.requestRender();
  }

  private syncOrtho(): void {
    this.nav.syncParallel(this.ortho, this.sceneSphere().union(new THREE.Sphere(new THREE.Vector3(), 1000)));
  }

  // ------------------------------------------------------------------ scenes (SceneView)

  /** The view as a scene stores it. */
  cameraView(): CameraView {
    const depth = this.nav.projection === 'parallel' ? this.nav.height / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2)) : this.targetDepth();
    const p = this.camera.position;
    const target = p.clone().addScaledVector(this.nav.forward(), depth);
    return {
      position: [p.x, p.y, p.z],
      target: [target.x, target.y, target.z],
      fov: this.camera.fov,
      projection: this.nav.projection,
      height: this.nav.projection === 'parallel' ? this.nav.height : this.nav.heightAt(depth),
    };
  }

  /** Go to a stored view: the projection switches at once, the camera glides over `seconds`. */
  setCameraView(v: CameraView, seconds: number): void {
    this.rememberView();
    // Where it ends up: a camera at the position looking at the target, Z up.
    const probe = new THREE.PerspectiveCamera(v.fov, this.camera.aspect);
    probe.position.set(...v.position);
    new Navigator(probe).lookAt(new THREE.Vector3(...v.target));
    if (v.projection === 'parallel' && this.nav.projection !== 'parallel') this.nav.height = this.nav.heightAt(this.targetDepth());
    this.nav.projection = v.projection;
    this.animateTo({ position: probe.position.clone(), quaternion: probe.quaternion.clone(), fov: v.fov, height: v.height }, seconds * 1000, true);
  }

  displayStyle(): DisplayStyle {
    return { faces: this.faceStyle, backEdges: this.backEdges.visible, guides: this.guides.visible, background: this.background, backdrop: { ...this.backdrop } };
  }

  /** Change how the model is drawn (faces, back edges, background, sky and ground). Guides are the document's. */
  setDisplayStyle(s: Partial<DisplayStyle>): void {
    if (s.faces !== undefined) this.faceStyle = s.faces;
    if (s.backEdges !== undefined) this.backEdges.visible = s.backEdges;
    if (s.background !== undefined) {
      this.background = s.background;
      (this.scene.background as THREE.Color).set(s.background);
    }
    if (s.backdrop !== undefined) {
      this.backdrop = { ...s.backdrop };
      this.backdropLayer.set(this.backdrop);
    }
    this.refresh();
  }

  /** Record the current view for Previous View (before the camera changes). */
  private rememberView(): void {
    this.recenterAnimation++; // stop a glide in progress where it is
    this.views.push(this.nav.state());
  }

  /** Go back to the view before the last navigation. Returns false when there is none. */
  previousView(): boolean {
    const s = this.views.pop();
    if (!s) return false;
    this.animateTo(s);
    return true;
  }

  setView(view: StandardView): void {
    this.rememberView();
    this.nav.setView(view, this.sceneSphere());
    this.requestRender();
  }

  zoomExtents(): void {
    this.rememberView();
    this.nav.zoomExtents(this.sceneSphere());
    this.requestRender();
  }

  /** Zoom so a box in the model (e.g. the selection) fills the view, keeping the view direction. */
  zoomTo(min: Vec3, max: Vec3): void {
    const sphere = new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max)).getBoundingSphere(new THREE.Sphere());
    this.rememberView();
    this.nav.zoomExtents(sphere);
    this.requestRender();
  }

  /** Zoom so the screen box `from`–`to` fills the view. */
  zoomWindow(from: [number, number], to: [number, number]): void {
    const { width, height } = this.viewport();
    const target = this.focusPoint([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]);
    this.rememberView();
    this.nav.zoomWindow(target, Math.max(Math.abs(to[0] - from[0]) / width, Math.abs(to[1] - from[1]) / height));
    this.requestRender();
  }

  viewport() {
    return { width: this.renderer.domElement.clientWidth || 1, height: this.renderer.domElement.clientHeight || 1 };
  }

  projector(): Projector {
    return cameraProjector(this.view(), this.viewport());
  }

  requestRender(): void {
    if (this.renderQueued) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      // The tools' previews count too: a rectangle being drawn far past the model must not be cut off.
      const sphere = this.sceneSphere().union(new THREE.Sphere(new THREE.Vector3(), 1000)).union(this.previewSphere());
      this.nav.fitClipping(sphere);
      if (this.nav.projection === 'parallel') this.nav.syncParallel(this.ortho, sphere);
      this.backdropLayer.update(this.view());
      this.renderer.render(this.scene, this.view());
      this.renderHorizon();
      this.renderUnclipped();
      this.drawScreenOverlay();
    });
  }

  dispose(): void {
    this.resizeObserver.disconnect();
    this.backdropLayer.dispose();
    this.sunLayer.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.svg.remove();
    this.boxEl.remove();
    this.labelLayer.remove();
  }

  // ------------------------------------------------------------------ overlay

  private lineMaterial(color: number, width: number, opts: { dashed?: boolean; onTop?: boolean; horizon?: boolean } = {}): LineMaterial {
    const key = `line ${color} ${width} ${!!opts.dashed} ${!!opts.onTop} ${!!opts.horizon}`;
    let m = this.sharedMaterials.get(key) as LineMaterial | undefined;
    if (!m) {
      m = new LineMaterial({ color, linewidth: width, dashed: !!opts.dashed, depthTest: !opts.onTop, transparent: !!opts.onTop });
      if (opts.horizon) toHorizon(m);
      this.sharedMaterials.set(key, m);
      this.lineMaterials.push(m);
    }
    const { width: w, height: h } = this.viewport();
    m.resolution.set(w, h);
    if (opts.dashed) {
      const size = Math.max(this.sceneSphere().radius / 60, 1);
      m.dashSize = size;
      m.gapSize = size * 0.8;
    }
    return m;
  }

  /** Lines from xyz pairs. `eachFromStart`: dashes start at each segment's start (otherwise they run on from one to the next). */
  private lines(positions: Float32Array | number[], material: LineMaterial, order: number, eachFromStart = false): LineSegments2 {
    const flat = positions instanceof Float32Array ? positions : Float32Array.from(positions);
    const geo = new LineSegmentsGeometry().setPositions(flat);
    const obj = new LineSegments2(geo, material);
    if (material.dashed && eachFromStart) {
      // As LineSegments2.computeLineDistances, but from 0 at each start, worked out in double
      // precision (a horizon segment is 1e12 mm long).
      const d = new Float32Array((flat.length / 6) * 2);
      const p: ArrayLike<number> = positions;
      for (let i = 0, j = 0; i < d.length; i += 2, j += 6) d[i + 1] = Math.hypot(p[j + 3] - p[j], p[j + 4] - p[j + 1], p[j + 5] - p[j + 2]);
      const buffer = new THREE.InstancedInterleavedBuffer(d, 2, 1);
      geo.setAttribute('instanceDistanceStart', new THREE.InterleavedBufferAttribute(buffer, 1, 0));
      geo.setAttribute('instanceDistanceEnd', new THREE.InterleavedBufferAttribute(buffer, 1, 1));
    } else if (material.dashed) obj.computeLineDistances();
    obj.renderOrder = order;
    return obj;
  }

  private tint(faces: FaceId[], color: number, opacity: number): THREE.Mesh | null {
    const parts = faces.filter((f) => this.model.faces.has(f)).map((f) => faceTriangles(this.model, f));
    if (!parts.length) return null;
    const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
      all.set(p, o);
      o += p.length;
    }
    const key = `tint ${color} ${opacity}`;
    let material = this.sharedMaterials.get(key);
    if (!material) {
      material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 });
      this.sharedMaterials.set(key, material);
    }
    const mesh = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(all, 3)), material);
    mesh.renderOrder = 1;
    return mesh;
  }

  private clearGroup(group: THREE.Group): void {
    for (const child of [...group.children]) {
      group.remove(child);
      const obj = child as THREE.Mesh;
      obj.geometry?.dispose();
      const mat = obj.material as THREE.Material | undefined;
      if (mat && ![...this.sharedMaterials.values()].includes(mat)) {
        mat.dispose();
        const i = this.lineMaterials.indexOf(mat as LineMaterial);
        if (i >= 0) this.lineMaterials.splice(i, 1);
      }
    }
  }

  /** The axes and guide lines beyond the view's far limit (see `toHorizon`), over the sky and ground only. */
  private renderHorizon(): void {
    const autoClear = this.renderer.autoClear;
    this.renderer.autoClear = false;
    this.renderer.render(this.horizon, this.view());
    this.renderer.autoClear = autoClear;
  }

  /** The second pass: what the section cut must not hide, over the model already drawn (keeping its depth). */
  private renderUnclipped(): void {
    if (!this.freeSection.children.length && !this.freeOverlay.children.length) return;
    const clip = this.renderer.clippingPlanes;
    const autoClear = this.renderer.autoClear;
    this.renderer.clippingPlanes = [];
    this.renderer.autoClear = false;
    this.renderer.render(this.unclipped, this.view());
    this.renderer.autoClear = autoClear;
    this.renderer.clippingPlanes = clip;
  }

  private rebuildOverlay(): void {
    this.clearGroup(this.overlayGroup);
    for (const o of this.keptLines.values()) this.freeOverlay.remove(o);
    this.clearGroup(this.freeOverlay);
    const { preview, snap } = this.overlay;
    const live = preview.sectionMove ?? null;
    if (JSON.stringify(live) !== JSON.stringify(this.sectionLive)) {
      this.sectionLive = live && { id: live.id, point: [...live.point], normal: [...live.normal] };
      this.rebuildSection();
    }
    const m = this.model;
    const add = (o: THREE.Object3D | null) => o && this.overlayGroup.add(o);
    const addFree = (o: THREE.Object3D | null) => o && this.freeOverlay.add(o);

    // Groups: a box around each selected or hovered one, and a dashed one around the open group.
    const boxLines = (ids: Iterable<GroupId>) => concat([...ids].filter((g) => this.doc.groups.has(g)).map((g) => this.groupBox(g)));
    const selectedFaces = [...this.overlay.selectedFaces].filter((f) => m.faces.has(f));
    const selectedEdges = [...this.overlay.selectedEdges].filter((e) => m.halfEdges.has(e));
    const selectedGroups = [...this.overlay.selectedGroups].filter((g) => this.doc.groups.has(g));
    const key = JSON.stringify([selectedFaces, selectedEdges, selectedGroups, this.doc.editing]);
    if (key !== this.selectionKey) {
      this.selectionKey = key;
      this.clearGroup(this.selectionGroup);
      const keep = (o: THREE.Object3D | null) => o && this.selectionGroup.add(o);
      keep(this.tint(selectedFaces, THEME.select, 0.32));
      if (selectedEdges.length) keep(this.lines(concat(selectedEdges.map((e) => edgeSegment(m, e))), this.lineMaterial(THEME.select, 3), 2));
      const selectedBoxes = boxLines(selectedGroups);
      if (selectedBoxes.length) keep(this.lines(selectedBoxes, this.lineMaterial(THEME.select, 2.5), 2));
      if (this.doc.editing !== null) {
        const open = this.groupBox(this.doc.editing);
        if (open.length) keep(this.lines(open, this.lineMaterial(THEME.edge, 1.2, { dashed: true }), 2));
      }
    }
    const hoverBoxes = boxLines(preview.groups ?? []);
    if (hoverBoxes.length) add(this.lines(hoverBoxes, this.lineMaterial(THEME.hover, 2), 2));

    const hoverFaces = (preview.faces ?? []).filter((f) => m.faces.has(f));
    add(this.tint(hoverFaces, THEME.hover, 0.22));
    // Outline only the visible edges, so a curved surface is not striped with its hidden seams.
    const hoverLines = [...surfaceOutline(m, hoverFaces), ...(preview.edges ?? []).filter((e) => m.halfEdges.has(e))].map((e) => edgeSegment(m, e));
    if (hoverLines.length) add(this.lines(concat(hoverLines), this.lineMaterial(THEME.hover, 2.5), 2));

    // Selected and hovered guide lines, drawn over the normal dashed guides.
    const selectedGuides = new Set(this.overlay.selectedGuides);
    const hoveredGuides = new Set(preview.guides ?? []);
    for (const [ids, color, width] of [
      [selectedGuides, THEME.select, 2.5],
      [hoveredGuides, THEME.hover, 2],
    ] as const) {
      const pts: number[] = [];
      for (const id of ids) {
        const g = this.guides.items.get(id);
        if (g?.kind === 'line') pts.push(...this.guideSpan(g));
      }
      if (pts.length) add(this.lines(pts, this.lineMaterial(color, width, { dashed: true }), 2, true));
    }

    // Selected and hovered section planes: their outlines, thicker and in the selection colours.
    const frames = this.doc.sections.items.size && this.doc.sections.visible ? sectionFrames(this.doc) : null;
    if (frames) {
      for (const [ids, color] of [
        [new Set(this.overlay.selectedSections ?? []), THEME.select],
        [new Set(preview.sections ?? []), THEME.hover],
      ] as const) {
        const pts: number[] = [];
        for (const id of ids) {
          const c = frames.get(id);
          if (c) for (let i = 0; i < 4; i++) pts.push(...c[i], ...c[(i + 1) % 4]);
        }
        if (pts.length) addFree(this.lines(pts, this.lineMaterial(color, 3, { onTop: true }), 3));
      }
    }

    const previewLines: PreviewLines[] = [...(preview.lines ?? [])];
    // (A line along an axis, or a locked one, that ends on an edge or a guide is still drawn as such.)
    if ((snap?.axis !== undefined || snap?.kind === 'parallel' || snap?.kind === 'perpendicular' || snap?.locked) && snap.from) {
      const color = snap.axis !== undefined ? (['axisX', 'axisY', 'axisZ'] as const)[snap.axis] : 'parallel';
      // A locked direction is drawn solid and thicker than a passing inference.
      previewLines.push({ points: [snap.from, snap.point], color, dashed: !snap.locked, width: snap.locked ? 3 : 2 });
    }
    const kept = new Map<Vec3[], LineSegments2>();
    for (const l of previewLines) {
      if (l.points.length < 2) continue;
      const material = this.lineMaterial(PREVIEW_COLORS[l.color], l.width ?? 1.5, { dashed: l.dashed, onTop: true });
      if (!l.transform) {
        addFree(this.lines(flatPoints(l.points), material, 3));
        continue;
      }
      const obj = this.keptLines.get(l.points) ?? this.lines(flatPoints(l.points), material, 3);
      obj.material = material;
      const { m, t } = l.transform;
      obj.matrixAutoUpdate = false;
      obj.matrix.set(m[0], m[1], m[2], t[0], m[3], m[4], m[5], t[1], m[6], m[7], m[8], t[2], 0, 0, 0, 1);
      obj.matrixWorldNeedsUpdate = true;
      kept.set(l.points, obj);
      addFree(obj);
    }
    for (const [points, obj] of this.keptLines) if (!kept.has(points)) obj.geometry.dispose();
    this.keptLines = kept;

    const box = preview.box;
    if (box) {
      const x = Math.min(box.from[0], box.to[0]);
      const y = Math.min(box.from[1], box.to[1]);
      Object.assign(this.boxEl.style, { display: 'block', left: `${x}px`, top: `${y}px`, width: `${Math.abs(box.to[0] - box.from[0])}px`, height: `${Math.abs(box.to[1] - box.from[1])}px` });
      this.boxEl.classList.toggle('crossing', box.crossing);
    } else this.boxEl.style.display = 'none';
    this.requestRender();
  }

  /** The 12 edges of a group's bounding box (slightly enlarged), as flat xyz pairs. */
  private groupBox(id: GroupId): Float32Array {
    const b = modelBounds(this.doc.groups.subtree(id).map((g) => g.model));
    if (!b) return new Float32Array();
    const pad = Math.max(...b.max.map((x, i) => x - b.min[i])) * 0.01 + 0.5;
    const lo = b.min.map((x) => x - pad);
    const hi = b.max.map((x) => x + pad);
    const corner = (i: number): number[] => [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]];
    const pairs = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
    return Float32Array.from(pairs.flatMap(([a, c]) => [...corner(a), ...corner(c)]));
  }

  private rebuildGuides(): void {
    this.clearGroup(this.guideGroup);
    this.clearGroup(this.horizonGuides);
    if (!this.guides.visible) return;
    const lines = this.guides.lines();
    if (!lines.length) return;
    this.guideGroup.add(this.lines(lines.flatMap((g) => this.guideSpan(g)), this.lineMaterial(THEME.guide, 1.2, { dashed: true }), 0, true));
    // Again out to the horizon (see `toHorizon`), with the same dashes, so they line up.
    const far = this.lines(lines.flatMap((g) => this.guideSpan(g, HORIZON)), this.lineMaterial(THEME.guide, 1.2, { dashed: true, horizon: true }), 0, true);
    far.frustumCulled = false;
    this.horizonGuides.add(far);
  }

  /**
   * A long stretch of an (infinite) guide line as two segments from its point nearest the model,
   * one each way, as flat xyz pairs. Starting both at that point keeps it exact there (a segment
   * between two far ends would lose it to float precision) and starts the dashes there.
   */
  private guideSpan(g: Extract<Guide, { kind: 'line' }>, length?: number): number[] {
    const sphere = this.sceneSphere();
    const span = length ?? Math.max(sphere.radius, 1000) * 4;
    const c: Vec3 = [sphere.center.x, sphere.center.y, sphere.center.z];
    const t = (c[0] - g.point[0]) * g.dir[0] + (c[1] - g.point[1]) * g.dir[1] + (c[2] - g.point[2]) * g.dir[2];
    const at = (s: number) => [g.point[0] + g.dir[0] * s, g.point[1] + g.dir[1] * s, g.point[2] + g.dir[2] * s];
    return [...at(t), ...at(t - span), ...at(t), ...at(t + span)];
  }

  /** Screen-space parts of the overlay (snap cue, guide points), re-projected every frame. */
  private drawScreenOverlay(): void {
    const proj = this.projector();
    const parts: string[] = [];
    if (this.guides.visible) {
      const selected = new Set(this.overlay.selectedGuides);
      const hovered = new Set(this.overlay.preview.guides ?? []);
      for (const g of this.guides.points()) {
        const s = proj.toScreen(g.pos);
        if (!s) continue;
        const color = selected.has(g.id) ? '#1f5fd6' : hovered.has(g.id) ? '#2f6fe4' : '#3c4048';
        parts.push(cross(s, selected.has(g.id) || hovered.has(g.id) ? 6.5 : 5, color));
      }
    }
    const snap = this.overlay.snap;
    if (snap && snap.kind !== 'ground' && snap.kind !== 'onPlane') {
      const s = proj.toScreen(snap.point);
      if (s) {
        parts.push(marker(snap, s));
        const axis = [tr('Red Axis'), tr('Green Axis'), tr('Blue Axis')][snap.axis ?? 0];
        const label = snap.kind === 'axis' ? [tr('On Red Axis'), tr('On Green Axis'), tr('On Blue Axis')][snap.axis ?? 0] : SNAP_LABELS[snap.kind];
        // On an edge or a guide where the axis crosses it: both are named.
        const both = snap.axis !== undefined && snap.kind !== 'axis' && label ? `${label}, ${axis}` : label;
        const text = snap.locked && label ? tr('{label} (locked)', { label }) : both;
        if (text) parts.push(`<text x="${s[0] + 12}" y="${s[1] + 22}" class="snap-label">${escapeXml(text)}</text>`);
      }
    }
    // Points: selected ones filled, the one under the cursor outlined.
    const m = this.model;
    const selectedPoints = new Set(this.overlay.selectedPoints ?? []);
    for (const v of new Set([...selectedPoints, ...(this.overlay.preview.points ?? [])])) {
      const s = m.vertices.has(v) ? proj.toScreen(m.pos(v)) : null;
      if (s) parts.push(`<rect x="${s[0] - 5}" y="${s[1] - 5}" width="10" height="10" class="point${selectedPoints.has(v) ? ' selected' : ''}"/>`);
    }
    parts.push(...this.drawLabels(proj));
    for (const g of this.overlay.preview.grips ?? []) {
      const s = proj.toScreen(g.at);
      if (s) parts.push(`<rect x="${s[0] - 4.5}" y="${s[1] - 4.5}" width="9" height="9" class="grip${g.hot ? ' hot' : ''}"/>`);
    }
    for (const l of this.overlay.preview.labels ?? []) {
      const s = proj.toScreen(l.at);
      if (s) parts.push(`<text x="${s[0]}" y="${s[1]}" text-anchor="middle" dominant-baseline="middle" class="snap-label preview-label">${escapeXml(l.text)}</text>`);
    }
    const lasso = this.overlay.preview.lasso;
    if (lasso) {
      const pts = lasso.points.map((p) => p.join(',')).join(' ');
      parts.push(`<polygon points="${pts}" class="lasso${lasso.crossing ? ' crossing' : ''}"/>`);
    }
    this.svg.innerHTML = parts.join('');
  }

  /** Position the label elements and return their leader lines and dimension lines (SVG). */
  private drawLabels(proj: Projector): string[] {
    const leaders: string[] = [];
    const selected = new Set(this.overlay.selectedLabels);
    for (const [id, el] of this.labelEls) {
      const l = this.labels.items.get(id);
      if (!l || (l.hidden && !this.hiddenLinesShown)) {
        el.remove();
        this.labelEls.delete(id);
      }
    }
    for (const label of this.hiddenLinesShown ? this.labels.items.values() : this.labels.shown()) {
      let el = this.labelEls.get(label.id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'model-label';
        const id = label.id;
        el.addEventListener('pointerdown', (e) => {
          e.stopPropagation();
          e.preventDefault();
          if (e.button === 0) {
            this.onLabelClick(id, e.shiftKey);
            this.dragLabel(id, e);
          } else if (e.button === 2) this.onLabelContextMenu(id, [e.clientX, e.clientY]);
        });
        el.addEventListener('dblclick', (e) => {
          e.stopPropagation();
          this.onLabelDoubleClick(id);
        });
        el.addEventListener('contextmenu', (e) => e.preventDefault());
        this.labelLayer.append(el);
        this.labelEls.set(label.id, el);
      }
      const a = proj.toScreen(label.anchor);
      const p = proj.toScreen(label.position);
      if (!a || !p) {
        el.style.display = 'none';
        continue;
      }
      el.style.display = '';
      el.classList.toggle('selected', selected.has(label.id));
      el.classList.toggle('hidden-shown', !!label.hidden);
      if (label.end) {
        const dim = this.drawDimension(proj, label.anchor, label.end, label.position);
        const text = label.text || formatLength(dim.length);
        if (el.textContent !== text) el.textContent = text;
        el.classList.add('dimension');
        if (!dim.mid) {
          el.style.display = 'none';
          continue;
        }
        el.style.transform = `translate(${dim.mid[0]}px, ${dim.mid[1]}px) translate(-50%, -50%)`;
        leaders.push(...dim.svg);
        continue;
      }
      if (el.textContent !== label.text) el.textContent = label.text;
      // The text sits at the label position, on the side away from the anchor.
      const left = p[0] < a[0];
      el.style.transform = `translate(${p[0]}px, ${p[1]}px) translate(${left ? '-100%' : '0'}, -50%)`;
      // A label with its text on the point itself (an imported drawing's text) has no leader.
      if (label.anchor.some((x, i) => x !== label.position[i]))
        leaders.push(`<path d="M${a[0]} ${a[1]}L${p[0]} ${p[1]}" class="leader"/><circle cx="${a[0]}" cy="${a[1]}" r="2.5" class="leader-dot"/>`);
    }
    return leaders;
  }

  /**
   * A dimension on screen: dashed extension lines out from both ends of the measured line, a
   * little past the dimension line, and the dimension line with an arrow at each end, so it is
   * clear the value runs from end to end. Returns the SVG, the length and where the text goes.
   */
  private drawDimension(proj: Projector, a: Vec3, b: Vec3, position: Vec3): { svg: string[]; length: number; mid: [number, number] | null } {
    const l = dimensionLayout(a, b, position);
    const [sa, sb, sf, st, sm] = [a, b, l.from, l.to, l.mid].map((p) => proj.toScreen(p));
    if (!sa || !sb || !sf || !st || !sm) return { svg: [], length: l.length, mid: null };
    const svg: string[] = [];
    const unit = (p: [number, number], q: [number, number]): [number, number] | null => {
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      return d < 1e-6 ? null : [(q[0] - p[0]) / d, (q[1] - p[1]) / d];
    };
    const line = (p: [number, number], q: [number, number], cls: string) => svg.push(`<path d="M${p[0]} ${p[1]}L${q[0]} ${q[1]}" class="${cls}"/>`);
    // Extension lines: from a small gap off the line's ends to a little past the dimension line.
    for (const [s, f] of [
      [sa, sf],
      [sb, st],
    ] as const) {
      const u = unit(s, f);
      if (!u || Math.hypot(f[0] - s[0], f[1] - s[1]) < 4) continue;
      line([s[0] + u[0] * 3, s[1] + u[1] * 3], [f[0] + u[0] * 8, f[1] + u[1] * 8], 'dim-ext');
    }
    line(sf, st, 'dim-line');
    // Arrow heads at both ends, pointing out to the extension lines.
    const along = unit(st, sf);
    if (along) {
      for (const [tip, dir] of [
        [sf, along],
        [st, [-along[0], -along[1]]],
      ] as const) {
        const back: [number, number] = [tip[0] - dir[0] * 9, tip[1] - dir[1] * 9];
        const side: [number, number] = [-dir[1] * 3.5, dir[0] * 3.5];
        svg.push(`<path d="M${tip[0]} ${tip[1]}L${back[0] + side[0]} ${back[1] + side[1]}L${back[0] - side[0]} ${back[1] - side[1]}Z" class="dim-arrow"/>`);
      }
    }
    return { svg, length: l.length, mid: sm };
  }

  /** Follow a press on a label: once it moves a few pixels it is a drag (reported with the pick ray). */
  private dragLabel(id: LabelId, down: PointerEvent): void {
    let dragging = false;
    const rayAt = (e: PointerEvent) => screenRay(this.view(), this.clientToLocal([e.clientX, e.clientY]), this.viewport());
    const move = (e: PointerEvent) => {
      if (!dragging && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 4) return;
      dragging = true;
      this.onLabelDrag(id, rayAt(e), false);
      this.requestRender();
    };
    const up = (e: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (dragging) this.onLabelDrag(id, rayAt(e), true);
      this.requestRender();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  // ------------------------------------------------------------------ input

  /** Draw at this share of the screen's resolution (1 = full; lower is faster on slow devices). */
  setResolutionScale(scale: number): void {
    this.renderer.setPixelRatio(Math.max(0.25, window.devicePixelRatio * scale));
    this.resize();
  }

  /** Stop a glide that is still running (any new input does). */
  private stopGlide(): void {
    this.glideRun++;
    this.glide.reset();
  }

  private clientToLocal([x, y]: ScreenPoint): [number, number] {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return [x - rect.left, y - rect.top];
  }

  /** (Re)start the touch gesture from the fingers down now, so adding or lifting one never jumps. */
  private startTouchGesture(): void {
    this.glide.reset();
    const ids = [...this.touches.keys()].slice(0, 2);
    if (!ids.length) {
      this.touchGesture = null;
      return;
    }
    if (!this.touchGesture) this.rememberView();
    const last = ids.map((id) => this.touches.get(id)!);
    const at = last.length === 1 ? last[0] : midpoint(last[0], last[1]);
    const pivot = this.focusPoint(this.clientToLocal(at));
    const depth = Math.max(pivot.clone().sub(this.camera.position).dot(this.nav.forward()), this.camera.near);
    this.touchGesture = { ids, last, pivot, depth };
  }

  private touchDown(e: PointerEvent): void {
    e.preventDefault();
    this.stopGlide();
    capturePointer(this.renderer.domElement, e.pointerId, true);
    this.touches.set(e.pointerId, [e.clientX, e.clientY]);
    this.tap = this.touches.size === 1 ? { x: e.clientX, y: e.clientY, moved: false } : null;
    this.startTouchGesture();
  }

  private touchMove(e: PointerEvent): void {
    this.touches.set(e.pointerId, [e.clientX, e.clientY]);
    const g = this.touchGesture;
    if (!g || !g.ids.includes(e.pointerId)) return;
    if (this.tap && Math.hypot(e.clientX - this.tap.x, e.clientY - this.tap.y) > TAP_SLOP_PX) this.tap.moved = true;
    const now = g.ids.map((id) => this.touches.get(id)!);
    const t = performance.now();
    if (now.length === 1) {
      const dx = now[0][0] - g.last[0][0];
      const dy = now[0][1] - g.last[0][1];
      this.nav.pan(dx, dy, g.depth, this.renderer.domElement.clientHeight);
      this.glide.move(dx, dy, t);
    } else {
      const step = twoFingerStep([g.last[0], g.last[1]], [now[0], now[1]]);
      if (step.zoomSteps) this.nav.zoomToward(g.pivot, step.zoomSteps);
      this.nav.orbit(step.orbit[0], step.orbit[1], g.pivot);
      this.glide.move(step.orbit[0], step.orbit[1], t);
    }
    g.last = now;
    this.requestRender();
  }

  private touchUp(e: PointerEvent): void {
    this.touches.delete(e.pointerId);
    capturePointer(this.renderer.domElement, e.pointerId, false);
    const g = this.touchGesture;
    if (this.touches.size) {
      this.tap = null;
      this.startTouchGesture(); // carry on with the fingers still down
      return;
    }
    this.touchGesture = null;
    const now = performance.now();
    if (this.tap && !this.tap.moved && e.type === 'pointerup') {
      const last = this.lastTap;
      if (last && now - last.time < DOUBLE_TAP_MS && Math.hypot(e.clientX - last.x, e.clientY - last.y) < DOUBLE_TAP_PX) {
        this.lastTap = null;
        this.recenterOn(this.focusPoint(this.local(e)));
      } else this.lastTap = { time: now, x: e.clientX, y: e.clientY };
    } else if (g && e.type === 'pointerup' && this.glide.release(now)) {
      const run = ++this.glideRun;
      const pan = g.ids.length === 1;
      const frame = () => {
        if (run !== this.glideRun) return;
        const d = this.glide.step(performance.now());
        if (!d) return;
        if (pan) this.nav.pan(d[0], d[1], g.depth, this.renderer.domElement.clientHeight);
        else this.nav.orbit(d[0], d[1], g.pivot);
        this.requestRender();
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }
    this.tap = null;
  }

  private resize(): void {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    for (const m of this.lineMaterials) m.resolution.set(w, h);
    this.requestRender();
  }

  private local(e: MouseEvent): [number, number] {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  }

  /**
   * Face and edge under a viewport position in the model being edited (model ids and hit points),
   * and the nearest face of other geometry (a group, or the rest of the model) if it is in front.
   * Things of the edited model behind that are hidden.
   */
  private hitsAt(screen: [number, number]) {
    if (!this.data) return { face: null, edge: null, other: null };
    const viewport = this.viewport();
    const ndc = new THREE.Vector2((screen[0] / viewport.width) * 2 - 1, -(screen[1] / viewport.height) * 2 + 1);
    const wire = this.faceStyle === 'wireframe';
    const keep = this.sectionKeep();
    const hits = pickHits({ camera: this.view(), ndc, viewport, faceObjects: wire ? [] : [this.frontMesh, this.backMesh], data: this.data, seeThrough: this.faceStyle === 'xray', keep });
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, this.view());
    // The raycaster ignores .visible: leave out hidden meshes (a faded layer's back is its front).
    const meshes = wire ? [] : this.layers.flatMap((l) => [l.front, l.back]).filter((m) => m.visible);
    const hit = raycaster.intersectObjects(meshes, false).find((h) => h.faceIndex !== undefined && h.faceIndex !== null && (!keep || keep([h.point.x, h.point.y, h.point.z])));
    const layer = hit && this.layers.find((l) => l.front === hit.object || l.back === hit.object);
    if (!hit || !layer || (hits.face && hits.face.distance <= hit.distance)) return { ...hits, other: null };
    const other = { owner: layer.owner, face: layer.data.triangleFaces[hit.faceIndex!], point: [hit.point.x, hit.point.y, hit.point.z] as Vec3, distance: hit.distance };
    // An edge of the edited model behind the other geometry is hidden by it.
    const edge = hits.edge && (this.faceStyle === 'xray' || hits.edge.distance <= hit.distance * (1 + 1e-3)) ? hits.edge : null;
    return { face: null, edge, other };
  }

  /** With a section cut: whether a point is on the side that shows (so it can be picked). */
  /** The plane cutting the view: one being moved, else the active one. */
  private cutPlane(): { id: SectionId; point: Vec3; normal: Vec3 } | undefined {
    const live = this.sectionLive;
    if (live && this.doc.sections.items.has(live.id)) return live;
    return this.doc.sections.activePlane();
  }

  private sectionKeep(): ((p: Vec3) => boolean) | undefined {
    const s = this.cutPlane();
    return s ? sectionKeeps(s) : undefined;
  }

  /**
   * The section cut: the view is clipped at the active plane (the backdrop is not), the cut
   * through each visible model is outlined and filled, and the planes are drawn (if shown).
   */
  private rebuildSection(): void {
    this.clearGroup(this.sectionGroup);
    this.clearGroup(this.freeSection);
    const sections = this.doc.sections;
    const active = this.cutPlane();
    this.renderer.clippingPlanes = active
      ? [new THREE.Plane(new THREE.Vector3(...active.normal).negate(), active.normal[0] * active.point[0] + active.normal[1] * active.point[1] + active.normal[2] * active.point[2] + SECTION_EPS)]
      : [];
    if (active) {
      const lines: number[] = [];
      const fill: number[] = [];
      const owners: (GroupId | null)[] = [null, ...this.doc.groups.items.keys()];
      for (const owner of owners) {
        if (owner !== null && this.doc.groups.isHidden(owner)) continue;
        const cut = sectionCut(this.doc.modelOf(owner), active.point, active.normal);
        for (const [a, b] of cut.segments) lines.push(...a, ...b);
        for (const p of cut.fill) fill.push(...p);
      }
      if (fill.length && this.faceStyle !== 'wireframe') {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(fill), 3));
        const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: THEME.sectionFill, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
        this.sectionGroup.add(mesh);
      }
      if (lines.length) this.sectionGroup.add(this.lines(lines, this.lineMaterial(THEME.sectionCut, 2.5), 1));
    }
    if (!sections.visible || !sections.items.size) return;
    const frames = sectionFrames(this.doc);
    const live = this.sectionLive;
    if (live && frames.has(live.id)) {
      const b = modelBounds(this.doc.allModels()) ?? { min: [-1000, -1000, 0] as Vec3, max: [1000, 1000, 1000] as Vec3 };
      frames.set(live.id, planeFrame(live.point, live.normal, b.min, b.max));
    }
    for (const s of sections.items.values()) {
      const on = s.id === active?.id;
      const c = frames.get(s.id)!;
      const pts: number[] = [];
      for (let i = 0; i < 4; i++) pts.push(...c[i], ...c[(i + 1) % 4]);
      // Arrows from two corners pointing to the side that shows.
      const size = Math.hypot(c[1][0] - c[0][0], c[1][1] - c[0][1], c[1][2] - c[0][2]) * 0.06;
      for (const corner of [c[0], c[2]]) {
        const tip: Vec3 = [corner[0] - s.normal[0] * size, corner[1] - s.normal[1] * size, corner[2] - s.normal[2] * size];
        pts.push(...corner, ...tip);
      }
      this.freeSection.add(this.lines(pts, this.lineMaterial(on ? THEME.section : THEME.sectionIdle, on ? 2 : 1.2, { dashed: !on }), 1));
    }
  }

  /** Pick at a viewport position and package it for the tools. */
  sample(screen: [number, number], e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey?: boolean }, down: boolean): PointerSample {
    const ray = screenRay(this.view(), screen, this.viewport());
    const hits = this.hitsAt(screen);
    const face: PointerSample['faceHit'] = hits.face ? { face: hits.face.face, point: hits.face.point, distance: hits.face.distance } : null;
    return { screen, ray, faceHit: face, edge: hits.edge?.edge ?? null, otherHit: hits.other, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: !!e.altKey, down };
  }

  /**
   * The point under the cursor for navigation (orbit pivot, zoom and re-centre target): the edge
   * under the cursor if there is one in front (so corners and silhouettes count, where the ray
   * just misses the faces), else the face hit, else the ground plane, else a point at the
   * scene's depth.
   */
  private focusPoint(screen: [number, number]): THREE.Vector3 {
    const hits = this.hitsAt(screen);
    if (hits.edge && (!hits.face || hits.edge.distance <= hits.face.distance * (1 + 1e-3))) return new THREE.Vector3(...hits.edge.point);
    if (hits.face) return new THREE.Vector3(...hits.face.point);
    if (hits.other) return new THREE.Vector3(...hits.other.point);
    const r = screenRay(this.view(), screen, this.viewport());
    const ray = new THREE.Ray(new THREE.Vector3(...r.origin), new THREE.Vector3(...r.dir));
    const ground = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), new THREE.Vector3());
    const sphere = this.sceneSphere();
    const sceneDepth = Math.max(this.camera.position.distanceTo(sphere.center), sphere.radius);
    if (ground && ground.distanceTo(this.camera.position) < sceneDepth * 20) return ground;
    return ray.at(sceneDepth, new THREE.Vector3());
  }

  private bindInput(): void {
    const el = this.renderer.domElement;
    el.addEventListener('contextmenu', (e) => e.preventDefault());

    el.addEventListener('pointerdown', (e) => {
      const screen = this.local(e);
      if (this.viewerMode && e.pointerType !== 'mouse') {
        this.touchDown(e);
        return;
      }
      this.stopGlide();
      if (this.viewerMode && e.button === 0) return; // nothing to click on in Viewer mode
      if (e.button === 0 && !this.leftDragNavigation) {
        this.leftDown = true;
        capturePointer(el, e.pointerId, true);
        this.onPointer('down', this.sample(screen, e, true));
        return;
      }
      // Double-click with the middle button: re-centre on the point under the cursor.
      // Browsers only report dblclick for the left button, so detect two quick presses here.
      if (e.button === 1) {
        const now = performance.now();
        const last = this.lastOrbitPress;
        this.lastOrbitPress = { time: now, x: e.clientX, y: e.clientY };
        if (last && now - last.time < 500 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 6) {
          e.preventDefault();
          this.lastOrbitPress = null;
          this.recenterOn(this.focusPoint(screen));
          return;
        }
      }
      const mode = dragModeFor(e.button, this.leftDragNavigation);
      if (!mode) return;
      e.preventDefault();
      const viewsBefore = this.views.size;
      this.rememberView();
      const pivot = this.focusPoint(screen);
      const depth = Math.max(pivot.clone().sub(this.camera.position).dot(this.nav.forward()), this.camera.near);
      this.drag = { mode, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, button: e.button, viewsBefore, pivot, depth, pointerId: e.pointerId };
      this.dragEase.reset(); // rememberView stopped the last drag's easing
      this.dragEaseOf = { mode, pivot, depth };
      capturePointer(el, e.pointerId, true);
      el.classList.add(mode === 'orbit' ? 'is-orbiting' : mode === 'zoom' ? 'is-zooming' : 'is-panning');
    });

    el.addEventListener('pointermove', (e) => {
      if (this.touches.has(e.pointerId)) {
        this.touchMove(e);
        return;
      }
      if (this.drag && e.pointerId === this.drag.pointerId) {
        const dx = e.clientX - this.drag.x;
        const dy = e.clientY - this.drag.y;
        this.drag.x = e.clientX;
        this.drag.y = e.clientY;
        this.dragEase.add(dx, dy);
        if (this.dragEaseRun !== this.recenterAnimation) this.runDragEase();
        return;
      }
      if (this.viewerMode) return;
      if (this.easing()) this.hoverEvent = e;
      else this.onPointer('move', this.sample(this.local(e), e, this.leftDown));
    });

    const endDrag = (e: PointerEvent) => {
      if (this.touches.has(e.pointerId)) {
        this.touchUp(e);
        return;
      }
      if (e.button === 0 && this.leftDown) {
        this.leftDown = false;
        capturePointer(el, e.pointerId, false);
        this.onPointer('up', this.sample(this.local(e), e, false));
        return;
      }
      if (!this.drag || e.pointerId !== this.drag.pointerId) return;
      const d = this.drag;
      this.drag = null;
      capturePointer(el, e.pointerId, false);
      el.classList.remove('is-orbiting', 'is-panning', 'is-zooming');
      // Right button pressed and released in place: a right-click, not an orbit.
      if (e.type === 'pointerup' && d.button === 2 && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 5) {
        if (this.views.size > d.viewsBefore) this.views.pop(); // the orbit that never happened
        this.dragEase.reset();
        if (this.viewerMode) return;
        this.onContextMenu(this.sample(this.local(e), e, false), [e.clientX, e.clientY]);
        return;
      }
      // While the view is still easing to a stop, the hover is updated when it gets there.
      if (this.viewerMode) return;
      if (this.easing()) this.hoverEvent = e;
      else this.onPointer('move', this.sample(this.local(e), e, false));
    };
    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);
    el.addEventListener('dblclick', (e) => {
      if (e.button === 0 && !this.viewerMode) this.onPointer('dblclick', this.sample(this.local(e), e, false));
    });

    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.stopGlide();
        // Normalise lines/pages to pixels, then about one zoom step per notch (100px).
        const px = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * el.clientHeight : e.deltaY;
        const screen = this.local(e);
        const now = performance.now();
        if (now - this.lastWheel > 700) this.rememberView();
        this.lastWheel = now;
        // Zooming keeps the point under a still cursor in place, so it only needs picking again
        // when the cursor moves (picking a busy model is slow).
        const still = this.wheelZoom.active && Math.hypot(screen[0] - this.wheelScreen[0], screen[1] - this.wheelScreen[1]) < 2;
        if (!still) {
          this.wheelFocus = this.focusPoint(screen);
          this.wheelScreen = screen;
        }
        this.hoverEvent = e;
        if (this.wheelRun !== this.recenterAnimation) this.wheelZoom.reset(); // stopped by other navigation
        this.wheelZoom.add(-px / 100);
        if (this.wheelRun !== this.recenterAnimation) this.runWheelZoom();
      },
      { passive: false },
    );
  }

  /**
   * Move the camera by the drag movement still to come, a share each frame, until it is all used
   * (after the button is let go too, so the view eases to a stop). Another camera move stops it.
   */
  private runDragEase(): void {
    const id = (this.dragEaseRun = this.recenterAnimation);
    const el = this.renderer.domElement;
    let last = performance.now() - FIRST_FRAME_MS;
    const frame = (time: number) => {
      const of = this.dragEaseOf;
      if (id !== this.recenterAnimation || !of) return;
      const [dx, dy] = this.dragEase.take(frameMs(time, last));
      last = time;
      if (of.mode === 'orbit') this.nav.orbit(dx, dy, of.pivot);
      else if (of.mode === 'zoom') this.nav.zoomToward(of.pivot, -dy / 40);
      else this.nav.pan(dx, dy, of.depth, el.clientHeight);
      this.requestRender();
      if (this.dragEase.active) {
        requestAnimationFrame(frame);
        return;
      }
      this.dragEaseRun = -1;
      this.hoverAfterEasing();
    };
    requestAnimationFrame(frame);
  }

  /** Whether the view is still easing after a wheel turn or a drag (hover picking waits). */
  private easing(): boolean {
    return (this.wheelZoom.active && this.wheelRun === this.recenterAnimation) || (this.dragEase.active && this.dragEaseRun === this.recenterAnimation);
  }

  /** The view has stopped: update the hover and snap under the cursor once. */
  private hoverAfterEasing(): void {
    const e = this.hoverEvent;
    if (!e || this.easing() || this.drag) return;
    this.hoverEvent = null;
    if (!this.viewerMode) this.onPointer('move', this.sample(this.local(e), e, this.leftDown));
  }

  /** Ease the wheel zoom in over the next frames; stops when another camera move takes over. */
  private runWheelZoom(): void {
    const id = (this.wheelRun = this.recenterAnimation);
    let last = performance.now() - FIRST_FRAME_MS;
    const frame = (time: number) => {
      if (id !== this.recenterAnimation) return; // the next wheel turn drops what was left
      this.nav.zoomToward(this.wheelFocus, this.wheelZoom.take(frameMs(time, last)));
      last = time;
      this.requestRender();
      if (this.wheelZoom.active) {
        requestAnimationFrame(frame);
        return;
      }
      this.wheelRun = -1;
      this.hoverAfterEasing();
    };
    requestAnimationFrame(frame);
  }
}

/**
 * Easing starts as if a 60 Hz frame had already passed: the first frame can begin before the
 * event that asked for it, and should still move.
 */
const FIRST_FRAME_MS = 1000 / 60;

/** How long an animation frame lasted, for easing; long gaps (a hidden tab) count as 100 ms. */
function frameMs(time: number, last: number): number {
  return Math.min(Math.max(time - last, 0), 100);
}

let materialCounter = 0;

/** Segment points as one flat array of coordinates. */
function flatPoints(points: readonly Vec3[]): Float32Array {
  const out = new Float32Array(points.length * 3);
  for (let i = 0; i < points.length; i++) out.set(points[i], i * 3);
  return out;
}

function concat(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const cross = ([x, y]: [number, number], r: number, color: string) =>
  `<path d="M${x - r} ${y - r}L${x + r} ${y + r}M${x - r} ${y + r}L${x + r} ${y - r}" stroke="${color}" stroke-width="1.5"/>`;

/** The snap cue: a distinct shape and colour per kind of inference. */
function marker(snap: Snap, [x, y]: [number, number]): string {
  switch (snap.kind) {
    case 'endpoint':
    case 'origin':
      return `<circle cx="${x}" cy="${y}" r="5.5" class="snap snap-endpoint"/>`;
    case 'midpoint':
      return `<circle cx="${x}" cy="${y}" r="5.5" class="snap snap-midpoint"/>`;
    case 'centre':
      return `<path d="M${x - 5} ${y - 5}L${x + 5} ${y + 5}M${x - 5} ${y + 5}L${x + 5} ${y - 5}" class="snap-centre"/>`;
    case 'onEdge':
      return `<rect x="${x - 4.5}" y="${y - 4.5}" width="9" height="9" class="snap snap-edge"/>`;
    case 'onFace':
      return `<path d="M${x} ${y - 6}L${x + 6} ${y}L${x} ${y + 6}L${x - 6} ${y}Z" class="snap snap-face"/>`;
    case 'axis':
      return `<circle cx="${x}" cy="${y}" r="4.5" class="snap snap-axis-${snap.axis ?? 0}"/>`;
    case 'parallel':
    case 'perpendicular':
      return `<circle cx="${x}" cy="${y}" r="4.5" class="snap snap-parallel"/>`;
    case 'guideIntersection':
    case 'guidePoint':
      return cross([x, y], 6, '#1d1f23');
    case 'onGuide':
      return `<rect x="${x - 4}" y="${y - 4}" width="8" height="8" class="snap snap-guide"/>`;
    default:
      return '';
  }
}

/**
 * A new, empty geometry for objects that share one, freeing the old one. Setting new attributes on
 * the old geometry would leave the replaced attributes' buffers on the graphics card: three.js
 * frees them only when the geometry they belong to is disposed.
 */
function freshGeometry(...objects: (THREE.Mesh | THREE.LineSegments)[]): THREE.BufferGeometry {
  const old = objects[0].geometry;
  const g = new THREE.BufferGeometry();
  for (const o of objects) o.geometry = g;
  old.dispose();
  return g;
}

/** Pointer capture keeps a drag alive outside the canvas; it is optional, so never let it throw. */
function capturePointer(el: Element, pointerId: number, on: boolean): void {
  try {
    if (on) el.setPointerCapture(pointerId);
    else if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
  } catch {
    // Pointer already gone (or synthetic); dragging still works while the cursor is over the canvas.
  }
}

/** How far lines drawn "to the horizon" reach (mm): far enough to look endless from any view. */
const HORIZON = 1e12;

/**
 * Make a line material draw out to the horizon. The view's far limit sits just past the model (for
 * depth precision), so the axes and guide lines are drawn a second time after the model, wherever
 * nothing else was drawn (the depth buffer is still clear). Each point is put just inside the far
 * limit (the sky-box trick; exactly at it, some drivers drop them), so the far limit never cuts
 * them and the model still hides them.
 */
function toHorizon(m: THREE.Material): void {
  Object.assign(m, { depthWrite: false, depthFunc: THREE.LessEqualDepth });
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(/}\s*$/, '  gl_Position.z = gl_Position.w * 0.999999;\n}');
  };
  m.customProgramCacheKey = () => 'horizon';
}

/** The axes again, out to the horizon (see `toHorizon`). */
function buildHorizonAxes(): THREE.Group {
  const group = buildAxes(HORIZON);
  group.traverse((o) => {
    if (!(o instanceof THREE.Line)) return;
    toHorizon(o.material as THREE.Material);
    o.frustumCulled = false;
  });
  return group;
}

/** Red/green/blue axes: solid on the positive side, dotted on the negative side. */
function buildAxes(L = 1e6): THREE.Group {
  const group = new THREE.Group();
  const axes: [THREE.Vector3, number][] = [
    [new THREE.Vector3(1, 0, 0), THEME.axisX],
    [new THREE.Vector3(0, 1, 0), THEME.axisY],
    [new THREE.Vector3(0, 0, 1), THEME.axisZ],
  ];
  for (const [dir, color] of axes) {
    const pos = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), dir.clone().multiplyScalar(L)]), new THREE.LineBasicMaterial({ color }));
    const neg = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), dir.clone().multiplyScalar(-L)]),
      new THREE.LineDashedMaterial({ color, dashSize: 6, gapSize: 6, scale: 1 }),
    );
    neg.computeLineDistances();
    group.add(pos, neg);
  }
  group.renderOrder = -1;
  return group;
}

function faceMaterial(color: THREE.ColorRepresentation, side: THREE.Side): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ color, side, flatShading: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
}

/** Text made safe to put in SVG markup. */
function escapeXml(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}
