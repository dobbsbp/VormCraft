import { Document } from '../doc/Document';
import type { DisplayUnits } from '../doc/Units';
import { checkWatertightAll, exportObj, exportStl } from '../io/export';
import { FILE_EXTENSION, NewerFormatError, OLD_FILE_EXTENSIONS, WRITE_VERSION } from '../io/fileFormat';
import { encodeVorm, readVorm } from '../io/vormFile';
import { APP_VERSION } from './updater';
import type { ToolController } from '../tools/ToolController';
import type { AutoSaver } from './autosave';
import { importMesh } from '../core/ops/importMesh';
import { convertMesh, parseMeshFile } from '../io/meshFiles';
import { confirmDialog, progressDialog, showExportDialog } from './dialogs';
import { showImportDialog } from './importDialog';
import { convertSkp, suggestLeaveOut, summarizeSkp } from '../io/skpImport';
import { shrinkImage } from './materialLibrary';
import { LARGE_SKP, MAX_SKP, showSkpDialog } from './skpDialog';
import { readSkp } from './skpReader';
import type { FileFilter, FileHost, OpenedFile } from './files';
import type { DriveLocation } from './drive/driveSession';
import type { Settings } from './settings';
import { isUntitled, tr } from '../i18n';

const MODEL_FILTER: FileFilter = { name: tr('VormCraft model'), extensions: [FILE_EXTENSION] };
/** Opening also accepts files saved before the app was renamed. */
const OPEN_FILTER: FileFilter = { name: tr('VormCraft model'), extensions: [FILE_EXTENSION, ...OLD_FILE_EXTENSIONS] };
/** Any of our extensions at the end of a file name. */
const EXTENSION = new RegExp(`\\.(${[FILE_EXTENSION, ...OLD_FILE_EXTENSIONS].join('|')})$`, 'i');
const STL_FILTER: FileFilter = { name: 'STL (binary)', extensions: ['stl'] };
const OBJ_FILTER: FileFilter = { name: 'Wavefront OBJ', extensions: ['obj'] };
const IMPORT_FILTER: FileFilter = { name: tr('3D models and drawings (SketchUp, OBJ, STL, DXF)'), extensions: ['skp', 'obj', 'stl', 'dxf'] };
/** Above this many polygons an import asks first (it can take a while). */
const LARGE_IMPORT = 300_000;

export interface FileOptions {
  settings: () => Settings;
  autosave?: AutoSaver;
  /** A file from a newer version of the app was opened: offer the update. */
  onNewerFile?: () => void;
  /** A design saved nowhere yet, with Google Drive connected: save it here or there? (null: cancelled) */
  chooseSaveTarget?: () => Promise<'computer' | 'drive' | null>;
  /** Ask which units a new design uses (null: cancelled); without it, new designs use millimetres. */
  chooseUnits?: () => Promise<DisplayUnits | null>;
}

/** What Google Drive offers Save (set by DriveCommands while Drive is switched on). */
export interface DriveSaving {
  /** Signed in (Save may then ask where a new design goes). */
  connected(): boolean;
  /** Save back to the design's Drive file. */
  save(): Promise<void>;
  /** Save as a new Drive file (pick the folder and name). */
  saveAs(): Promise<void>;
}

/**
 * Where the design is saved: a file on this computer (desktop), on this device without a path
 * (the browser: opened from or downloaded to it), Google Drive, or nowhere yet.
 */
export type SavedPlace = { kind: 'nowhere' } | { kind: 'computer'; path: string } | { kind: 'device' } | { kind: 'drive'; folder?: string };

/** The open design's name and place, to go on with after a restart into another language. */
export interface OpenDesign {
  /** Empty: never named. */
  name: string;
  path?: string;
  drive?: DriveLocation;
  onDevice: boolean;
  /** The file is in an older format and not yet backed up. */
  olderVersion?: number;
  dirty: boolean;
}

/**
 * New / Open / Save / Save As / Export, with unsaved-changes protection. Saving records a version
 * in the design's history; the first save over a file from an older format keeps a copy of it.
 */
