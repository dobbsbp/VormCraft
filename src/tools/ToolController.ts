import { Model, type FaceId, type HalfEdgeId, type HideSetId, type MaterialId } from '../core/model/Model';
import { volume } from '../core/check/measure';
import { solidReport, solidsMadeWorse } from '../core/check/solid';
import { erase } from '../core/ops/erase';
import { inheritMaterials, unpaintMaterial } from '../core/ops/materials';
import type { Document, DocumentSnapshot } from '../doc/Document';
import type { DisplayUnits } from '../doc/Units';
import type { ComponentId, Group, GroupId } from '../doc/Groups';
import type { TagId } from '../doc/Tags';
import type { VersionKind } from '../doc/Versions';
import { openVersion, recordVersion } from '../io/versions';
import type { SkpImport, SkpPart } from '../io/skpImport';
import type { DrawingLabel, DrawingPart } from '../io/dxfImport';
import { ALL_PARTS, applyScene, captureScene, type SceneId, type SceneParts, type SceneView } from '../doc/Scenes';
import { extractGeometry, mergeGeometry, modelBounds } from '../core/ops/group';
import { cutSolids, mergeFlatFaces, shapesOf, unifySolids } from '../core/ops/mergeShapes';
import { insideOutSolids, orientSolidsOutward, reverseFaces } from '../core/ops/orient';
import { partOfSolid, separateSolid } from '../core/ops/separate';
import { modelKey } from '../core/model/modelKey';
import { scaling, selectionVertices, transformVertices } from '../core/ops/transform';
import { pointVertices } from '../core/ops/points';
import { edgeId } from './Selection';
import { History } from '../doc/History';
import { facesWithCurveEdges, smoothSurface, surfaceOutline } from '../core/model/surfaces';
import type { LabelId } from '../doc/Labels';
import { sectionKeeps } from '../doc/Sections';
import { sameSun, startingSun, type Sun } from '../doc/Sun';
import { ArcTool } from './ArcTool';
import { CircleTool } from './CircleTool';
import { guideAt } from './guidePick';
import { LassoTool } from './LassoTool';
import { LineTool } from './LineTool';
import { MoveTool } from './MoveTool';
import { RotateTool } from './RotateTool';
import { ScaleTool } from './ScaleTool';
import { TextTool } from './TextTool';
import { EraserTool } from './EraserTool';
import { NavigationTool } from './NavigationTool';
import { infer } from './inference';
import { OffsetTool } from './OffsetTool';
import { FollowMeTool } from './FollowMeTool';
import { SectionTool } from './SectionTool';
import { sectionAt } from './sectionPick';
import { WallTool } from './WallTool';
import { PaintTool } from './PaintTool';
import { PushPullTool } from './PushPullTool';
import { RectangleTool } from './RectangleTool';
import { RotatedRectangleTool } from './RotatedRectangleTool';
import { ZoomWindowTool } from './ZoomWindowTool';
import { SelectTool } from './SelectTool';
import { Selection } from './Selection';
import { TapeMeasureTool } from './TapeMeasureTool';
import { distance, normalize, scale, sub, type Vec3 } from '../core/math/vec3';
import { makePlane } from '../core/math/plane';
import { dimensionDragPoint, dimensionLayout } from './dimension';
import { AXES, rayPlane } from './geom';
import { PlaceTool, type Placeable } from './PlaceTool';
import type { AxisLock, InferenceHints, Preview, Projector, Ray, SolidShape, Snap, Tool, ToolContext, ToolEvent, ToolId } from './types';
import { ONE_SOLID, SubtractTool } from './SubtractTool';
import { formatLength, setActiveUnits } from './units';
import { DimensionTool } from './DimensionTool';
import { counted } from '../i18n/counts';
import { locale, tr } from '../i18n';

/** A pointer sample from the viewport after picking (the viewer's part of the job). */
export interface PointerSample {
  screen: [number, number];
  ray: Ray;
  /** The face hit in the model being edited, unless other geometry is in front of it. */
  faceHit: { face: FaceId; point: Vec3; distance: number } | null;
  edge: HalfEdgeId | null;
  /**
   * The nearest face hit in other geometry (a group, or the rest of the model while a group is
   * open) when it is in front: `owner` is the group it belongs to (null: the top level).
   */
  otherHit?: { owner: GroupId | null; face: FaceId; point: Vec3; distance: number } | null;
  shift: boolean;
  ctrl: boolean;
  alt?: boolean;
  down: boolean;
}

/** Undo labels of changes that erase on purpose (and so may open a solid). */
const ERASING = new Set([tr('Erase'), tr('Eraser')]);

/**
 * Runs the active tool: turns pointer samples into tool events (with inference), routes typed
 * Measurements input, applies model changes atomically (rolling back on error), and tells the
 * UI when anything visible changed.
 */
/** What is hidden in the whole design (`ToolController.hiddenCount`). */
export interface HiddenCount {
  groups: number;
  lines: number;
  faces: number;
  labels: number;
  tags: number;
}

/** How many things are hidden altogether. */
export function hiddenTotal(c: HiddenCount): number {
  return c.groups + c.lines + c.faces + c.labels + c.tags;
}

/** One Hide still hiding something (`ToolController.hideSets`). */
/** A component as the Components panel lists it. */
export interface ComponentRow {
  id: ComponentId;
  name: string;
  description: string;
  /** Placed from the Library. */
  library: boolean;
  /** From the Library, but edited since. */
  changed: boolean;
  faces: number;
  copies: number;
  /** How many of the copies are hidden. */
  hidden: number;
}

export interface HideSet {
  id: HideSetId;
  /** When it was hidden (ms since 1970); null for things hidden before hides were told apart. */
  time: number | null;
  faces: number;
  lines: number;
  groups: number;
  labels: number;
}

/** What is hidden, in words: "6 faces, 12 lines, 1 group". */
export function hiddenSummary(c: Partial<HiddenCount>): string {
  return [counted(c.faces, 'face'), counted(c.lines, 'line'), counted(c.groups, 'group'), counted(c.labels, 'label'), counted(c.tags, 'tag')].filter(Boolean).join(', ');
}

export class ToolController {
  readonly selection = new Selection();
  readonly tools: Record<ToolId, Tool>;
  tool: Tool;
  /** Last inferred point (drawn as the snap cue). */
  snap: Snap | null = null;
  /** Arrow-key inference lock for the current step (cleared by a click, Escape or a tool change). */
  lock: AxisLock | null = null;
  /** Direction of the edge most recently under the cursor (for the parallel lock). */
  private lastEdgeDir: Vec3 | null = null;
  /** The edge direction captured when ↓ was pressed (hovering other edges later does not change it). */
  private lockDir: Vec3 | null = null;
  /** Error from the last action, shown in the status bar until the next action. */
  error: string | null = null;
  /** Information (e.g. "Saved part.vorm"), shown until the next action. */
  notice: string | null = null;
  /** Called after the model or guides changed (rebuild display). */
  onModelChanged: () => void = () => {};
  /** Called after anything visible changed (overlay, status bar, Measurements box). */
  onUpdate: () => void = () => {};
  /** Zoom Window finished: zoom the view to this screen box. */
  onZoomWindow: (from: [number, number], to: [number, number]) => void = () => {};
  /** Ask a yes/no question (the app shows a dialog). Tests answer yes. */
  ask: (message: string) => boolean | Promise<boolean> = () => true;

  readonly history = new History();
  /** True when the document changed since it was last saved or opened. */
  dirty = false;
  /** The context tools run in (exposed for tests that drive tools with hand-built events). */
  readonly ctx: ToolContext;
  private pressAt: [number, number] | null = null;

  constructor(
    readonly doc: Document,
    private readonly projector: () => Projector,
  ) {
    setActiveUnits(doc.units);
    this.ctx = {
      doc,
      selection: this.selection,
      apply: (change, base, label) => this.apply(change, base, this.tool, label),
      confirm: (message, action) => {
        const answer = this.ask(message);
        if (answer === true) action();
        else if (answer !== false) void answer.then((ok) => ok && this.run(action));
      },
      projector,
      enterGroup: (id) => this.enterGroup(id),
      exitGroup: () => this.exitGroup(),
      showingHidden: () => this.showHidden,
    };
    this.tools = {
      select: new SelectTool(this.ctx),
      rectangle: new RectangleTool(this.ctx),
      rectangle3: new RotatedRectangleTool(this.ctx),
      circle: new CircleTool(this.ctx),
      polygon: new CircleTool(this.ctx, 'polygon'),
      pie: new ArcTool(this.ctx, 'pie'),
      pushpull: new PushPullTool(this.ctx),
      offset: new OffsetTool(this.ctx),
      followMe: new FollowMeTool(this.ctx),
      section: new SectionTool(this.ctx),
      wall: new WallTool(this.ctx),
      paint: new PaintTool(
        this.ctx,
        () => this.paintMaterial,
        (m) => this.setPaintMaterial(m),
      ),
      tape: new TapeMeasureTool(this.ctx),
      eraser: new EraserTool(this.ctx),
      lasso: new LassoTool(this.ctx),
      line: new LineTool(this.ctx),
      arc2: new ArcTool(this.ctx, 'arc2'),
      arc3: new ArcTool(this.ctx, 'arc3'),
      arc: new ArcTool(this.ctx, 'arc'),
      scale: new ScaleTool(this.ctx),
      move: new MoveTool(this.ctx),
      rotate: new RotateTool(this.ctx),
      text: new TextTool(this.ctx),
      dimension: new DimensionTool(this.ctx),
      orbit: new NavigationTool('orbit'),
      pan: new NavigationTool('pan'),
      zoom: new NavigationTool('zoom'),
      zoomWindow: new ZoomWindowTool((from, to) => this.onZoomWindow(from, to)),
      subtract: new SubtractTool(
        this.ctx,
        (face, group) => this.solidShapeAt(face, group),
        () => this.selectedShapes(),
        (keep, cutters, keepCutters) => this.cutShapes('subtract', keep, cutters, keepCutters),
      ),
      place: new PlaceTool(
        this.ctx,
        (g) => {
          this.setTool('select');
          this.selection.set([], [], [], [g]);
        },
        () => this.setTool('select'),
      ),
    } as Omit<Record<ToolId, Tool>, 'text3d'> as Record<ToolId, Tool>;
    // 3D Text has no tool of its own: the app asks for the text, then places it.
    this.tools.text3d = this.tools.place;
    this.tool = this.tools.select;
    this.selection.onChange(() => this.onUpdate());
  }

  setTool(id: ToolId): void {
    this.notice = null;
    this.lock = null;
    this.tool.cancel();
    this.tool = this.tools[id];
    this.snap = null;
    this.error = null;
    this.onUpdate();
  }

  /**
   * Apply a change as one undoable step; on failure restore the document exactly and rethrow.
   * With `base` the last step is redone with new values (re-dimensioning) and stays one step.
   */
  private apply(change: () => void, base: DocumentSnapshot | undefined, by: Tool | null, label = by?.name ?? tr('Edit'), inherit = true): DocumentSnapshot {
    if (this.previewing) throw new Error(tr('You are looking at an earlier version: Restore it, or go Back to now, to make changes'));
    const before = this.doc.snapshot();
    const marks = this.onUnmarkedChange ? this.modelMarks(before) : null;
    try {
      if (base) this.doc.restore(base);
      change();
      // A change inside a component instance changes the component: its other instances follow.
      if (this.doc.editing !== null) this.doc.groups.syncFrom(this.doc.editing);
      this.doc.groups.prune();
      // New faces cut from painted faces keep their paint.
      const was = this.doc.editing === null ? (base ?? before).model : (base ?? before).groups.get(this.doc.editing)?.model;
      if (was && inherit) inheritMaterials(was, this.doc.model);
      this.doc.model.validate();
      if (this.onSolidsWorse && was) {
        const worse = solidsMadeWorse(solidReport(was), solidReport(this.doc.model));
        // Erasing faces opens a solid on purpose.
        if (worse && !(ERASING.has(label) && !/inside out|pressed/.test(worse))) this.onSolidsWorse(label, worse);
      }
      if (marks) this.checkMarks(marks, label);
    } catch (err) {
      this.doc.restore(before);
      throw err;
    }
    if (base) this.history.amendLast(label);
    else {
      this.history.record(label, before);
      // Only the tool that made the latest change may re-dimension it.
      for (const t of Object.values(this.tools)) if (t !== by) t.reset();
    }
    this.dirty = true;
    this.afterDocumentChange();
    return base ?? before;
  }

