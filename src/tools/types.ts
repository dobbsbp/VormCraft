import type { Plane } from '../core/math/plane';
import type { Vec3 } from '../core/math/vec3';
import type { Affine } from '../core/ops/transform';
import type { FaceId, HalfEdgeId, VertexId } from '../core/model/Model';
import type { Document, DocumentSnapshot } from '../doc/Document';
import type { GroupId } from '../doc/Groups';
import type { GuideId } from '../doc/Guides';
import type { SectionId } from '../doc/Sections';
import type { Selection } from './Selection';

export type SnapKind =
  | 'endpoint'
  | 'origin'
  | 'midpoint'
  | 'centre'
  | 'guideIntersection'
  | 'guidePoint'
  | 'axis'
  | 'parallel'
  | 'perpendicular'
  | 'onEdge'
  | 'onGuide'
  | 'onFace'
  | 'onPlane'
  | 'ground';

/** An inferred point: where the cursor "really" is, and why. */
export interface Snap {
  kind: SnapKind;
  point: Vec3;
  face?: FaceId;
  edge?: HalfEdgeId;
  guide?: GuideId;
  /**
   * For axis inference: 0 = red (X), 1 = green (Y), 2 = blue (Z), and the point it runs from. Also
   * set on `onEdge` and `onGuide` where that axis crosses the edge or guide: the point is on both.
   */
  axis?: 0 | 1 | 2;
  from?: Vec3;
  /** Set when the point is held on a line by an arrow-key lock. */
  locked?: boolean;
  /**
   * Normal of the surface the point lies on when that surface is not in the model being edited
   * (a group's face): drawing there uses its plane.
   */
  normal?: Vec3;
}

export type Vec3Pair = [Vec3, Vec3];

export interface Ray {
  origin: Vec3;
  /** Unit direction. */
  dir: Vec3;
}

/** World → screen (CSS pixels); null when the point is behind the camera. */
export interface Projector {
  toScreen(p: Vec3): [number, number] | null;
}

/** A pointer event after picking and inference. Tools never see DOM events or Three.js objects. */
export interface ToolEvent {
  snap: Snap | null;
  /** Face under the cursor (ignoring edges) and where the ray hits it. */
  face: FaceId | null;
  facePoint: Vec3 | null;
  /** Edge under the cursor (within the pick tolerance), if any. */
  edge: HalfEdgeId | null;
  /** Group under the cursor (one directly inside the group being edited), if any. */
  group: GroupId | null;
  /** The cursor is over geometry outside the group being edited (clicking it closes the group). */
  outside: boolean;
  /**
   * The face in front when it is not in the model being edited (a group's, or outside the open
   * group): whose geometry it is (null: the top level), the face and the point hit.
   */
  otherFace?: { owner: GroupId | null; face: FaceId; point: Vec3 } | null;
  /** Guide under the cursor (guide points win over guide lines), if any. */
  guide: { id: GuideId; kind: 'line' | 'point' } | null;
  /** The section plane whose outline is under the cursor, if any. */
  section?: SectionId | null;
  ray: Ray;
  screen: [number, number];
  shift: boolean;
  ctrl: boolean;
  /** Alt held (Paint Bucket: pick up a face's paint). */
  alt?: boolean;
  /** Left button held (dragging). */
  down: boolean;
}

/**
 * Arrow-key inference lock: red, green or blue axis, or parallel / perpendicular to the last
 * hovered edge (↓ cycles parallel → perpendicular → off).
 */
export type AxisLock = 'x' | 'y' | 'z' | 'parallel' | 'perpendicular';

/** What a tool asks of the inference engine for its next point. */
export interface InferenceHints {
  /** Offer red/green/blue axis lines through this point. */
  reference?: Vec3;
  /**
   * Keep the point on the line through `reference` in this direction (arrow-key lock). Point snaps
   * are projected onto the line. `axis` is set when it is a model axis.
   */
  lock?: { dir: Vec3; axis?: 0 | 1 | 2 };
  /** Keep the point on the plane through `reference` with this normal (perpendicular-to-edge lock). */
  lockPlane?: { normal: Vec3 };
  /**
   * Offer the centre of the face under the cursor as a point (Move, Rotate, Scale: by a shape's
   * middle; Circle and Polygon: their centre there).
   */
  centres?: boolean;
  /** Points not in the model yet that snap like endpoints (Wall: its corners, so a room can be closed). */
  points?: readonly Vec3[];
  /** Keep the inferred point on this plane (projecting snapped points onto it). */
  plane?: Plane;
}

export type PreviewColor = 'preview' | 'axisX' | 'axisY' | 'axisZ' | 'parallel' | 'guide' | 'select' | 'scaleBox' | 'section';

export interface PreviewLines {
  /** Segment endpoint pairs. */
  points: Vec3[];
  color: PreviewColor;
  dashed?: boolean;
  width?: number;
  /**
   * Draw `points` moved by this map. The view keeps the drawing of the same `points` array and
   * only moves it, so a big outline (Move or Rotate on a whole room) is not rebuilt every frame.
   */
  transform?: Affine;
}