export class FileCommands {
  name = tr('Untitled');
  /** Where the document lives on disk (desktop only), so Save writes back to it. */
  path: string | undefined;
  /** The Google Drive file the design lives in (opened from or saved to Drive), if any. */
  drive: DriveLocation | undefined;
  /** The Drive file's folders ("VormCraft › Kitchen"), once looked up. */
  driveFolder: string | undefined;
  /** Google Drive's Save (set when Drive is available). */
  driveSaving: DriveSaving | null = null;
  /** The message shown after the last save (the status bar offers Show in folder while it shows). */
  savedNotice: string | null = null;
  onTitleChange: () => void = () => {};
  /** The opened file as it was, while it is in an older format and not yet backed up. */
  /** The file as opened, when in another format version: kept beside it on the first save over it. */
  private olderFormat: { bytes: Uint8Array; version: number } | null = null;
  /** Removes the recovery copy of changes the user agreed to discard, once they are replaced. */
  private discardedCopy: (() => Promise<void>) | null = null;
  /** Opened from or saved to this device without a path (the browser): Save downloads again. */
  private onDevice = false;

  constructor(
    private readonly host: FileHost,
    private readonly controller: ToolController,
    private readonly options: FileOptions = { settings: () => ({ history: false }) as Settings },
  ) {}

  /** Real files with paths (desktop), rather than downloads (browser). */
  get native(): boolean {
    return this.host.native;
  }

  /** Where the design is saved now. */
  where(): SavedPlace {
    if (this.drive) return { kind: 'drive', folder: this.driveFolder };
    if (this.path) return { kind: 'computer', path: this.path };
    return this.onDevice ? { kind: 'device' } : { kind: 'nowhere' };
  }

  /** Where the design is saved, in words (its path, or "Google Drive › VormCraft › Shed.vorm"). */
  whereText(): string {
    const p = this.where();
    if (p.kind === 'computer') return p.path;
    if (p.kind === 'drive') {
      const file = `${this.name}.${FILE_EXTENSION}`;
      // The folder is "VormCraft › …", or a note for a file moved out of VormCraft's folders.
      return p.folder && !p.folder.startsWith('VormCraft') ? tr('Google Drive › {file} ({folder})', { file, folder: p.folder }) : tr('Google Drive › {folder} › {file}', { folder: p.folder ?? 'VormCraft', file });
    }
    if (p.kind === 'device') return tr('This device (each Save downloads a new copy to your downloads)');
    return tr('Not saved yet');
  }

  /** Show the saved file in its folder (desktop). */
  async reveal(): Promise<void> {
    if (this.path && this.host.reveal) await this.guard(() => this.host.reveal!(this.path!));
  }

  /** Say where the design was just saved (status bar). */
  announceSaved(message: string): void {
    this.savedNotice = message;
    this.controller.notify(message);
  }

  /** The window/tab title; `viewing` names the older version being previewed, if any. */
  title(viewing?: string): string {
    return windowTitle(this.name, this.controller.dirty, viewing);
  }

  /**
   * True if it is fine to drop the current document (saved, or the user agreed to discard). The
   * recovery copy stays until another design has replaced this one (`replaced`): cancelling New
   * or Open, or a file that fails to open, must not lose it.
   */
  async confirmDiscard(): Promise<boolean> {
    this.discardedCopy = null;
    if (!this.controller.dirty) return true;
    const ok = await confirmDialog(tr('Unsaved changes'), tr('{name} has changes that are not saved. Discard them?', { name: this.name }), tr('Discard changes'));
    if (ok) this.discardedCopy = this.options.autosave?.discarding() ?? null;
    return ok;
  }

  /** Like `confirmDiscard`, for leaving the app (closing or reloading): the copy goes at once. */
  async confirmLeave(): Promise<boolean> {
    const ok = await this.confirmDiscard();
    if (ok) await this.replaced();
    return ok;
  }