  /**
   * Development builds and tests: told when a change made solids worse (opened one, turned one
   * inside out, left two pressed face to face), which a tool should never do by accident. Throwing
   * from it refuses the change. Off (null) in released builds: the check costs time on big models.
   */
  onSolidsWorse: ((label: string, problem: string) => void) | null = null;

  /**
   * Development builds and tests: told when a change altered a model without moving its version
   * (a direct write to a record with no `touch()`), which would leave a stale drawing on screen and
   * a stale copy in undo. Throwing from it refuses the change. Off in released builds.
   */
  onUnmarkedChange: ((label: string, problem: string) => void) | null = null;

  /** Every model's version and fingerprint, and the snapshot copies' fingerprints (never changed). */
  private modelMarks(snapshot: DocumentSnapshot) {
    const live = [...this.doc.allModels(), ...[...this.doc.groups.components.values()].flatMap((c) => c.parts.map((p) => p.model))];
    const copies = [snapshot.model, ...[...snapshot.groups.items.values()].map((g) => g.model), ...[...snapshot.groups.components.values()].flatMap((c) => c.parts.map((p) => p.model))];
    return {
      live: new Map(live.map((m) => [m, { version: m.version, key: modelKey(m) }])),
      copies: new Map(copies.map((m) => [m, modelKey(m)])),
    };
  }

  private checkMarks(marks: ReturnType<ToolController['modelMarks']>, label: string): void {
    for (const [m, was] of marks.live) {
      if (m.version === was.version && modelKey(m) !== was.key) this.onUnmarkedChange!(label, 'changed a model without moving its version');
    }
    for (const [m, key] of marks.copies) if (modelKey(m) !== key) this.onUnmarkedChange!(label, 'changed an undo snapshot');
  }

  /** Counts document changes (panels redraw when it moves). */
  revision = 0;

  private afterDocumentChange(): void {
    this.revision++;
    setActiveUnits(this.doc.units);
    this.selection.prune(this.doc.model, this.doc.labels, this.doc.guides, (g) => this.doc.groups.get(g)?.parent === this.doc.editing && !this.doc.groups.isHidden(g), this.doc.sections);
    this.onModelChanged();
    this.onUpdate();
  }

  undo(): void {
    if (this.blockedByPreview()) return;
    this.tool.cancel();
    let label: string | null;
    try {
      label = this.history.undo(this.doc);
    } catch (err) {
      // A step saved in a damaged file (History drops it and the steps before it).
      this.error = tr('That undo step could not be read, so the steps before it are gone ({reason}). The design is as it was.', { reason: err instanceof Error ? err.message : String(err) });
      this.notice = null;
      this.onUpdate();
      return;
    }
    this.error = label ? null : tr('Nothing to undo');
    this.notice = label ? tr('Undo {label}', { label }) : null;
    if (label) this.afterHistoryJump();
    this.onUpdate();
  }

  redo(): void {
    if (this.blockedByPreview()) return;
    this.tool.cancel();
    const label = this.history.redo(this.doc);
    this.error = label ? null : tr('Nothing to redo');
    this.notice = label ? tr('Redo {label}', { label }) : null;
    if (label) this.afterHistoryJump();
    this.onUpdate();
  }

  private blockedByPreview(): boolean {
    if (!this.previewing) return false;
    this.error = tr('You are looking at an earlier version: Restore it, or go Back to now');
    this.onUpdate();
    return true;
  }

  private afterHistoryJump(): void {
    for (const t of Object.values(this.tools)) t.reset();
    this.dirty = true;
    this.afterDocumentChange();
  }

  /** The material the Paint Bucket paints with (undefined = the default material). */
  paintMaterial: MaterialId | undefined = undefined;

  setPaintMaterial(m: MaterialId | undefined): void {
    this.paintMaterial = m !== undefined && this.doc.materials.get(m) ? m : undefined;
    this.onUpdate();
  }

  /** A document change that is not a tool's (e.g. editing a material), as one undoable step. */
  editDocument(label: string, change: () => void): void {
    this.error = null;
    this.run(() => this.apply(change, undefined, null, label));
  }

  /** Delete a material: faces painted with it go back to the default material. */
  deleteMaterial(id: MaterialId): void {
    this.editDocument(tr('Delete material'), () => {
      for (const m of this.doc.allModels()) unpaintMaterial(m, id);
      for (const g of this.doc.groups.items.values()) if (g.material === id) delete g.material;
      for (const c of this.doc.groups.components.values())
        for (const p of c.parts) {
          unpaintMaterial(p.model, id);
          if (p.material === id) delete p.material;
        }
      this.doc.materials.delete(id);
    });
    if (this.paintMaterial === id) this.setPaintMaterial(undefined);
  }

  /** Replace the whole document (New / Open). Clears history and selection. */
  replaceDocument(next: Document): void {
    for (const t of Object.values(this.tools)) t.reset();
    this.previewing = null;
    this.doc.editing = null;
    this.doc.restore(next.snapshot());
    this.doc.versions.copyFrom(next.versions);
    // Undo steps saved with the file: Ctrl+Z goes back through them as before it was closed.
    this.history.load(next.savedUndo);
    next.savedUndo = [];
    this.selection.clear();
    this.dirty = false;
    this.error = null;
    this.afterDocumentChange();
  }

  /**
   * Turn every inside-out solid in the design the right way round (from older versions, imports or
   * Reverse Faces): in the model, every group and every component's own parts, as one undo step.
   * Done when a file is opened. Returns how many were turned (none: nothing changes).
   */
  turnSolidsOutward(): number {
    const models = [...this.doc.allModels(), ...[...this.doc.groups.components.values()].flatMap((c) => c.parts.map((p) => p.model))];
    const wrong = models.filter((m) => insideOutSolids(m).length > 0);
    if (!wrong.length) return 0;
    let turned = 0;
    this.editDocument(tr('Turn solids the right way round'), () => {
      for (const m of wrong) turned += orientSolidsOutward(m);
    });
    return this.error === null ? turned : 0;
  }

  /** Show and take lengths in other units (one undo step); nothing in the model changes size. */
  setUnits(units: DisplayUnits): void {
    if (units.unit === this.doc.units.unit && units.precision === this.doc.units.precision) return;
    this.editDocument(tr('Units'), () => {
      this.doc.units = { ...units };
    });
  }

  /** Set the sun and its shadows (one undo step). */
  setSun(sun: Sun): void {
    if (!sameSun(sun, this.doc.sun)) this.editDocument(tr('Sun and shadows'), () => (this.doc.sun = sun));
  }

  /** Shadows on or off; the first time, for the part of the world this computer is in. */
  toggleShadows(): void {
    const sun = this.doc.sun;
    this.setSun(sun ? { ...sun, on: !sun.on } : startingSun());
    if (this.error === null) this.notify(this.doc.sun?.on ? tr('Shadows on') : tr('Shadows off'));
  }

  markSaved(): void {
    this.dirty = false;
    this.onUpdate();
  }

  /** The tool's inference hints plus the arrow-key lock, if one is set and the tool has a start point. */
  private hints(): InferenceHints {
    const hints = this.tool.inference();
    if (!this.lock || !hints.reference) return hints;
    if (this.lock === 'parallel') return this.lockDir ? { ...hints, lock: { dir: this.lockDir } } : hints;
    if (this.lock === 'perpendicular') return this.lockDir ? { ...hints, lockPlane: { normal: this.lockDir } } : hints;
    const axis = ({ x: 0, y: 1, z: 2 } as const)[this.lock];
    return { ...hints, lock: { dir: AXES[axis], axis } };
  }

  /**
   * Ctrl pressed: switch copy mode in tools that copy (Move, Rotate; Push/Pull makes a new starting
   * face). `quiet` takes a switch back without a message (Ctrl was the start of a shortcut).
   * Returns whether the tool has a copy mode.
   */
  toggleCopy(quiet = false): boolean {
    if (!this.tool.toggleCopy) return false;
    const on = this.tool.toggleCopy();
    const what = this.tool.id === 'pushpull' ? tr('new starting face') : this.tool.id === 'subtract' ? tr('keep the cut-away shapes') : tr('copy mode');
    // A tool using Ctrl for something else (Wall: which side of the line) says what it did.
    const own = this.tool.copying ? null : (this.tool.notice?.() ?? null);
    this.notice = quiet ? null : (own ?? (on ? tr('{name}: {what} on (press Ctrl again to switch off)', { name: this.tool.name, what }) : tr('{name}: {what} off', { name: this.tool.name, what })));
    this.onUpdate();
    return true;
  }

  /** Arrow keys: lock (or unlock, pressing the same key again) the next point to a direction. */
  toggleLock(lock: AxisLock): void {
    const own = this.tool.lockAxis?.(lock, this.lastEdgeDir);
    if (own) {
      this.notice = own;
      this.onUpdate();
      return;
    }
    // ↓ cycles: parallel → perpendicular → off (the edge direction is kept from the first press).
    if (lock === 'parallel' && this.lock === 'parallel') {
      this.lock = 'perpendicular';
      this.notice = tr('Locked perpendicular to the edge (press ↓ again to unlock)');
    } else if (lock === 'parallel' && this.lock === 'perpendicular') {
      this.lock = null;
      this.notice = null;
    } else if (this.lock === lock) {
      this.lock = null;
      this.notice = null;
    } else if (lock === 'parallel' && !this.lastEdgeDir) {
      this.notice = tr('Hover an edge first, then press ↓ to stay parallel to it');
    } else if (!this.tool.inference().reference) {
      this.notice = tr('Axis lock applies once {name} has a start point', { name: this.tool.name });
    } else {
      this.lock = lock;
      if (lock === 'parallel') this.lockDir = this.lastEdgeDir;
      this.notice =
        lock === 'parallel'
          ? tr('Locked parallel to the edge (press ↓ again for perpendicular)')
          : { x: tr('Locked to the red axis'), y: tr('Locked to the green axis'), z: tr('Locked to the blue axis'), perpendicular: tr('Locked perpendicular to the edge') }[lock] + tr(' (press the arrow again to unlock)');
    }
    this.onUpdate();
  }

  /** With a section cut on: whether a point shows (snapping leaves out what is cut away). */
  private sectionShows(): ((p: Vec3) => boolean) | undefined {
    const s = this.doc.sections.activePlane();
    return s ? sectionKeeps(s) : undefined;
  }

  private event(s: PointerSample): ToolEvent {
    const other = s.otherHit ?? null;
    const otherModel = other ? this.doc.modelOf(other.owner) : null;
    // The face in front, whichever geometry it belongs to (it hides what is behind it).
    const faceHit = other && otherModel && (!s.faceHit || other.distance < s.faceHit.distance) ? { face: other.face, point: other.point, distance: other.distance, model: otherModel } : s.faceHit;
    this.snap = infer({
      model: this.doc.model,
      guides: this.doc.guides,
      projector: this.projector(),
      cursor: s.screen,
      ray: s.ray,
      faceHit,
      others: this.visibleModels().filter((m) => m !== this.doc.model),
      hints: this.hints(),
      boundsOf: (m) => this.boundsOf(m),
      shows: this.sectionShows(),
    });
    const edge = s.edge ?? this.snap?.edge;
    if (edge !== undefined && edge !== null && this.doc.model.halfEdges.has(edge)) {
      const a = this.doc.model.pos(this.doc.model.he(edge).origin);
      const b = this.doc.model.pos(this.doc.model.dest(edge));
      if (distance(a, b) > 0) this.lastEdgeDir = normalize(sub(b, a));
    }
    const guide = guideAt({ model: this.doc.model, guides: this.doc.guides, projector: this.projector(), cursor: s.screen, ray: s.ray, faceHit });
    const inFront = faceHit !== s.faceHit;
    const group = inFront && other && other.owner !== null ? this.doc.groups.childOf(this.doc.editing, other.owner) : null;
    return {
      snap: this.snap,
      guide,
      group,
      outside: inFront && group === null,
      otherFace: inFront && other ? { owner: other.owner, face: other.face, point: other.point } : null,
      section: sectionAt(this.doc, this.projector(), s.screen),
      face: inFront ? null : (s.faceHit?.face ?? null),
      facePoint: inFront ? null : (s.faceHit?.point ?? null),
      edge: s.edge,
      ray: s.ray,
      screen: s.screen,
      shift: s.shift,
      ctrl: s.ctrl,
      alt: !!s.alt,
      down: s.down,
    };
  }

