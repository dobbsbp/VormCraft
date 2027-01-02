import { Model } from '../core/model/Model';
import { Groups, type GroupId } from './Groups';
import { Guides } from './Guides';
import { Labels } from './Labels';
import { Materials } from './Materials';
import { Scenes } from './Scenes';
import { Sections } from './Sections';
import type { Sun } from './Sun';
import { DEFAULT_UNITS, type DisplayUnits } from './Units';
import { Versions } from './Versions';
import type { Step } from './History';

export interface DocumentSnapshot {
  /** The top-level geometry (outside every group). */
  readonly model: Model;
  readonly groups: Groups;
  readonly guides: Guides;
  readonly labels: Labels;
  readonly materials: Materials;
  readonly scenes: Scenes;
  /** Missing in undo steps saved before units could be chosen (they keep the units as they are). */
  readonly units?: DisplayUnits;
  /** Missing in undo steps from before section planes (they keep the planes as they are). */
  readonly sections?: Sections;
  /** Missing in snapshots from before shadows (they keep the sun as it is); null: never set. */
  readonly sun?: Sun | null;
}

/**
 * Everything that is saved: the top-level geometry, the groups (each with geometry of its own),
 * the construction guides, the text labels, the materials, the scenes and the units lengths are
 * shown in.
 */
export class Document {
  /** The top-level geometry (outside every group). */
  readonly root: Model;
  readonly groups: Groups;
  readonly guides: Guides;
  readonly labels: Labels;
  readonly materials: Materials;
  readonly scenes: Scenes;
  /** Section planes (cuts through the model to see inside). */
  readonly sections: Sections;
  /** The units lengths are shown and typed in (the model itself is always in millimetres). */
  units: DisplayUnits = DEFAULT_UNITS;
  /** The sun and its shadows, or null while they were never set. Replaced, never changed in place. */
  sun: Sun | null = null;
  /** The design's version history (saved in the file, not part of undo). */
  readonly versions = new Versions();
  /** The group being edited (opened with a double-click), or null at the top level. Not saved. */
  editing: GroupId | null = null;
  /** Undo steps read from the file (oldest first), taken over by the undo history when it opens. */
  savedUndo: Step[] = [];

  constructor(model = new Model(), guides = new Guides(), labels = new Labels(), materials = new Materials(), groups = new Groups(), scenes = new Scenes(), sections = new Sections()) {
    this.sections = sections;
    this.root = model;
    this.guides = guides;
    this.labels = labels;
    this.materials = materials;
    this.groups = groups;
    this.scenes = scenes;
  }

  /** The geometry being edited: the open group's, else the top level. Tools work on this. */
  get model(): Model {
    return this.modelOf(this.editing);
  }

  /** The geometry of a group (null: the top level). */
  modelOf(group: GroupId | null): Model {
    return group === null ? this.root : (this.groups.get(group)?.model ?? this.root);
  }

  /** Every model in the document: the top level, then each group's. */
  allModels(): Model[] {
    return [this.root, ...[...this.groups.items.values()].map((g) => g.model)];
  }

  snapshot(): DocumentSnapshot {
    return { model: this.root.snapshotCopy(), groups: this.groups.clone(true), guides: this.guides.clone(), labels: this.labels.clone(), materials: this.materials.clone(), scenes: this.scenes.clone(), units: this.units, sections: this.sections.clone(), sun: this.sun };
  }

  /**
   * Restore in place, so everything holding this document sees the change. If the open group no
   * longer exists, editing moves out to the nearest group around it that does.
   */
  restore(s: DocumentSnapshot): void {
    const path: GroupId[] = [];
    for (let g = this.editing === null ? undefined : this.groups.get(this.editing); g; g = g.parent === null ? undefined : this.groups.get(g.parent)) path.push(g.id);
    this.root.copyFrom(s.model);
    this.groups.copyFrom(s.groups);
    this.guides.copyFrom(s.guides);
    this.labels.copyFrom(s.labels);
    this.materials.copyFrom(s.materials);
    this.scenes.copyFrom(s.scenes);
    if (s.units) this.units = s.units;
    if (s.sections) this.sections.copyFrom(s.sections);
    if (s.sun !== undefined) this.sun = s.sun;
    this.editing = path.find((id) => this.groups.has(id)) ?? null;
  }
}