  /** Another design replaced the one whose changes were discarded: its copy is not needed. */
  private async replaced(): Promise<void> {
    const remove = this.discardedCopy;
    this.discardedCopy = null;
    await remove?.();
  }

  async newDocument(): Promise<void> {
    if (!(await this.confirmDiscard())) return;
    const units = this.options.chooseUnits ? await this.options.chooseUnits() : undefined;
    if (units === null) return;
    const doc = new Document();
    if (units) doc.units = units;
    this.controller.replaceDocument(doc);
    this.name = tr('Untitled');
    this.path = undefined;
    this.drive = undefined;
    this.driveFolder = undefined;
    this.onDevice = false;
    this.olderFormat = null;
    this.onTitleChange();
    await this.replaced();
  }

  async open(): Promise<void> {
    if (!(await this.confirmDiscard())) return;
    await this.guard(async () => {
      const file = await this.host.openBinary(OPEN_FILTER);
      if (file) await this.load(file);
    });
  }

  /** Pick a saved AI design (a VormCraft build file) and read it; null if cancelled. */
  openDesignFile(): Promise<OpenedFile | null> {
    return this.host.open({ name: 'AI design', extensions: ['json', 'txt'] });
  }

  /** Open a file by path (desktop: a .vorm file double-clicked in Explorer). */
  async openPath(path: string): Promise<void> {
    if (!this.host.readPath) return;
    if (!(await this.confirmDiscard())) return;
    await this.guard(async () => this.load(await this.host.readPath!(path)));
  }

  /** Open a file handed over by the system (the installed web app opening a .vorm file). */
  async openBytes(name: string, bytes: Uint8Array): Promise<void> {
    if (!(await this.confirmDiscard())) return;
    await this.guard(async () => this.load({ name, bytes }));
  }

  /** Open a design read from Google Drive (after the caller checked unsaved changes). */
  async openFromDrive(name: string, bytes: Uint8Array, drive: DriveLocation): Promise<void> {
    await this.guard(async () => {
      await this.load({ name, bytes });
      this.drive = drive;
      this.onDevice = false;
      this.onTitleChange();
    });
  }

  private async load(file: { name: string; path?: string; bytes: Uint8Array }): Promise<void> {
    let read;
    try {
      read = readVorm(file.bytes);
    } catch (err) {
      if (err instanceof NewerFormatError) this.options.onNewerFile?.();
      throw err;
    }
    const { doc, version, newer } = read;
    this.controller.replaceDocument(doc);
    this.name = file.name.replace(EXTENSION, '');
    // A file from before the rename is saved as a new .vorm file, not over the old one.
    this.path = EXTENSION.exec(file.name)?.[1].toLowerCase() === FILE_EXTENSION ? file.path : undefined;
    this.drive = undefined;
    this.driveFolder = undefined;
    this.onDevice = true;
    this.olderFormat = version !== WRITE_VERSION && this.path ? { bytes: file.bytes, version } : null;
    // The design as opened is the first point to come back to.
    if (this.options.settings().history && doc.versions.items.length === 0) this.controller.recordVersion('opened');
    // Solids saved inside out (by older versions, or Reverse Faces) are turned round, as an undo step.
    const turned = this.controller.turnSolidsOutward();
    const turnedNote = turned ? tr(' {turned|A solid was|# solids were} inside out and {turned|has|have} been turned the right way round (Ctrl+Z puts {turned|it|them} back).', { turned }) : '';
    this.controller.notify(
      newer
        ? tr('Opened {name}. It was saved by a newer version of VormCraft, so anything this version does not know about is left out. Update VormCraft to see all of it.{turnedNote}', { name: file.name, turnedNote })
        : tr('Opened {name}.{turnedNote}', { name: file.name, turnedNote }),
    );
    this.onTitleChange();
    await this.replaced();
  }