  /** Run a tool callback; errors become a status message and reset the tool's current step. */
  private run(fn: () => void): void {
    try {
      fn();
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
      this.tool.cancel();
    }
    this.onUpdate();
  }

  pointerMove(s: PointerSample): void {
    const e = this.event(s);
    this.run(() => this.tool.pointerMove(e));
  }

  pointerDown(s: PointerSample): void {
    this.error = null;
    this.notice = null;
    this.pressAt = s.screen;
    const e = this.event(s);
    this.lock = null; // a lock holds for one step: the click that uses it
    this.run(() => {
      this.tool.pointerDown(e);
      this.notice = this.tool.notice?.() ?? this.notice;
    });
  }

  pointerUp(s: PointerSample): void {
    const dragged = !!this.pressAt && Math.hypot(s.screen[0] - this.pressAt[0], s.screen[1] - this.pressAt[1]) > 4;
    this.pressAt = null;
    const e = this.event(s);
    this.run(() => {
      this.tool.pointerUp?.(e, dragged);
      // Press-drag-release in a drawing tool finishes the shape like a second click.
      if (dragged && this.tool.dragIsClick) this.tool.pointerDown(e);
    });
  }

  doubleClick(s: PointerSample): void {
    const e = this.event(s);
    this.run(() => this.tool.doubleClick?.(e));
  }

  /** Enter in the Measurements box. */
  typed(text: string): void {
    this.error = null;
    if (!text.trim()) return;
    this.run(() => this.tool.typed(text.trim()));
  }

  /** Enter with nothing typed. */
  enter(): void {
    this.error = null;
    this.run(() => this.tool.enter?.());
  }

  escape(): void {
    this.error = null;
    this.lock = null;
    this.tool.cancel();
    if (this.tool.id === 'select') {
      // Esc clears the selection; with nothing selected it closes the open group.
      if (this.selection.size === 0 && this.doc.editing !== null) this.exitGroup();
      else this.selection.clear();
    }
    this.onUpdate();
  }

  /** A label was clicked in the viewport: edit it (Text tool) or select it (Select tool). */
  labelClicked(id: LabelId, shift: boolean): void {
    if (this.tool instanceof TextTool) {
      // Selected too, so Delete erases it.
      this.tool.editLabel(id);
      this.selection.toggleLabel(id, false);
      this.notice = tr('Type the new text and press Enter, or press Delete to erase the label');
    } else if (this.tool.id === 'eraser') {
      this.run(() => this.apply(() => this.doc.labels.delete(id), undefined, this.tool, tr('Erase')));
    } else this.selection.toggleLabel(id, shift);
    this.onUpdate();
  }

  /** Where a label being dragged was before the drag (put back if the drag ends nowhere new). */
  private labelDrag: { id: LabelId; from: Vec3 } | null = null;

  /**
   * Drag a label's text, or a dimension (its line stays parallel to what it measures; only how far
   * out it sits changes). It follows the cursor, and becomes one undo step on release (`done`).
   */
  dragLabel(id: LabelId, ray: Ray, done: boolean): void {
    const l = this.doc.labels.items.get(id);
    if (!l || this.tool.id === 'eraser') return;
    if (this.labelDrag?.id !== id) this.labelDrag = { id, from: l.position };
    const from = this.labelDrag.from;
    const p = l.end ? dimensionDragPoint(l.anchor, l.end, ray) : rayPlane(ray, makePlane(from, scale(ray.dir, -1)));
    const to = p ? (l.end ? dimensionLayout(l.anchor, l.end, p).mid : p) : l.position;
    if (!done) {
      l.position = to;
      this.onUpdate();
      return;
    }
    this.labelDrag = null;
    l.position = from;
    if (distance(from, to) < 1e-9) return;
    this.editDocument(l.end ? tr('Move dimension') : tr('Move label'), () => this.doc.labels.setPosition(id, to));
  }

  /**
   * Change a label's or dimension's text (one undo step). A dimension given its measured length,
   * or nothing, shows the measured length again (and follows the design's units).
   */
  setLabelText(id: LabelId, text: string): void {
    const l = this.doc.labels.items.get(id);
    if (!l) return;
    const measured = l.end ? formatLength(distance(l.anchor, l.end)) : null;
    const next = l.end && (text.trim() === '' || text.trim() === measured) ? '' : text;
    if (!l.end && next.trim() === '') {
      this.error = tr('A label needs some text (Delete erases it)');
      this.onUpdate();
      return;
    }
    if (next === l.text) return;
    this.editDocument(l.end ? tr('Edit dimension') : tr('Edit label'), () => this.doc.labels.setText(id, next));
  }

  /** A label was right-clicked: it becomes the selection (unless already selected) for the menu. */
  labelContextPick(id: LabelId): void {
    if (!this.selection.labels.has(id)) this.selection.toggleLabel(id, false);
    this.onUpdate();
  }

  /** Select every face, edge, group and text label (labels as box selection takes them, open group or not). */
  selectAll(): void {
    const model = this.doc.model;
    const groups = this.doc.groups.children(this.doc.editing).filter((g) => !this.doc.groups.isHidden(g.id)).map((g) => g.id);
    const faces = [...model.faces.values()].filter((f) => !f.hidden).map((f) => f.id);
    this.selection.set(faces, [...model.edges()].filter((e) => !model.he(e).hidden), [], groups, [], this.doc.labels.shown().map((l) => l.id));
  }

  /** Each model's bounds for snapping, worked out again when the model changes. */
  private boundsOf(m: Model): { min: Vec3; max: Vec3 } | null {
    const c = this.bounds.get(m);
    if (c && c.version === m.version) return c.box;
    const box = modelBounds([m]);
    this.bounds.set(m, { version: m.version, box });
    return box;
  }

  private readonly bounds = new WeakMap<Model, { version: number; box: { min: Vec3; max: Vec3 } | null }>();

  /** The top level and every group that is not hidden. */
  private visibleModels() {
    return [this.doc.root, ...[...this.doc.groups.items.values()].filter((g) => !this.doc.groups.isHidden(g.id)).map((g) => g.model)];
  }

  deleteSelection(): void {
    if (this.selection.size === 0) return;
    const { faces, edges, points, labels, guides, groups, sections } = this.selection;
    // A point erases the lines that meet there (and the faces they bound).
    const model = this.doc.model;
    const pointEdges = [...pointVertices(model, points)].flatMap((v) => [...model.outgoing(v)].map((h) => edgeId(model, h)));
    this.run(() =>
      this.apply(
        () => {
          erase(this.doc.model, [...faces], [...new Set([...edges, ...pointEdges])]);
          for (const g of groups) this.doc.groups.delete(g);
          for (const l of labels) this.doc.labels.delete(l);
          for (const g of guides) this.doc.guides.delete(g);
          for (const s of sections) this.doc.sections.delete(s);
        },
        undefined,
        null,
        tr('Erase'),
      ),
    );
    this.selection.clear();
  }

  toggleGuides(): void {
    this.doc.guides.visible = !this.doc.guides.visible;
    this.onModelChanged();
    this.onUpdate();
  }

  deleteGuides(): void {
    if (this.doc.guides.items.size === 0) return;
    this.run(() => this.apply(() => this.doc.guides.clear(), undefined, null, tr('Delete guides')));
  }

  /** The live view scenes capture and restore (the app's viewport). */
  sceneView: SceneView | null = null;
  /** The scene last shown or saved (highlighted in the tabs), if any. */
  currentScene: SceneId | null = null;

  private view(): SceneView {
    if (!this.sceneView) throw new Error(tr('Scenes need the viewport'));
    return this.sceneView;
  }

  /** Save the current view as a new scene (at the end of the list). */
  addScene(): SceneId | null {
    let id: SceneId | null = null;
    this.editDocument(tr('Add scene'), () => {
      const scenes = this.doc.scenes;
      id = scenes.add({ name: scenes.nextName(), parts: { ...ALL_PARTS }, ...captureScene(this.view(), this.doc.groups, this.doc.guides, this.doc.sections, this.doc) });
    });
    if (id !== null) this.currentScene = id;
    this.onUpdate();
    return id;
  }

  /** Overwrite a scene with the current view (its name, place and saved parts stay). */
  updateScene(id: SceneId): void {
    this.editDocument(tr('Update scene'), () => this.doc.scenes.update(id, captureScene(this.view(), this.doc.groups, this.doc.guides, this.doc.sections, this.doc)));
    this.currentScene = id;
    this.onUpdate();
  }

  deleteScene(id: SceneId): void {
    this.editDocument(tr('Delete scene'), () => this.doc.scenes.delete(id));
    if (this.currentScene === id) this.currentScene = null;
    this.onUpdate();
  }

  renameScene(id: SceneId, name: string): void {
    this.editDocument(tr('Rename scene'), () => this.doc.scenes.update(id, { name: name.trim() }));
  }

  moveScene(id: SceneId, index: number): void {
    this.editDocument(tr('Reorder scenes'), () => this.doc.scenes.move(id, index));
  }

  /** Choose which parts of the view a scene restores. */
  setSceneParts(id: SceneId, parts: Partial<SceneParts>): void {
    const s = this.doc.scenes.get(id);
    if (s) this.editDocument(tr('Scene settings'), () => this.doc.scenes.update(id, { parts: { ...s.parts, ...parts } }));
  }

  /** How long the camera glides between scenes, and how long the slideshow stays on each (seconds). */
  setSceneTimings(transition: number, delay: number): void {
    if (!(transition >= 0 && transition <= 60) || !(delay >= 0 && delay <= 600)) {
      this.error = tr('Use 0–60 seconds for the transition and 0–600 for the delay');
      this.onUpdate();
      return;
    }
    this.editDocument(tr('Scene timings'), () => {
      this.doc.scenes.transition = transition;
      this.doc.scenes.delay = delay;
    });
  }

  /**
   * Show a scene: style and hidden groups change at once, the camera glides there (over the
   * scenes' transition time unless `seconds` is given). Not an undo step, like moving the camera.
   */
  goToScene(id: SceneId, seconds = this.doc.scenes.transition): void {
    const s = this.doc.scenes.get(id);
    if (!s) return;
    const hiddenNow = () => [...this.doc.groups.items.values()].map((g) => !!g.hidden).join() + this.doc.groups.tags.items.map((t) => !!t.hidden).join() + this.doc.sections.active + JSON.stringify(this.doc.sun);
    const hiddenBefore = hiddenNow();
    applyScene(s, this.view(), this.doc.groups, this.doc.guides, seconds, this.doc.sections, this.doc);
    if (hiddenNow() !== hiddenBefore) this.dirty = true;
    this.currentScene = id;
    this.notice = tr('Scene: {name}', { name: s.name });
    this.afterDocumentChange();
  }

  /** The next (or, with -1, previous) scene after the current one, wrapping round. */
  stepScene(step: 1 | -1): void {
    const items = this.doc.scenes.items;
    if (!items.length) {
      this.notify(tr('No scenes yet: add one in the Scenes panel'));
      return;
    }
    const at = this.currentScene === null ? -1 : this.doc.scenes.indexOf(this.currentScene);
    const next = at < 0 ? (step > 0 ? 0 : items.length - 1) : (at + step + items.length) % items.length;
    this.goToScene(items[next].id);
  }