/** Transient drawing a tool wants on screen (in addition to selection, guides and snap cue). */
export interface Preview {
  lines?: PreviewLines[];
  /** Faces to tint (e.g. the face under the Push/Pull cursor). */
  faces?: FaceId[];
  edges?: HalfEdgeId[];
  /** Points to highlight (the one under the Select cursor). */
  points?: VertexId[];
  /** Groups to highlight (e.g. the one under the Select cursor). */
  groups?: GroupId[];
  /** Guides to highlight (e.g. the one under the Select cursor). */
  guides?: GuideId[];
  /**
   * A section plane being moved: the view draws it, and cuts the model, where it would go (as the
   * active cut), so the cut follows the mouse before the move is made.
   */
  sectionMove?: { id: SectionId; point: Vec3; normal: Vec3 };
  /** Section planes to highlight (the one under the Select or Eraser cursor). */
  sections?: SectionId[];
  /** Screen-space selection rectangle (Select tool box drag). */
  box?: { from: [number, number]; to: [number, number]; crossing: boolean };
  /** Screen-space lasso path (Lasso Select). */
  lasso?: { points: [number, number][]; crossing: boolean };
  /** Handles to drag (Scale's grips), `hot` under the cursor. */
  grips?: { at: Vec3; hot: boolean }[];
  /** Short texts at points in the model (the angle beside Rotate's protractor). */
  labels?: { at: Vec3; text: string }[];
}

export interface ToolContext {
  readonly doc: Document;
  readonly selection: Selection;
  /**
   * Make a model change as one step. If `base` is given the document is first restored to it
   * (used to re-dimension the last operation). On error the document is left exactly as it was
   * and the error is thrown. Returns the snapshot from before the change. `label` names the step
   * for undo/redo (the tool's name by default).
   */
  apply(change: () => void, base?: DocumentSnapshot, label?: string): DocumentSnapshot;
  /**
   * Ask the user to confirm (a dialog in the app) and run `action` if they agree. In tests the
   * answer is yes, immediately. Errors from `action` are reported like any tool error.
   */
  confirm(message: string, action: () => void): void;
  projector(): Projector;
  /** Open a group (inside the one being edited) to edit its contents. */
  enterGroup(id: GroupId): void;
  /** Close the group being edited (back to the group around it, or the top level). */
  exitGroup(): void;
  /** Whether hidden things are shown (Show), so box and lasso selection take them too. */
  showingHidden(): boolean;
}

/** A solid for Subtract and Intersect: a closed solid of the edited geometry (all its faces), or a group. */
export type SolidShape = { faces: FaceId[] } | { group: GroupId };

export type ToolId =
  | 'select'
  | 'lasso'
  | 'line'
  | 'arc2'
  | 'arc3'
  | 'arc'
  | 'rectangle'
  | 'rectangle3'
  | 'circle'
  | 'polygon'
  | 'pie'
  | 'pushpull'
  | 'offset'
  | 'followMe'
  | 'paint'
  | 'scale'
  | 'move'
  | 'rotate'
  | 'tape'
  | 'text'
  | 'dimension'
  | 'eraser'
  | 'orbit'
  | 'pan'
  | 'zoom'
  | 'zoomWindow'
  | 'section'
  | 'wall'
  | 'place'
  /** Subtract: click the shape to keep, then the shape to cut away (from the Shapes menu). */
  | 'subtract'
  /** 3D Text: asks for the text (in the app), then places it like a Library item. */
  | 'text3d';

export interface ToolTips {
  /** The button's text. */
  label: string;
  title: string;
  /** Plain text; blank lines between paragraphs. */
  text: string;
}

export interface Tool {
  readonly id: ToolId;
  readonly name: string;
  /** Status bar instructions for the current step. */
  hint(): string;
  /**
   * Longer instructions for something the tool does that is hard to guess (Follow Me's spirals),
   * behind a small button in the status bar while the tool is in use.
   */
  tips?(): ToolTips;
  /** Measurements box label and current value. */
  vcbLabel(): string;
  vcbValue(): string;
  inference(): InferenceHints;
  pointerMove(e: ToolEvent): void;
  pointerDown(e: ToolEvent): void;
  /** Mouse released; `dragged` when it moved more than a few pixels since the press. */
  pointerUp?(e: ToolEvent, dragged: boolean): void;
  doubleClick?(e: ToolEvent): void;
  /** Value typed in the Measurements box (Enter). Throws with a message for bad input. */
  typed(text: string): void;
  /** Enter with nothing typed: accept the value the Measurements box shows. */
  enter?(): void;
  /** Escape: abandon the current operation. */
  cancel(): void;
  /**
   * Cancel and forget the last finished operation, so typing can no longer re-dimension it. Called
   * when anything else changes the document (another tool, undo, opening a file).
   */
  reset(): void;
  preview(): Preview;
  /** Drawing tools treat press-drag-release like two clicks. */
  readonly dragIsClick?: boolean;
  /** True while every typed key is text for the tool (e.g. editing a label), not a shortcut. */
  acceptsText?(): boolean;
  /** Ctrl pressed: switch copy mode (Move, Rotate; Push/Pull's new starting face). Returns the new state. */
  toggleCopy?(): boolean;
  /** Copy mode is on (the cursor shows a +). */
  copying?(): boolean;
  /** Something worth saying about the step just taken, shown in the status bar after a click. */
  notice?(): string | null;
  /** Arrow key: a tool-specific axis lock (Rotate picks its rotation axis). Returns a status message, or null to fall back to the normal inference lock. */
  lockAxis?(lock: AxisLock, edgeDir?: Vec3 | null): string | null;
}