  /** Continue with a recovered autosaved copy (it keeps its name and where it was saved). */
  recovered(doc: Document, name: string, path: string | undefined): void {
    this.controller.replaceDocument(doc);
    this.controller.dirty = true;
    this.name = name;
    this.path = path;
    this.drive = undefined;
    this.driveFolder = undefined;
    this.onDevice = false;
    this.olderFormat = null;
    this.onTitleChange();
  }

  /** What `resume` needs to go on with this design after a restart. */
  openDesign(): OpenDesign {
    const named = this.where().kind !== 'nowhere' || !isUntitled(this.name);
    return { name: named ? this.name : '', path: this.path, drive: this.drive, onDevice: this.onDevice, olderVersion: this.olderFormat?.version, dirty: this.controller.dirty };
  }

  /** Go on with the design as it was before a restart: same name, place and saved state. */
  async resume(doc: Document, was: OpenDesign): Promise<void> {
    this.recovered(doc, was.name || tr('Untitled'), was.path);
    this.controller.dirty = was.dirty;
    this.drive = was.drive;
    this.onDevice = was.onDevice;
    if (was.olderVersion !== undefined && was.path && this.host.readPath) {
      // Its file is still as it was opened: the first save keeps it beside the new one.
      const file = await this.host.readPath(was.path).catch(() => null);
      if (file) this.olderFormat = { bytes: file.bytes, version: was.olderVersion };
    }
    this.onTitleChange();
  }

  /** The design as it is saved now, as a .vorm file (recording a "save" point in its history first). */
  bytesForSave(): Uint8Array {
    const s = this.options.settings();
    if (s.history) this.controller.recordVersion('save', s.historyLimitMB * 1024 * 1024);
    return encodeVorm(this.controller.doc, { history: s.history, undo: s.history ? this.controller.history.steps : undefined, savedBy: `VormCraft ${APP_VERSION}` });
  }

  /** The design was saved somewhere other than this device's files (Google Drive). */
  async savedElsewhere(fileName: string, drive: DriveLocation): Promise<void> {
    this.olderFormat = null;
    this.name = fileName.replace(EXTENSION, '');
    this.path = undefined;
    if (this.drive?.fileId !== drive.fileId || this.drive.folderId !== drive.folderId) this.driveFolder = undefined;
    this.drive = drive;
    this.onDevice = false;
    this.controller.markSaved();
    await this.options.autosave?.clear();
    this.onTitleChange();
  }

  /** The design's Google Drive file was renamed or moved (in the Drive browser): follow it. */
  driveFileChanged(fileId: string, fileName: string, folderId: string | undefined): void {
    if (this.drive?.fileId !== fileId) return;
    if (folderId && folderId !== this.drive.folderId) this.driveFolder = undefined;
    this.drive = { ...this.drive, folderId: folderId ?? this.drive.folderId };
    this.name = fileName.replace(EXTENSION, '');
    this.onTitleChange();
  }

  /**
   * Save where the design is (its file here, or in Google Drive). `saveAs` always picks a new
   * file on this computer (the browser downloads). A design saved nowhere yet asks whether it
   * goes here or to Google Drive, when Drive is connected.
   */
  async save(saveAs = false): Promise<void> {
    const drive = this.driveSaving;
    if (!saveAs && this.drive && drive) return drive.save();
    if (!saveAs && this.where().kind === 'nowhere' && drive?.connected() && this.options.chooseSaveTarget) {
      const to = await this.options.chooseSaveTarget();
      if (!to) return;
      if (to === 'drive') return drive.saveAs();
    }
    this.controller.endPreview();
    await this.guard(async () => {
      const bytes = this.bytesForSave();
      const target = saveAs ? undefined : this.path;
      // Save As starts beside the design's own file.
      const suggested = `${this.name}.${FILE_EXTENSION}`;
      const start = saveAs && this.path ? this.path.replace(/[^\\/]*$/, suggested) : suggested;
      // First save over a file from another format version: keep the original beside it.
      if (target && this.olderFormat && target === this.path) {
        const backup = target.replace(EXTENSION, '') + ` (format ${this.olderFormat.version} backup).${FILE_EXTENSION}`;
        await this.host.save(this.olderFormat.bytes, backup, MODEL_FILTER, backup);
      }
      const written = await this.host.save(bytes, start, MODEL_FILTER, target);
      if (!written) return;
      this.olderFormat = null;
      this.name = written.name.replace(EXTENSION, '');
      this.path = written.path;
      this.drive = undefined;
      this.driveFolder = undefined;
      this.onDevice = true;
      this.controller.markSaved();
      await this.options.autosave?.clear();
      this.announceSaved(written.path ? tr('Saved to {path}', { path: written.path }) : tr('Downloaded {name} to this device (your browser’s downloads)', { name: written.name }));
      this.onTitleChange();
    });
  }