  /** Whether Hide has something to work on: selected groups, faces, labels or lines (see `softenTargets`). */
  canHide(): boolean {
    return this.selection.groups.size > 0 || this.selection.faces.size > 0 || this.selection.labels.size > 0 || this.softenTargets().length > 0;
  }

  /** Whether hidden things are shown (Show in the status bar): lines dashed, faces faded, labels greyed, all pickable. */
  showHidden = false;

  /** A new hide set's id: the time now, after every hide set in the design (`HideSetId`). */
  private newHideSet(): HideSetId {
    const newest = this.hideSets()[0]?.id ?? 0;
    return Math.max(Date.now(), newest + 1);
  }

  /**
   * Hide everything selected, as one undo step and one hide set: faces, lines (with the lines
   * between selected faces), groups and text labels. Hidden things are not drawn, picked or
   * selected, but stay in the design (saved and exported). A face's own outline stays unless its
   * lines are selected too (as Select All selects them). With only hidden things selected (picked
   * while they are shown), Hide shows them again instead.
   */
  hideSelection(): void {
    const model = this.doc.model;
    const groups = [...this.selection.groups].filter((g) => !this.doc.groups.get(g)?.hidden);
    const faces = [...this.selection.faces].filter((f) => model.faces.has(f) && !model.face(f).hidden);
    const labels = [...this.selection.labels].filter((l) => this.doc.labels.items.has(l) && !this.doc.labels.items.get(l)!.hidden);
    const edges = this.softenTargets().filter((e) => !model.he(e).hidden);
    if (!groups.length && !edges.length && !faces.length && !labels.length) {
      if (this.canUnhide()) return this.unhideSelection();
      this.error = tr('Select what to hide');
      this.onUpdate();
      return;
    }
    const set = this.newHideSet();
    this.editDocument(tr('Hide'), () => {
      for (const id of groups) {
        const g = this.doc.groups.get(id);
        if (g) Object.assign(g, { hidden: true, hideSet: set });
      }
      for (const e of edges) model.setEdgeHidden(model.he(e).origin, model.dest(e), set);
      for (const f of faces) model.setFaceHidden(f, set);
      for (const l of labels) this.doc.labels.setHidden(l, set);
    });
    // What was hidden cannot stay selected (Delete would erase lines nobody can see).
    if (this.error === null) {
      this.selection.clear();
      this.onUpdate();
    }
  }

  /** How many groups, lines, faces, labels and tags are hidden, in the whole design (counted once per change). */
  hiddenCount(): HiddenCount {
    const sets = this.hideSets();
    const sum = (k: 'faces' | 'lines' | 'groups' | 'labels') => sets.reduce((n, s) => n + s[k], 0);
    // Groups hidden by a scene or an import, not by Hide, belong to no set.
    const groups = [...this.doc.groups.items.values()].filter((g) => g.hidden).length;
    const tags = this.doc.groups.tags.items.filter((t) => t.hidden).length;
    return { groups, lines: sum('lines'), faces: sum('faces'), labels: sum('labels'), tags };
  }

  /**
   * Each Hide still hiding something, newest first, with what it hides (in the whole design).
   * Groups hidden other than by Hide (a scene, an import, an older file) and things hidden before
   * hides were told apart come under one set, id 1 (`time` null).
   */
  hideSets(): HideSet[] {
    if (this.sets?.revision === this.revision && this.sets.doc === this.doc) return this.sets.list;
    const sets = new Map<HideSetId, HideSet>();
    const of = (id: HideSetId) => {
      let s = sets.get(id);
      if (!s) sets.set(id, (s = { id, time: id === 1 ? null : id, faces: 0, lines: 0, groups: 0, labels: 0 }));
      return s;
    };
    for (const m of this.doc.allModels()) {
      for (const e of m.edges()) {
        const h = m.he(e).hidden;
        if (h) of(h).lines++;
      }
      for (const f of m.faces.values()) if (f.hidden) of(f.hidden).faces++;
    }
    for (const g of this.doc.groups.items.values()) if (g.hidden) of(g.hideSet ?? 1).groups++;
    for (const l of this.doc.labels.items.values()) if (l.hidden) of(l.hidden).labels++;
    const list = [...sets.values()].sort((a, b) => b.id - a.id);
    this.sets = { revision: this.revision, doc: this.doc, list };
    return list;
  }

  private sets: { revision: number; doc: Document; list: HideSet[] } | null = null;

  /** Show again everything one Hide hid (anywhere in the design), as one undo step. */
  unhideSet(id: HideSetId): void {
    const set = this.hideSets().find((s) => s.id === id);
    if (!set) {
      this.notify(tr('That is no longer hidden'));
      return;
    }
    this.editDocument(tr('Unhide'), () => {
      for (const m of this.doc.allModels()) {
        for (const e of [...m.edges()]) if (m.he(e).hidden === id) m.setEdgeHidden(m.he(e).origin, m.dest(e), false);
        for (const f of m.faces.values()) if (f.hidden === id) m.setFaceHidden(f.id, false);
      }
      for (const g of this.doc.groups.items.values()) {
        if (g.hidden && (g.hideSet ?? 1) === id) {
          delete g.hidden;
          delete g.hideSet;
        }
      }
      for (const l of this.doc.labels.items.values()) if (l.hidden === id) this.doc.labels.setHidden(l.id, false);
    });
    if (this.error === null) this.notify(tr('Shown again: {hiddenSummary}', { hiddenSummary: hiddenSummary(set) }));
  }

  /** Show again what the most recent Hide hid (Ctrl+Alt+H). */
  unhideLast(): void {
    const last = this.hideSets()[0];
    if (!last) {
      this.notify(tr('Nothing is hidden'));
      return;
    }
    this.unhideSet(last.id);
  }

  /** The Hide Others still in force (hiding something), to show again with Show Others; else null. */
  get isolatedSet(): HideSetId | null {
    const id = this.isolated;
    return id !== null && this.hideSets().some((s) => s.id === id) ? id : null;
  }

  private isolated: HideSetId | null = null;

  /**
   * Hide everything except the selection, in the group being edited (or the top level), as one
   * hide set: other faces and lines (the outlines of selected faces stay), other groups, and text
   * labels. Show Others brings back just those.
   */
  hideOthers(): void {
    const model = this.doc.model;
    const keepFaces = new Set([...this.selection.faces].filter((f) => model.faces.has(f)));
    const keepEdges = new Set<HalfEdgeId>([...this.selection.edges].filter((e) => model.halfEdges.has(e)).map((e) => edgeId(model, e)));
    for (const f of keepFaces) for (const h of model.faceHalfEdges(f)) keepEdges.add(edgeId(model, h));
    const keepGroups = this.selection.groups;
    const keepLabels = this.selection.labels;
    if (!keepFaces.size && !keepEdges.size && !keepGroups.size && !keepLabels.size) {
      this.error = tr('Select what to keep showing: Hide Others hides the rest');
      this.onUpdate();
      return;
    }
    const faces = [...model.faces.values()].filter((f) => !f.hidden && !keepFaces.has(f.id)).map((f) => f.id);
    const edges = [...model.edges()].filter((e) => !model.he(e).hidden && !keepEdges.has(edgeId(model, e)));
    const groups = this.doc.groups.children(this.doc.editing).filter((g) => !g.hidden && !keepGroups.has(g.id));
    const labels = [...this.doc.labels.items.values()].filter((l) => !l.hidden && !keepLabels.has(l.id));
    if (!faces.length && !edges.length && !groups.length && !labels.length) {
      this.notify(tr('Nothing else to hide'));
      return;
    }
    const set = this.newHideSet();
    this.editDocument(tr('Hide others'), () => {
      for (const e of edges) model.setEdgeHidden(model.he(e).origin, model.dest(e), set);
      for (const f of faces) model.setFaceHidden(f, set);
      for (const g of groups) Object.assign(g, { hidden: true, hideSet: set });
      for (const l of labels) this.doc.labels.setHidden(l.id, set);
    });
    if (this.error === null) {
      this.isolated = set;
      this.notify(tr('Showing only the selection ({hiddenSummary} hidden): Show Others brings them back', { hiddenSummary: hiddenSummary({ faces: faces.length, lines: edges.length, groups: groups.length, labels: labels.length }) }));
    }
  }

  /** Show again what Hide Others hid. */
  showOthers(): void {
    const id = this.isolatedSet;
    if (id === null) {
      this.notify(tr('Nothing is hidden by Hide Others'));
      return;
    }
    this.isolated = null;
    this.unhideSet(id);
  }

  /** Selected things that are hidden (picked while hidden things are shown). */
  private hiddenSelected(): { edges: HalfEdgeId[]; faces: FaceId[]; labels: LabelId[] } {
    const model = this.doc.model;
    return {
      edges: [...this.selection.edges].filter((e) => model.halfEdges.has(e) && model.he(e).hidden),
      faces: [...this.selection.faces].filter((f) => model.faces.has(f) && model.face(f).hidden),
      labels: [...this.selection.labels].filter((l) => this.doc.labels.items.get(l)?.hidden),
    };
  }

  /** Whether Unhide has selected hidden things to show again. */
  canUnhide(): boolean {
    const s = this.hiddenSelected();
    return s.edges.length + s.faces.length + s.labels.length > 0;
  }

  /** Show the selected hidden faces, lines and labels again (one undo step); they stay selected. */
  unhideSelection(): void {
    const { edges, faces, labels } = this.hiddenSelected();
    if (!edges.length && !faces.length && !labels.length) {
      this.error = tr('Select hidden things to unhide (Show in the status bar draws them, faded)');
      this.onUpdate();
      return;
    }
    const model = this.doc.model;
    this.editDocument(tr('Unhide'), () => {
      for (const e of edges) model.setEdgeHidden(model.he(e).origin, model.dest(e), false);
      for (const f of faces) model.setFaceHidden(f, false);
      for (const l of labels) this.doc.labels.setHidden(l, false);
    });
  }

  /**
   * Show every hidden group, line, face, label and tag again, as one undo step. While a group is
   * open, only what is hidden inside it (and the groups in it) comes back; the rest of the design
   * stays as it is.
   */
  unhideAll(): void {
    const editing = this.doc.editing;
    const inside = editing === null ? null : this.doc.groups.subtree(editing).filter((g) => g.id !== editing);
    const models = inside === null ? this.doc.allModels() : [this.doc.model, ...inside.map((g) => g.model)];
    const groups = inside ?? [...this.doc.groups.items.values()];
    const here = {
      lines: models.reduce((n, m) => n + [...m.edges()].filter((e) => m.he(e).hidden).length, 0),
      faces: models.reduce((n, m) => n + [...m.faces.values()].filter((f) => f.hidden).length, 0),
      groups: groups.filter((g) => g.hidden).length,
      labels: inside === null ? [...this.doc.labels.items.values()].filter((l) => l.hidden).length : 0,
      tags: inside === null ? this.doc.groups.tags.items.filter((t) => t.hidden).length : 0,
    };
    if (hiddenTotal({ ...here }) === 0) {
      this.notify(inside === null || hiddenTotal(this.hiddenCount()) === 0 ? tr('Nothing is hidden') : tr('Nothing is hidden in this group (close it to unhide the rest)'));
      return;
    }
    this.editDocument(tr('Unhide all'), () => {
      for (const g of groups) {
        delete g.hidden;
        delete g.hideSet;
      }
      if (inside === null) for (const t of this.doc.groups.tags.items) this.doc.groups.tags.setHidden(t.id, false);
      for (const m of models) {
        for (const e of [...m.edges()]) if (m.he(e).hidden) m.setEdgeHidden(m.he(e).origin, m.dest(e), false);
        for (const f of m.faces.values()) if (f.hidden) m.setFaceHidden(f.id, false);
      }
      if (inside === null) for (const l of this.doc.labels.items.values()) if (l.hidden) this.doc.labels.setHidden(l.id, false);
    });
    if (this.error === null && inside !== null) {
      const left = hiddenTotal(this.hiddenCount());
      this.notify(tr('Shown again in this group: {hiddenSummary}{extra}', { hiddenSummary: hiddenSummary(here), extra: left ? '. Things hidden outside it stay hidden.' : '' }));
    }
  }