  /** Save As where the design is: a new Drive file for a design in Google Drive, else a new file here (Ctrl+Shift+S). */
  async saveAsHere(): Promise<void> {
    if (this.drive && this.driveSaving) return this.driveSaving.saveAs();
    return this.save(true);
  }

  /**
   * Save a copy in the plain format every 0.9 app opens (to send to someone who has not updated);
   * the design stays as it is.
   */
  async saveCopyForOlder(): Promise<void> {
    this.controller.endPreview();
    await this.guard(async () => {
      const s = this.options.settings();
      const bytes = encodeVorm(this.controller.doc, { history: s.history, undo: s.history ? this.controller.history.steps : undefined, zipped: false });
      const written = await this.host.save(bytes, `${this.name} (for older VormCraft).${FILE_EXTENSION}`, MODEL_FILTER);
      if (written) this.controller.notify(tr('Saved a copy that VormCraft 0.9 opens: {name}', { name: written.name }));
    });
  }

  /** Save a copy without the design's history (to send to someone); the design stays as it is. */
  async saveCopyWithoutHistory(): Promise<void> {
    this.controller.endPreview();
    await this.guard(async () => {
      const bytes = encodeVorm(this.controller.doc, { history: false, savedBy: `VormCraft ${APP_VERSION}` });
      const written = await this.host.save(bytes, `${this.name} (copy).${FILE_EXTENSION}`, MODEL_FILTER);
      if (written) this.controller.notify(tr('Saved a copy without history: {name}', { name: written.name }));
    });
  }

  /**
   * Import an OBJ or STL file: each object comes in as a group (flat areas merged into faces,
   * curved surfaces smoothed), selected and zoomed to. One undo step.
   */
  async importModel(): Promise<void> {
    this.controller.endPreview();
    await this.guard(async () => {
      const file = await this.host.openBinary(IMPORT_FILTER);
      if (!file) return;
      if (file.name.toLowerCase().endsWith('.skp')) return this.importSketchUp(file.name, file.bytes);
      if (file.name.toLowerCase().endsWith('.dxf')) return this.importDrawing(file.name, file.bytes);
      const objects = parseMeshFile(file.name, file.bytes);
      const polygons = objects.reduce((n, o) => n + o.polygons.length, 0);
      if (polygons > LARGE_IMPORT && !(await confirmDialog(tr('Large model'), tr('{name} has {polygons} polygons. Importing it may take a while and make VormCraft slower.', { name: file.name, polygons: polygons.toLocaleString() }), tr('Import anyway')))) return;
      const choice = await showImportDialog(file.name, objects);
      if (!choice) return;
      const progress = progressDialog(tr('Importing'), tr('Reading {name}…', { name: file.name }));
      // Let the window show before the work starts.
      await new Promise((r) => setTimeout(r, 30));
      let skipped = 0;
      let faces = 0;
      try {
        const parts = convertMesh(objects, choice.unit, choice.yUp).map((o) => {
          const r = importMesh(o.polygons, { smoothAngle: choice.smooth ? 20 : 0 });
          skipped += r.skipped;
          faces += r.model.faces.size;
          return { name: o.name, model: r.model };
        });
        this.controller.importGroups(parts, tr('Import {name}', { name: file.name }));
      } finally {
        progress.close();
      }
      const groups = objects.length === 1 ? tr('a group') : tr('{n|# group|# groups}', { n: objects.length });
      this.controller.notify(tr('Imported {name}: {faces} faces in {groups}{extra}.', { name: file.name, faces: faces.toLocaleString(), groups, extra: skipped ? tr('; {skipped} broken or duplicate polygons were left out', { skipped: skipped.toLocaleString() }) : '' }));
    });
  }

  /**
   * A SketchUp file: read in the background, summarised, then brought in as one group (its groups
   * and components inside), with its materials and, if chosen, its scenes and guides.
   */
  private async importSketchUp(fileName: string, bytes: Uint8Array): Promise<void> {
    const name = fileName.split(/[\\/]/).pop()!.replace(/\.skp$/i, '');
    let progress = progressDialog(tr('Importing'), tr('Reading {fileName}…', { fileName: fileName.split(/[\\/]/).pop() }));
    let skp;
    try {
      skp = await readSkp(bytes);
    } finally {
      progress.close();
    }
    const stats = summarizeSkp(skp);
    if (stats.placedFaces === 0) {
      this.controller.notify(tr('{name}.skp has no geometry placed in the model (only unused components), so there is nothing to import.', { name }));
      return;
    }
    const choice = await showSkpDialog(fileName, stats, (ids) => summarizeSkp(skp, ids).placedFaces, suggestLeaveOut(skp, stats, LARGE_SKP));
    if (!choice) return;
    // Building more than this runs out of memory and takes the whole app down: never start it.
    const faces = choice.leaveOut.length ? summarizeSkp(skp, choice.leaveOut).placedFaces : stats.placedFaces;
    if (faces > MAX_SKP) {
      this.controller.notify(tr('{name}.skp is too large to import ({faces} faces once every copy of its components is placed).', { name, faces: n(faces) }));
      return;
    }
    const left = stats.heavy.filter((h) => choice.leaveOut.includes(h.id));
    progress = progressDialog(tr('Importing'), tr('Building {faces} faces…', { faces: faces.toLocaleString() }));
    try {
      await new Promise((r) => setTimeout(r, 30));
      const result = convertSkp(skp, { name, scenes: choice.scenes, guides: choice.guides, leaveOut: choice.leaveOut, hiddenTags: choice.hiddenTags });
      progress.set(tr('Preparing textures…'));
      for (const [key, m] of result.materials) if (m.texture) result.materials.set(key, { ...m, texture: { ...m.texture, image: await shrinkImage(m.texture.image) } });
      this.controller.importSkp(result, tr('Import {name}.skp', { name }));
      const f = result.faces;
      const notes = [f.turned ? tr('{turned} turned round to fit', { turned: n(f.turned) }) : '', f.detached ? tr('{detached} kept on edges of their own', { detached: n(f.detached) }) : '', f.skipped ? tr('{skipped} broken faces left out', { skipped: n(f.skipped) }) : ''].filter(Boolean);
      const leftOut = left.length ? tr(' Left out: {left}.', { left: left.map((h) => tr('{name} ({copies} copies)', { name: h.name, copies: n(h.copies) })).join(', ') }) : '';
      const missing = result.missing ? tr(' {missing} placed {missing2|group was|groups were} missing from the file.', { missing: n(result.missing), missing2: result.missing }) : '';
      const tags = result.tags.length ? tr(', {tags} {tags|tag|tags}{extra}', { tags: result.tags.length, extra: result.tags.some((t) => t.hidden) ? tr(' ({tags} hidden: show them in the Tags panel)', { tags: result.tags.filter((t) => t.hidden).length }) : '' }) : '';
      this.controller.notify(tr('Imported {name}.skp: {total} faces{extra}{tags}{extra2}.{leftOut}{missing}', { name, total: n(f.total - f.skipped), extra: notes.length ? ` (${notes.join(', ')})` : '', tags, extra2: result.scenes.length ? tr(', {scenes} scenes', { scenes: result.scenes.length }) : '', leftOut, missing }));
    } finally {
      progress.close();
    }
  }