  /**
   * Looking at an earlier version (read-only): which one, and the document as it was before, to
   * come back to.
   */
  previewing: { id: number; now: DocumentSnapshot; dirty: boolean; editing: GroupId | null } | null = null;

  /** Record a version of the design now (autosave, save, open). Returns false if nothing changed. */
  recordVersion(kind: VersionKind, limitBytes?: number): boolean {
    if (this.previewing) return false;
    const label = kind === 'opened' ? tr('Opened') : (this.history.undoLabel ?? tr('Edit'));
    return recordVersion(this.doc, label, kind, { limitBytes }) !== null;
  }

  /** Show an earlier version in place of the design (read-only) until Back to now or Restore. */
  previewVersion(id: number): void {
    const v = this.doc.versions.get(id);
    if (!v) return;
    this.run(() => {
      const then = openVersion(this.doc.versions, id).snapshot();
      if (!this.previewing) this.previewing = { id, now: this.doc.snapshot(), dirty: this.dirty, editing: this.doc.editing };
      else this.previewing.id = id;
      this.tool.cancel();
      for (const t of Object.values(this.tools)) t.reset();
      this.selection.clear();
      this.doc.editing = null;
      this.doc.restore(then);
      this.notice = null;
      this.error = null;
      this.afterDocumentChange();
    });
  }

  /** Leave the earlier version: the design comes back exactly as it was. */
  endPreview(): void {
    const p = this.previewing;
    if (!p) return;
    this.previewing = null;
    this.error = null;
    this.doc.restore(p.now);
    this.doc.editing = p.editing !== null && this.doc.groups.has(p.editing) ? p.editing : null;
    this.dirty = p.dirty;
    this.selection.clear();
    this.afterDocumentChange();
  }