  /**
   * A DXF drawing: read, then asked about (units, curve detail, faces, layers), then brought in as
   * one group with a group per layer, and its texts and dimensions as labels.
   */
  private async importDrawing(fileName: string, bytes: Uint8Array): Promise<void> {
    const short = fileName.split(/[\\/]/).pop()!;
    // The DXF code loads the first time it is needed (its own small chunks).
    const [{ decodeDxf, DxfError, parseDxf }, { convertDxf }, { showDxfDialog }] = await Promise.all([import('../io/dxfFile'), import('../io/dxfImport'), import('./dxfDialog')]);
    let drawing;
    try {
      drawing = parseDxf(decodeDxf(bytes));
    } catch (e) {
      if (e instanceof DxfError) return this.controller.notify(e.message);
      throw e;
    }
    if (!drawing.curves.length && !drawing.faces.length && !drawing.texts.length && !drawing.dimensions.length) {
      this.controller.notify(tr('{short} has nothing VormCraft can bring in (no lines, curves, texts or 3D faces).', { short }));
      return;
    }
    const choice = await showDxfDialog(short, drawing);
    if (!choice) return;
    const progress = progressDialog(tr('Importing'), tr('Building {short}…', { short }));
    try {
      await new Promise((r) => setTimeout(r, 30));
      const result = convertDxf(drawing, choice, short.replace(/\.dxf$/i, ''));
      this.controller.importDrawing(result.root, result.labels, tr('Import {short}', { short }));
      const parts = [tr('{edges} edges', { edges: n(result.edges) }), tr('{faces} faces', { faces: n(result.faces) }), tr('{circles} true arcs and circles', { circles: n(result.circles) }), ...(result.labels.length ? [tr('{labels} texts and dimensions', { labels: n(result.labels.length) })] : [])];
      this.controller.notify(tr('Imported {short}: {parts}.', { short, parts: parts.join(', ') }));
    } finally {
      progress.close();
    }
  }

  async exportStl(): Promise<void> {
    // The whole model (every group too), wherever editing is.
    const model = this.controller.doc.allModels();
    const choice = await showExportDialog('STL', checkWatertightAll(model));
    if (!choice) return;
    await this.guard(async () => {
      const { data, triangles, keptDetail } = exportStl(model, choice);
      const written = await this.host.save(new Uint8Array(data), `${this.name}.stl`, STL_FILTER);
      const kept = keptDetail ? tr('. Curves in {keptDetail|one part were|# parts were} kept at their drawn detail: finer ones would have left gaps', { keptDetail }) : '';
      if (written) this.controller.notify(tr('Exported {name} ({triangles} triangles){kept}', { name: written.name, triangles: triangles.toLocaleString(), kept }));
    });
  }

  async exportObj(): Promise<void> {
    const model = this.controller.doc.allModels();
    const choice = await showExportDialog('OBJ', checkWatertightAll(model));
    if (!choice) return;
    await this.guard(async () => {
      const text = exportObj(model, choice, this.name);
      const written = await this.host.save(text, `${this.name}.obj`, OBJ_FILTER);
      if (written) this.controller.notify(tr('Exported {name}', { name: written.name }));
    });
  }

  /** File errors become a status-bar message instead of an uncaught rejection. */
  async guard(fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (err) {
      this.controller.error = err instanceof Error ? err.message : String(err);
      this.controller.onUpdate();
    }
  }
}

/** A count; Infinity (too many to count) reads "millions of". */
const n = (x: number) => (Number.isFinite(x) ? x.toLocaleString() : tr('millions of'));

/**
 * "VormCraft — Kitchen shelf •": the app first, then the file name ("Untitled" until saved), a •
 * while there are unsaved changes, and the time of an older version being previewed.
 */
export function windowTitle(name: string, dirty: boolean, viewing?: string): string {
  return `VormCraft — ${name}${dirty ? ' •' : ''}${viewing ? ` (viewing ${viewing})` : ''}`;
}