  /**
   * Make an earlier version the current design. What you had is recorded as a version first, so
   * you can come forward to it again, and the restore itself is one undo step.
   */
  restoreVersion(id: number, limitBytes?: number): void {
    const v = this.doc.versions.get(id);
    if (!v) return;
    let then: DocumentSnapshot;
    try {
      then = openVersion(this.doc.versions, id).snapshot();
    } catch (err) {
      this.error = tr('That version could not be read ({reason}). The design is as it was.', { reason: err instanceof Error ? err.message : String(err) });
      this.onUpdate();
      return;
    }
    this.endPreview();
    this.recordVersion('auto', limitBytes);
    const when = new Date(v.time).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });
    this.run(() =>
      this.apply(
        () => {
          this.doc.editing = null;
          this.doc.restore(then);
        },
        undefined,
        null,
        tr('Restore version from {when}', { when }),
        false,
      ),
    );
    this.recordVersion('restore', limitBytes);
    this.notice = tr('Restored the version from {when}. Undo (Ctrl+Z) or History takes you back.', { when });
    this.onUpdate();
  }

  /** The open group's name, or null at the top level. */
  get editingName(): string | null {
    return this.doc.editing === null ? null : (this.doc.groups.get(this.doc.editing)?.name ?? null);
  }

  /** Open a group (one inside the group being edited) to edit its contents. */
  enterGroup(id: GroupId): void {
    const g = this.doc.groups.get(id);
    if (!g || g.parent !== this.doc.editing) return;
    this.switchContext(id);
    const copies = g.component ? this.doc.groups.instances(g.component.id).length : 0;
    this.notice =
      copies > 1
        ? tr('Editing {name}: changes reach all {copies} copies. Esc (with nothing selected) or a click outside it closes the component.', { name: g.name, copies })
        : g.component
          ? tr('Editing {name}. Esc (with nothing selected) or a click outside it closes the component.', { name: g.name })
          : tr('Editing {name}. Esc (with nothing selected) or a click outside it closes the group.', { name: g.name });
    this.onUpdate();
  }

  /**
   * Select the open edges (a face on one side only) of the selected shapes, or of the selected
   * group's contents (opening the group), so a shape that should be solid shows where it is not.
   */
  selectOpenEdges(): void {
    let faces = [...this.selection.faces];
    if (!faces.length && this.selection.groups.size === 1) {
      const [id] = this.selection.groups;
      this.enterGroup(id);
      faces = [...this.doc.model.faces.keys()];
    }
    const { openEdges } = solidReport(this.doc.model, faces);
    this.selection.set([], openEdges);
    this.notice = openEdges.length ? tr('{openEdges} open edge{openEdges||s} selected: each has a face on one side only', { openEdges: openEdges.length }) : tr('No open edges');
    this.onUpdate();
  }

  /** Close the open group: editing goes back to the group around it (or the top level), with the closed group selected. */
  exitGroup(): void {
    const closing = this.doc.editing;
    if (closing === null) return;
    this.switchContext(this.doc.groups.get(closing)?.parent ?? null);
    if (this.doc.groups.has(closing)) this.selection.set([], [], [], [closing]);
    this.onUpdate();
  }

  private switchContext(id: GroupId | null): void {
    this.tool.cancel();
    for (const t of Object.values(this.tools)) t.reset();
    this.selection.clear();
    this.doc.editing = id;
    this.snap = null;
    this.error = null;
    this.notice = null;
    this.onModelChanged();
  }

  /**
   * Make a group of the selection (Ctrl+G): its faces and edges move into a group of their own,
   * selected groups go inside it. The new group is selected.
   */
  makeGroup(): void {
    const { faces, edges, groups } = this.selection;
    if (faces.size === 0 && edges.size === 0 && groups.size === 0) {
      this.error = tr('Select what to group first (faces, edges or groups), then press Ctrl+G');
      this.onUpdate();
      return;
    }
    let id: GroupId | null = null;
    this.run(() =>
      this.apply(
        () => {
          const model = extractGeometry(this.doc.model, faces, edges);
          id = this.doc.groups.add(model, this.doc.editing);
          for (const g of groups) {
            const child = this.doc.groups.get(g);
            if (child) child.parent = id;
          }
        },
        undefined,
        null,
        tr('Make group'),
      ),
    );
    if (id !== null) this.selection.set([], [], [], [id]);
  }

  /**
   * What Merge Shapes would do with the selection: join solids (separate solids and groups; the
   * person then chooses to unify them or keep them as one group; flat faces selected with them,
   * such as the circle left inside a Follow Me ring, are left alone), merge flat faces lying in
   * one plane, or why it cannot.
   */
  mergeShapesPlan(): { kind: 'solids' | 'flat'; count: number; flatLeft: number } | { error: string } {
    const { solids, flat } = shapesOf(this.doc.model, this.selection.faces);
    const count = solids.length + this.selection.groups.size;
    if (count >= 2) return { kind: 'solids', count, flatLeft: flat.length };
    if (count === 1 && flat.length)
      return {
        error:
          tr('Only one of the selected shapes is a closed solid; the others are flat faces or open surfaces. A box drawn on a face is part of that face, not a solid of its own: draw it apart from other faces, or make each solid a group (Ctrl+G), to merge it'),
      };
    if (flat.length >= 2) return { kind: 'flat', count: flat.length, flatLeft: 0 };
    return { error: tr('Select two or more shapes to merge (Shift adds to the selection)') };
  }

  /**
   * Merge the selected shapes. Flat faces in one plane become the face(s) they cover together.
   * Solids and groups: 'unify' joins them into one solid (a boolean union, so faces inside it go);
   * 'group' keeps every shape as it is and puts them together in one new group. Unifying only
   * groups gives a group; otherwise the result joins the geometry being edited.
   */
  mergeShapes(mode: 'unify' | 'group'): void {
    const plan = this.mergeShapesPlan();
    if ('error' in plan) {
      this.error = plan.error;
      this.onUpdate();
      return;
    }
    const model = this.doc.model;
    const { solids, flat } = shapesOf(model, this.selection.faces);
    if (plan.kind === 'flat') {
      let merged: FaceId[] = [];
      this.run(() => this.apply(() => void (merged = mergeFlatFaces(model, flat)), undefined, null, tr('Merge shapes')));
      if (merged.length) this.selection.set(merged, []);
      return;
    }
    const shapeFaces = solids.flatMap((s) => [...s]);
    const groups = [...this.selection.groups];
    if (mode === 'group') {
      this.selection.set([...shapeFaces, ...flat], [], [], groups);
      this.makeGroup();
      return;
    }
    let made: GroupId | null = null;
    let added: FaceId[] = [];
    let turned = 0;
    this.run(() =>
      this.apply(
        () => {
          const work = new Model();
          if (shapeFaces.length) mergeGeometry(work, extractGeometry(model, shapeFaces, []));
          // Groups only: the result is a group like the first one (its name and tag; a component
          // stays one, with a name of its own unless every copy of it was merged, as Subtract does).
          const first = groups.length ? this.doc.groups.get(groups[0]) : undefined;
          const name = first?.name;
          const tag = first?.tag;
          const def = first?.component ? this.doc.groups.components.get(first.component.id) : undefined;
          const othersLeft = def ? this.doc.groups.instances(def.id).filter((g) => !groups.includes(g.id)).length : 0;
          const component = def ? (othersLeft > 0 ? this.doc.groups.uniqueComponentName(def.name) : def.name) : null;
          const children: Group[] = [];
          for (const id of groups) {
            const g = this.doc.groups.get(id);
            if (!g) continue;
            mergeGeometry(work, g.model, g.material);
            children.push(...this.doc.groups.children(id));
            this.doc.groups.items.delete(id);
          }
          // An inside-out solid would count as a hole in the union: turn it the right way first.
          turned = orientSolidsOutward(work);
          unifySolids(work, shapesOf(work, work.faces.keys()).solids);
          if (shapeFaces.length === 0) {
            made = this.doc.groups.add(work, this.doc.editing, { name, ...(tag !== undefined ? { tag } : {}) });
            for (const c of children) c.parent = made;
            if (component !== null) this.doc.groups.makeComponent(made, { name: component });
          } else {
            for (const c of children) c.parent = this.doc.editing;
            const before = new Set(model.faces.keys());
            mergeGeometry(model, work);
            added = [...model.faces.keys()].filter((f) => !before.has(f));
          }
        },
        undefined,
        null,
        tr('Merge shapes'),
      ),
    );
    if (made !== null) this.selection.set([], [], [], [made]);
    else if (added.length) this.selection.set(added, []);
    if (this.error === null && (plan.flatLeft || turned)) {
      const flat = plan.flatLeft ? tr(' {flatLeft|A flat face|# flat faces} in the selection {flatLeft|was|were} left as {flatLeft|it was|they were} (only closed solids are unified).', { flatLeft: plan.flatLeft }) : '';
      const out = turned ? tr(' {turned|A solid was|# solids were} inside out and {turned|was|were} turned the right way first.', { turned }) : '';
      this.notice = tr('Unified the solids.{flat}{out}', { flat, out });
      this.onUpdate();
    }
  }

  /**
   * The shapes Intersect would use from the selection (loose solids and groups, two or more), or
   * why it cannot.
   */
  intersectPlan(): { shapes: SolidShape[] } | { error: string } {
    const shapes = this.selectedShapes();
    const { flat } = shapesOf(this.doc.model, this.selection.faces);
    if (flat.length && shapes.length >= 1)
      return { error: tr('Intersect works on closed solids only, and some of the selected shapes are flat faces or open surfaces. Select only solids (or groups of them).') };
    if (shapes.length === 1) return { error: tr('Only one solid is selected: select two or more solids to intersect. {ONE_SOLID}', { ONE_SOLID }) };
    if (shapes.length < 2) return { error: tr('Select two or more solids to intersect (Shift adds to the selection). Only the space they all fill is kept.') };
    return { shapes };
  }

  /** The closed solids (a selected face stands for its solid) and groups in the selection; flat faces are left out. */
  selectedShapes(): SolidShape[] {
    const { solids } = shapesOf(this.doc.model, this.selection.faces);
    return [...solids.map((s) => ({ faces: [...s] })), ...[...this.selection.groups].map((group) => ({ group }))];
  }

  /**
   * Make Separate Solid: a part of a solid (a box pulled up from another's top, say) becomes a
   * solid of its own, in a group, both closed where they met, so Subtract, Intersect and Merge
   * Shapes can use it. One selected face: the part it belongs to (`partOfSolid`); more: those
   * faces. One undo step; the new group is selected.
   */
  separateSelection(): void {
    const faces = [...this.selection.faces];
    const model = this.doc.model;
    this.error = null;
    if (!faces.length) {
      this.error = tr('Click a face of the part to make separate (or select its faces), then choose Make Separate Solid');
      this.onUpdate();
      return;
    }
    const part = faces.length === 1 ? partOfSolid(model, faces[0]) : new Set(faces);
    if (part === null) {
      this.error = tr('Could not find where this part meets the rest of the solid. Select all of its faces (Shift+click), then choose Make Separate Solid again');
      this.onUpdate();
      return;
    }
    let id: GroupId | null = null;
    // A SeparateError (said as it is) leaves everything as it was: apply restores the document.
    this.run(() =>
      this.apply(
        () => {
          id = this.doc.groups.add(separateSolid(model, part), this.doc.editing, { name: tr('Separate solid') });
        },
        undefined,
        null,
        tr('Make Separate Solid'),
      ),
    );
    if (id !== null) {
      this.selection.set([], [], [], [id]);
      this.notice = tr('Made a separate solid (a group). Subtract, Intersect and Merge Shapes can now use it on its own.');
    }
    this.onUpdate();
  }

  /** Intersect the selected solids: only the space they all fill is kept, as one solid. */
  intersectSelection(): void {
    const plan = this.intersectPlan();
    if ('error' in plan) {
      this.error = plan.error;
      this.onUpdate();
      return;
    }
    this.cutShapes('intersect', plan.shapes[0], plan.shapes.slice(1));
  }

  /**
   * The solid shape a face or group belongs to, for Subtract and Intersect: a group (directly
   * inside the one being edited), or the closed solid a face of the edited geometry is part of.
   * Null for anything else (a flat face, an open surface).
   */
  solidShapeAt(face: FaceId | null, group: GroupId | null): SolidShape | null {
    if (group !== null) return this.doc.groups.get(group) ? { group } : null;
    const model = this.doc.model;
    if (face === null || !model.faces.has(face) || !model.isClosed(model.connectedFaces(face))) return null;
    return { faces: [...model.connectedFaces(face, false)] };
  }

  /**
   * Subtract (cut each of `cutters` away from `target`) or intersect (keep only the space all the
   * shapes fill). One undo step. A group target stays a group (name, tag and paint kept); a
   * component target becomes a component of its own, as Make Unique would (its other copies are
   * not cut); loose geometry stays loose geometry. The cutters are removed, unless `keepCutters`
   * (Subtract with Ctrl): then they stay as they were, a loose one cut from loose geometry
   * becoming a group, so it does not stick to the cut it made. Inside-out solids are turned the
   * right way first. The result is selected.
   */
  cutShapes(op: 'subtract' | 'intersect', target: SolidShape, cutters: readonly SolidShape[], keepCutters = false): void {
    const model = this.doc.model;
    let made: GroupId | null = null;
    let added: FaceId[] = [];
    let turned = 0;
    let keptAsGroups = 0;
    let done = false;
    this.run(() =>
      this.apply(
        () => {
          // Take each shape out into a model of its own (groups are removed; groups inside them
          // move out a level, or into the result when they were inside the target). A kept
          // cutter is copied instead, and put back afterwards.
          const after: (() => void)[] = [];
          const takeOut = (s: SolidShape, into: () => GroupId | null, keep: boolean): Model => {
            let work: Model;
            if ('faces' in s) {
              work = extractGeometry(model, s.faces.filter((f) => model.faces.has(f)), []);
              if (keep) {
                const copy = work.clone();
                after.push(() => {
                  if (made !== null) mergeGeometry(model, copy);
                  else {
                    this.doc.groups.add(copy, this.doc.editing);
                    keptAsGroups++;
                  }
                });
              }
            } else {
              const g = this.doc.groups.get(s.group);
              if (!g) throw new Error(tr('That group no longer exists'));
              work = new Model();
              mergeGeometry(work, g.model);
              if (!keep) {
                const children = this.doc.groups.children(s.group);
                this.doc.groups.items.delete(s.group);
                after.push(() => {
                  for (const c of children) c.parent = into();
                });
              }
            }
            turned += orientSolidsOutward(work);
            return work;
          };
          const group = 'group' in target ? this.doc.groups.get(target.group) : undefined;
          const def = group?.component ? this.doc.groups.components.get(group.component.id) : undefined;
          // Cutting the only copy of a component keeps its name; otherwise it gets one of its own.
          const component = def ? (this.doc.groups.instances(def.id).length > 1 ? this.doc.groups.uniqueComponentName(def.name) : def.name) : null;
          const keep = group ? { name: group.name, tag: group.tag, material: group.material } : null;
          const work = takeOut(target, () => made ?? this.doc.editing, false);
          for (const c of cutters) cutSolids(work, takeOut(c, () => this.doc.editing, keepCutters), op);
          if (keep) {
            made = this.doc.groups.add(work, this.doc.editing, {
              name: keep.name,
              ...(keep.tag !== undefined ? { tag: keep.tag } : {}),
              ...(keep.material !== undefined ? { material: keep.material } : {}),
            });
          } else {
            const before = new Set(model.faces.keys());
            mergeGeometry(model, work);
            added = [...model.faces.keys()].filter((f) => !before.has(f));
          }
          for (const m of after) m();
          if (made !== null && component !== null) this.doc.groups.makeComponent(made, { name: component });
          done = true;
        },
        undefined,
        null,
        op === 'subtract' ? tr('Subtract') : tr('Intersect'),
      ),
    );
    if (!done) return;
    if (made !== null) this.selection.set([], [], [], [made]);
    else if (added.length) this.selection.set(added, []);
    const notes = [
      ...(turned ? [tr('{turned|A solid was|# solids were} inside out and {turned|was|were} turned the right way first.', { turned })] : []),
      ...(keptAsGroups ? [tr('The cut-away {keptAsGroups|shape was|shapes were} kept as {keptAsGroups|a group|groups}, so {keptAsGroups|it does|they do} not stick to the cut.', { keptAsGroups })] : []),
    ];
    if (notes.length) this.notify(notes.join(' '));
  }

  /**
   * Explode the selected groups: their geometry joins the geometry around it (sticking to what it
   * touches) and groups inside them come out a level. Group paint is baked into unpainted faces.
   */
  explodeSelection(): void {
    const groups = [...this.selection.groups];
    if (!groups.length) {
      this.error = tr('Select a group to explode');
      this.onUpdate();
      return;
    }
    this.run(() =>
      this.apply(
        () => {
          for (const id of groups) {
            const g = this.doc.groups.get(id);
            if (!g) continue;
            mergeGeometry(this.doc.model, g.model, g.material);
            for (const c of this.doc.groups.children(id)) {
              c.parent = g.parent;
              if (c.material === undefined && g.material !== undefined) c.material = g.material;
            }
            this.doc.groups.items.delete(id);
          }
        },
        undefined,
        null,
        tr('Explode'),
      ),
    );
  }

  /**
   * Add imported models, each as a group of its own inside the group being edited (one undo
   * step), select them and zoom to them. Returns the new groups.
   */
  importGroups(parts: readonly { name: string; model: Model }[], label = tr('Import')): GroupId[] {
    const ids: GroupId[] = [];
    this.run(() =>
      this.apply(
        () => {
          for (const p of parts) {
            if (!p.model.faces.size && !p.model.halfEdges.size) continue;
            // Solids that come in inside out (faces wound the wrong way in the file) are turned round:
            // tools take an inside-out solid for a hole.
            orientSolidsOutward(p.model);
            ids.push(this.doc.groups.add(p.model, this.doc.editing, { name: p.name }));
          }
        },
        undefined,
        null,
        label,
      ),
    );
    if (ids.length) {
      this.selection.set([], [], [], ids);
      this.zoomSelection();
    }
    return ids;
  }

  /**
   * Add an imported SketchUp file as one undo step: its materials (renamed if a name is taken),
   * its tags (a tag already in the design with the same name is used, and keeps its visibility),
   * the file as a group with its groups nested inside (paint, tags and hidden state kept), and its
   * scenes and guides if they were imported. Selects the new group and zooms to it.
   */
  importSkp(r: SkpImport, label: string): GroupId | null {
    let top: GroupId | null = null;
    this.run(() =>
      this.apply(
        () => {
          const ids = new Map<string, MaterialId>();
          for (const [key, fields] of r.materials) ids.set(key, this.doc.materials.add({ ...fields, name: this.doc.materials.uniqueName(fields.name) }));
          const tags = this.doc.groups.tags;
          const tagIds = new Map<string, TagId>();
          for (const t of r.tags) tagIds.set(t.name, tags.byName(t.name)?.id ?? tags.add(t.name, { hidden: t.hidden }));
          const place = (part: SkpPart, parent: GroupId | null): GroupId => {
            for (const f of part.model.faces.values()) {
              if (f.material === undefined) continue;
              const id = ids.get(f.material);
              if (id === undefined) delete f.material;
              else f.material = id;
            }
            orientSolidsOutward(part.model); // as importGroups
            const g = this.doc.groups.add(part.model, parent, { name: part.name, material: part.material === undefined ? undefined : ids.get(part.material), tag: part.tag === undefined ? undefined : tagIds.get(part.tag) });
            if (part.hidden) this.doc.groups.get(g)!.hidden = true;
            for (const c of part.children) place(c, g);
            return g;
          };
          top = place(r.root, this.doc.editing);
          // A scene that says which tags it hides also restores the hidden groups (as they are now).
          const hiddenGroups = [...this.doc.groups.items.values()].filter((g) => g.hidden).map((g) => g.id);
          for (const { hiddenTagNames, ...s } of r.scenes) {
            const hiddenTags = hiddenTagNames?.map((n) => tagIds.get(n)).filter((id) => id !== undefined);
            this.doc.scenes.add(hiddenTags ? { ...s, hidden: hiddenGroups, hiddenTags } : s);
          }
          for (const l of r.guides.lines) this.doc.guides.addLine(l.point, l.dir);
          for (const p of r.guides.points) this.doc.guides.addPoint(p);
        },
        undefined,
        null,
        label,
        false,
      ),
    );
    if (top !== null) {
      this.selection.set([], [], [], [top]);
      this.zoomSelection();
    }
    return top;
  }

  /**
   * Add an imported drawing (DXF) as one undo step: a group for the file with a group per layer
   * inside (tagged with the layer's name: a tag already in the design with that name is used),
   * and its texts and dimensions as labels. Selects the new group and zooms to it.
   */
  importDrawing(root: DrawingPart, labels: readonly DrawingLabel[], label: string): GroupId | null {
    let top: GroupId | null = null;
    this.run(() =>
      this.apply(
        () => {
          const tags = this.doc.groups.tags;
          const place = (part: DrawingPart, parent: GroupId | null): GroupId => {
            const tag = part.tag === undefined ? undefined : (tags.byName(part.tag)?.id ?? tags.add(part.tag));
            const g = this.doc.groups.add(part.model, parent, { name: part.name, tag });
            for (const c of part.children) place(c, g);
            return g;
          };
          if (root.children.length || root.model.halfEdges.size) top = place(root, this.doc.editing);
          for (const l of labels) this.doc.labels.add(l.anchor, l.position, l.text, l.end);
        },
        undefined,
        null,
        label,
        false,
      ),
    );
    if (top !== null) {
      this.selection.set([], [], [], [top]);
      this.zoomSelection();
    }
    return top;
  }

  /** Start placing an item (from the Library): it follows the cursor until clicked into place. */
  place(item: Placeable): void {
    this.setTool('place');
    (this.tools.place as PlaceTool).start(item);
    this.onUpdate();
  }

  /** Zoom the view to a box (Zoom Selection). */
  onZoomTo: (min: Vec3, max: Vec3) => void = () => {};

  /**
   * Right-click: what is under the cursor becomes the selection, unless it is already selected (so
   * the menu acts on a whole selection). Clicking empty space keeps the selection.
   */
  contextPick(s: PointerSample): void {
    const e = this.event(s);
    const model = this.doc.model;
    const sel = this.selection;
    const guide = e.guide && (e.guide.kind === 'point' || e.edge === null) ? e.guide.id : null;
    if (guide !== null) {
      if (!sel.guides.has(guide)) sel.set([], [], [guide]);
    } else if (e.section != null && e.edge === null) {
      if (!sel.sections.has(e.section)) sel.toggleSection(e.section, false);
    } else if (e.edge !== null) {
      const id = edgeId(model, e.edge);
      if (!sel.edges.has(id)) sel.set([], [id]);
    } else if (e.group !== null) {
      if (!sel.groups.has(e.group)) sel.set([], [], [], [e.group]);
    } else if (e.face !== null && model.faces.has(e.face)) {
      if (!sel.faces.has(e.face)) sel.set(smoothSurface(model, e.face), []);
    }
    this.onUpdate();
  }

  /** Edges the selection softens or hides: selected edges, and edges between two selected faces. */
  private softenTargets(): HalfEdgeId[] {
    const model = this.doc.model;
    const out = new Set([...this.selection.edges].filter((e) => model.halfEdges.has(e)));
    for (const f of this.selection.faces) {
      if (!model.faces.has(f)) continue;
      for (const h of model.faceHalfEdges(f)) {
        const other = model.faceOf(model.he(h).twin);
        if (other !== null && this.selection.faces.has(other)) out.add(edgeId(model, h));
      }
    }
    return [...out];
  }

  /** Whether Soften / Unsoften has edges to work on. */
  canSoften(): boolean {
    return this.softenTargets().length > 0;
  }

  /** Soften (hide, joining the faces into one smooth surface) or unsoften (always show) edges. */
  softenSelection(soft: boolean): void {
    const edges = this.softenTargets();
    if (!edges.length) {
      this.error = tr('Select edges, or faces next to each other, to soften');
      this.onUpdate();
      return;
    }
    const model = this.doc.model;
    this.editDocument(soft ? tr('Soften edges') : tr('Unsoften edges'), () => {
      for (const e of edges) model.setEdgeSoft(model.he(e).origin, model.dest(e), soft);
    });
  }

  /** Turn the selected faces inside out (Reverse Faces). */
  reverseSelectedFaces(): void {
    const faces = [...this.selection.faces];
    if (!faces.length) {
      this.error = tr('Select the faces to reverse');
      this.onUpdate();
      return;
    }
    // A whole solid facing outward would end up inside out, which later tools cannot work with
    // (an inside-out solid cannot be joined, cut or pushed properly). One already inside out may be
    // turned the right way.
    const model = this.doc.model;
    const selected = new Set(faces);
    const seen = new Set<FaceId>();
    for (const f of faces) {
      if (seen.has(f) || !model.faces.has(f)) continue;
      const part = model.connectedFaces(f, false);
      for (const g of part) seen.add(g);
      if (model.isClosed(part) && [...part].every((g) => selected.has(g)) && volume(model, part) > 0) {
        this.error = tr('That solid already faces outward: reversing all of it would turn it inside out');
        this.onUpdate();
        return;
      }
    }
    this.editDocument(tr('Reverse faces'), () => reverseFaces(model, faces));
  }

  /** Vertices of the selected geometry (exactly the selection). */
  private selectedVertices(): Set<number> {
    const out = selectionVertices(this.doc.model, this.selection.faces, this.selection.edges);
    pointVertices(this.doc.model, this.selection.points).forEach((v) => out.add(v));
    return out;
  }

  /** Bounds of the selection (geometry and groups), or null when nothing is selected. */
  selectionBounds(): { min: Vec3; max: Vec3 } | null {
    const model = this.doc.model;
    const pts = [...this.selectedVertices()].map((v) => model.pos(v));
    for (const id of this.selection.groups) {
      const b = modelBounds(this.doc.groups.subtree(id).map((g) => g.model));
      if (b) pts.push(b.min, b.max);
    }
    for (const id of this.selection.labels) {
      const l = this.doc.labels.items.get(id);
      if (l) pts.push(l.anchor, l.position, ...(l.end ? [l.end] : []));
    }
    if (!pts.length) return null;
    // A loop, not Math.min(...): a large selection has more points than a call can take arguments.
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const p of pts)
      for (let k = 0; k < 3; k++) {
        if (p[k] < min[k]) min[k] = p[k];
        if (p[k] > max[k]) max[k] = p[k];
      }
    return { min, max };
  }

  zoomSelection(): void {
    const b = this.selectionBounds();
    if (!b) this.notify(tr('Select something to zoom to'));
    else this.onZoomTo(b.min, b.max);
  }

  /** Mirror the selection across its own centre along the red (0), green (1) or blue (2) axis. */
  flipSelection(axis: 0 | 1 | 2): void {
    const b = this.selectionBounds();
    if (!b || (this.selection.faces.size === 0 && this.selection.edges.size === 0 && this.selection.groups.size === 0)) {
      this.error = tr('Select what to flip first');
      this.onUpdate();
      return;
    }
    const centre: Vec3 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
    const factors: Vec3 = [axis === 0 ? -1 : 1, axis === 1 ? -1 : 1, axis === 2 ? -1 : 1];
    const vertices = this.selectedVertices();
    const groups = [...this.selection.groups];
    this.editDocument([tr('Flip along red'), tr('Flip along green'), tr('Flip along blue')][axis], () => {
      if (vertices.size) transformVertices(this.doc.model, vertices, scaling(centre, factors));
      for (const id of groups) this.doc.groups.transform(id, scaling(centre, factors));
    });
  }

  /** Select the edges around the selected faces (only those). */
  selectBoundingEdges(): void {
    const model = this.doc.model;
    const faces = [...this.selection.faces].filter((f) => model.faces.has(f));
    this.selection.set([], surfaceOutline(model, faces));
  }

  /** Add the faces connected to the selection (without their edges). */
  selectConnectedFaces(): void {
    const model = this.doc.model;
    const faces = new Set<FaceId>();
    for (const f of this.selection.faces) if (model.faces.has(f)) for (const g of model.connectedFaces(f)) faces.add(g);
    for (const e of this.selection.edges) {
      if (!model.halfEdges.has(e)) continue;
      for (const h of [e, model.he(e).twin]) {
        const f = model.faceOf(h);
        if (f !== null) for (const g of model.connectedFaces(f)) faces.add(g);
      }
    }
    this.selection.set(faces, []);
  }

  /** Everything connected to the selection through shared corners: faces and lines, loose lines too (like a triple-click). */
  selectAllConnected(): void {
    const model = this.doc.model;
    const starts = [
      ...[...this.selection.faces].filter((f) => model.faces.has(f)).map((f) => model.faceVertexLoops(f)[0][0]),
      ...[...this.selection.edges].filter((e) => model.halfEdges.has(e)).map((e) => model.he(e).origin),
    ];
    const faces = new Set<FaceId>();
    const edges = new Set<HalfEdgeId>();
    for (const v of starts) {
      if ([...model.outgoing(v)].some((h) => edges.has(Math.min(h, model.he(h).twin)))) continue;
      const got = model.connectedGeometry(v);
      for (const f of got.faces) faces.add(f);
      for (const e of got.edges) if (!model.he(e).hidden) edges.add(e);
    }
    this.selection.set(faces, edges);
  }

  /** Every face with the same paint as a selected face. */
  selectSameMaterial(): void {
    const model = this.doc.model;
    const paints = new Set([...this.selection.faces].filter((f) => model.faces.has(f)).map((f) => model.face(f).material));
    if (!paints.size) {
      this.notify(tr('Select a face first'));
      return;
    }
    this.selection.set([...model.faces.values()].filter((f) => paints.has(f.material)).map((f) => f.id), []);
  }

  renameGroup(id: GroupId, name: string): void {
    if (!name.trim()) {
      this.error = tr('A group needs a name');
      this.onUpdate();
      return;
    }
    // A component's copy gets a name of its own (the component's: renameComponent).
    this.editDocument(tr('Rename group'), () => {
      const g = this.doc.groups.get(id);
      if (g) g.name = name.trim();
    });
  }

  /** The components in the design, for the Components panel. */
  componentRows(): ComponentRow[] {
    const { groups } = this.doc;
    const use = new Map<ComponentId, { copies: number; hidden: number }>();
    for (const g of groups.items.values()) {
      if (!g.component) continue;
      const n = use.get(g.component.id) ?? { copies: 0, hidden: 0 };
      n.copies++;
      if (groups.isHidden(g.id)) n.hidden++;
      use.set(g.component.id, n);
    }
    return [...groups.components.values()].map((d) => ({
      id: d.id,
      name: d.name,
      description: d.description ?? '',
      library: d.source?.startsWith('library:') ?? false,
      changed: d.changed ?? false,
      faces: d.parts.reduce((n, p) => n + p.model.faces.size, 0),
      ...(use.get(d.id) ?? { copies: 0, hidden: 0 }),
    }));
  }

  /** The component whose copies are outlined while it is pointed at in the Components panel. */
  private hinted: ComponentId | null = null;

  hintComponent(id: ComponentId | null): void {
    if (id === this.hinted) return;
    this.hinted = id;
    this.onUpdate();
  }

  /** The components the selected groups are copies of. */
  selectedComponents(): Set<ComponentId> {
    return new Set([...this.selection.groups].flatMap((id) => this.doc.groups.get(id)?.component?.id ?? []));
  }

  /**
   * Select every copy of some components. Only what is side by side can be selected together: the
   * copies where you are working, or else (closing or opening groups) where most of them are.
   */
  selectCopies(ids: readonly ComponentId[]): void {
    const { groups } = this.doc;
    const all = ids.flatMap((id) => groups.instances(id));
    const seen = all.filter((g) => !groups.isHidden(g.id));
    if (!all.length) return;
    if (this.tool.id !== 'select') this.setTool('select');
    if (!seen.length) {
      this.notify(tr('Every copy is hidden: show them first (Unhide All)'));
      return;
    }
    const places = new Map<GroupId | null, GroupId[]>();
    for (const g of seen) places.set(g.parent, [...(places.get(g.parent) ?? []), g.id]);
    let at = this.doc.editing;
    if (!places.has(at)) {
      at = [...places].sort((a, b) => b[1].length - a[1].length)[0][0];
      this.switchContext(at);
    }
    const here = places.get(at)!;
    this.selection.set([], [], [], here);
    const rest = all.length - here.length;
    this.notify(rest ? tr('{n|# copy|# copies} selected; {rest} more hidden or inside other groups', { n: here.length, rest }) : tr('{n|# copy|# copies} selected', { n: here.length }));
  }

  /** Open a copy of a component to edit it: the selected one, else one where you are working. */
  editComponent(id: ComponentId): void {
    const { groups } = this.doc;
    if (this.doc.editing !== null && groups.instanceOf(this.doc.editing)?.component?.id === id) return;
    const seen = groups.instances(id).filter((g) => !groups.isHidden(g.id));
    const copy = seen.find((g) => this.selection.groups.has(g.id)) ?? seen.find((g) => g.parent === this.doc.editing) ?? seen[0];
    if (!copy) {
      this.notify(tr('Every copy is hidden: show them first (Unhide All)'));
      return;
    }
    if (this.tool.id !== 'select') this.setTool('select');
    if (copy.parent !== this.doc.editing) this.switchContext(copy.parent);
    this.enterGroup(copy.id);
  }

  renameComponent(id: ComponentId, name: string): void {
    if (!name.trim() || name.trim() === this.doc.groups.components.get(id)?.name) return;
    this.editDocument(tr('Rename component'), () => this.doc.groups.renameComponent(id, name.trim()));
  }

  describeComponent(id: ComponentId, text: string): void {
    const d = this.doc.groups.components.get(id);
    if (!d || text.trim() === (d.description ?? '')) return;
    this.editDocument(tr('Component description'), () => {
      const def = this.doc.groups.components.get(id)!;
      if (text.trim()) def.description = text.trim();
      else delete def.description;
    });
  }

  /** The selected groups a component could take the place of (not its own copies). */
  private replaceable(id: ComponentId): GroupId[] {
    // Components cannot hold components yet.
    if (this.doc.editing !== null && this.doc.groups.instanceOf(this.doc.editing)) return [];
    return [...this.selection.groups].filter((g) => this.doc.groups.has(g) && this.doc.groups.get(g)!.component?.id !== id);
  }

  canReplaceWith(id: ComponentId): boolean {
    return this.replaceable(id).length > 0;
  }

  /** Put a component in place of each selected group, where it stands (one undo step). */
  replaceSelection(id: ComponentId): void {
    const ids = this.replaceable(id);
    const name = this.doc.groups.components.get(id)?.name;
    if (!ids.length || name === undefined) return;
    this.editDocument(tr('Replace with component'), () => {
      for (const g of ids) this.doc.groups.replaceWith(g, id);
    });
    if (this.error !== null) return;
    this.selection.set([], [], [], ids);
    this.notify(tr('{n|# group|# groups} replaced with {name}', { n: ids.length, name }));
  }

  /** Delete every copy of a component, wherever it is (one undo step). */
  deleteComponent(id: ComponentId): void {
    const { groups } = this.doc;
    const ids = groups.instances(id).map((g) => g.id);
    if (!ids.length) return;
    // Step out of a copy that is open.
    const open = this.doc.editing === null ? undefined : groups.instanceOf(this.doc.editing);
    if (open?.component?.id === id) this.switchContext(open.parent);
    this.editDocument(tr('Delete component'), () => {
      for (const g of ids) this.doc.groups.delete(g);
    });
    this.selection.prune(this.doc.model, this.doc.labels, this.doc.guides, (g) => this.doc.groups.has(g) && !this.doc.groups.isHidden(g), this.doc.sections);
    this.onUpdate();
  }

  /** Add a tag (named "Tag 1", "Tag 2"… unless a name is given); returns its id. */
  addTag(name?: string): TagId | null {
    const tags = this.doc.groups.tags;
    const wanted = name?.trim() || tags.nextName();
    const taken = tags.byName(wanted);
    if (taken) return taken.id;
    let id: TagId | null = null;
    this.editDocument(tr('Add tag'), () => (id = tags.add(wanted)));
    return id;
  }

  renameTag(id: TagId, name: string): void {
    this.editDocument(tr('Rename tag'), () => this.doc.groups.tags.rename(id, name));
  }

  /** Delete a tag; the groups carrying it stay, untagged (and shown, unless hidden themselves). */
  deleteTag(id: TagId): void {
    this.editDocument(tr('Delete tag'), () => this.doc.groups.deleteTag(id));
  }

  /** Show or hide everything carrying a tag (an undo step, as hiding groups is). */
  setTagHidden(id: TagId, hidden: boolean): void {
    this.editDocument(hidden ? tr('Hide tag') : tr('Show tag'), () => this.doc.groups.tags.setHidden(id, hidden));
    // What was hidden cannot stay selected.
    if (hidden && this.error === null) this.selection.prune(this.doc.model, this.doc.labels, this.doc.guides, (g) => !this.doc.groups.isHidden(g), this.doc.sections);
    this.onUpdate();
  }

  /** How many groups carry each tag (component copies count once each). */
  tagUse(): Map<TagId, number> {
    const n = new Map<TagId, number>();
    for (const g of this.doc.groups.items.values()) if (g.tag !== undefined) n.set(g.tag, (n.get(g.tag) ?? 0) + 1);
    return n;
  }

  /** Give the selected groups a tag (undefined: untagged). */
  tagSelection(tag: TagId | undefined): void {
    const groups = [...this.selection.groups].filter((id) => this.doc.groups.has(id));
    if (!groups.length) {
      this.error = tr('Select the groups to tag (geometry outside groups cannot have a tag)');
      this.onUpdate();
      return;
    }
    if (tag !== undefined && !this.doc.groups.tags.get(tag)) return;
    this.editDocument(tag === undefined ? tr('Untag') : tr('Tag'), () => {
      for (const id of groups) {
        const g = this.doc.groups.get(id)!;
        if (tag === undefined) delete g.tag;
        else g.tag = tag;
      }
    });
    // Tagged with a hidden tag: the groups disappear, so they cannot stay selected.
    if (tag !== undefined && this.doc.groups.tags.isHidden(tag)) {
      this.selection.clear();
      this.notify(tr('Tagged; that tag is hidden, so the groups are hidden too'));
    }
    this.onUpdate();
  }

  /**
   * Make Component: the selected group (or a new group of the selected geometry) becomes a
   * component. Copies of it then stay linked: editing one changes them all.
   */
  makeComponent(): void {
    const { faces, edges, groups } = this.selection;
    if (this.doc.editing !== null && this.doc.groups.instanceOf(this.doc.editing)) {
      this.error = tr('A component cannot be made inside another component; close the component first');
      this.onUpdate();
      return;
    }
    if (faces.size === 0 && edges.size === 0 && groups.size === 0) {
      this.error = tr('Select what to make into a component first (faces, edges or a group)');
      this.onUpdate();
      return;
    }
    const single = faces.size === 0 && edges.size === 0 && groups.size === 1 ? [...groups][0] : null;
    if (single !== null && this.doc.groups.get(single)?.component) {
      this.notify(tr('{name} is already a component', { name: this.doc.groups.get(single)!.name }));
      return;
    }
    let id: GroupId | null = single;
    this.run(() =>
      this.apply(
        () => {
          if (id === null) {
            const model = extractGeometry(this.doc.model, faces, edges);
            id = this.doc.groups.add(model, this.doc.editing);
            for (const g of groups) {
              const child = this.doc.groups.get(g);
              if (child) child.parent = id;
            }
          }
          this.doc.groups.makeComponent(id);
        },
        undefined,
        null,
        tr('Make component'),
      ),
    );
    if (id !== null && this.doc.groups.has(id)) {
      this.selection.set([], [], [], [id]);
      if (this.error === null) this.notify(tr('Made {name}. Copies of it stay linked: editing one changes them all.', { name: this.doc.groups.get(id)!.name }));
    }
  }

  /** Whether the selection holds a component instance that has other instances (Make Unique applies). */
  canMakeUnique(): boolean {
    return [...this.selection.groups].some((id) => {
      const c = this.doc.groups.get(id)?.component;
      return c !== undefined && this.doc.groups.instances(c.id).length > 1;
    });
  }

  /** Make Unique: each selected component copy gets a component of its own. */
  makeUnique(): void {
    const ids = [...this.selection.groups].filter((id) => this.doc.groups.get(id)?.component);
    if (!ids.length) {
      this.error = tr('Select a component to make unique');
      this.onUpdate();
      return;
    }
    this.editDocument(tr('Make unique'), () => {
      // Selected copies of one component stay linked to each other.
      const made = new Map<number, number>();
      for (const id of ids) {
        const g = this.doc.groups.get(id)!;
        const from = g.component!.id;
        const to = made.get(from);
        if (to === undefined) made.set(from, this.doc.groups.makeUnique(id));
        else {
          if (g.name === this.doc.groups.components.get(from)!.name) g.name = this.doc.groups.components.get(to)!.name;
          g.component = { id: to, place: g.component!.place };
        }
      }
    });
  }

  /** The section plane the section commands act on: the selected one, else the active one, else the newest. */
  private currentSection(): number | null {
    const s = this.doc.sections;
    const [picked] = [...this.selection.sections].filter((id) => s.items.has(id));
    if (picked !== undefined) return picked;
    if (s.active !== null) return s.active;
    const ids = [...s.items.keys()];
    return ids.length ? ids[ids.length - 1] : null;
  }

  /** Section commands, or why they cannot run: there must be a section plane. */
  private withSection(label: string, change: (id: number) => void): void {
    const id = this.currentSection();
    if (id === null) {
      this.error = tr('There is no section plane yet: use the Section Plane tool to cut the model');
      this.onUpdate();
      return;
    }
    this.editDocument(label, () => change(id));
  }

  /** Reverse Cut: the other side of the section plane is cut away. */
  reverseSection(): void {
    this.withSection(tr('Reverse cut'), (id) => {
      const p = this.doc.sections.items.get(id)!;
      p.normal = [-p.normal[0], -p.normal[1], -p.normal[2]];
      this.doc.sections.active = id;
    });
  }

  /** Turn the cut on (the newest plane, if none is active) or off. */
  toggleSectionCut(): void {
    const on = this.doc.sections.active === null;
    this.withSection(on ? tr('Section cut on') : tr('Section cut off'), (id) => (this.doc.sections.active = on ? id : null));
  }

  /** Make the next section plane (in the order made) the one that cuts. */
  nextSection(): void {
    const ids = [...this.doc.sections.items.keys()];
    const at = ids.indexOf(this.currentSection() ?? -1);
    this.withSection(tr('Next section'), () => (this.doc.sections.active = ids[(at + 1) % ids.length]));
  }

  /** Show or hide the section planes themselves (the cut stays). */
  toggleSectionPlanes(): void {
    const show = !this.doc.sections.visible;
    this.withSection(show ? tr('Show section planes') : tr('Hide section planes'), () => (this.doc.sections.visible = show));
  }

  /** Delete the current section plane (the cut goes with it). */
  deleteSection(): void {
    this.withSection(tr('Delete section plane'), (id) => this.doc.sections.delete(id));
  }

  /** Show a message in the status bar until the next action. */
  notify(message: string): void {
    this.notice = message;
    this.onUpdate();
  }

  hint(): string {
    if (this.error) return this.error;
    if (this.notice) return this.notice;
    const { faces, edges } = this.selection;
    if ((this.tool.id === 'select' || this.tool.id === 'lasso') && this.selection.size > 0) {
      // Facets of a curved surface count as one surface, as they select and highlight as one.
      const curved = facesWithCurveEdges(this.doc.model);
      const seen = new Set<FaceId>();
      let surfaces = 0;
      let flat = 0;
      for (const f of faces) {
        if (seen.has(f) || !this.doc.model.faces.has(f)) continue;
        const group = smoothSurface(this.doc.model, f, curved).filter((g) => faces.has(g));
        group.forEach((g) => seen.add(g));
        if (group.length > 1) surfaces++;
        else flat++;
      }
      const items = [counted(this.selection.groups.size, 'group'), counted(surfaces, 'surface'), counted(flat, 'face'), counted(edges.size, 'edge'), counted(this.selection.points.size, 'point'), counted(this.selection.guides.size, 'guide'), counted(this.selection.labels.size, 'label'), counted(this.selection.sections.size, 'section')];
      return tr('Selected: {items}. Delete erases, Esc clears.{extra}', { items: items.filter(Boolean).join(', '), extra: this.selection.sections.size && this.selection.size === this.selection.sections.size ? tr(' Move or the Section Plane tool moves it.') : '' });
    }
    return this.tool.hint();
  }

  preview(): Preview {
    const preview = this.tool.preview();
    if (this.hinted === null) return preview;
    const copies = this.doc.groups.instances(this.hinted).filter((g) => !this.doc.groups.isHidden(g.id));
    return { ...preview, groups: [...(preview.groups ?? []), ...copies.map((g) => g.id)] };
  }
}
