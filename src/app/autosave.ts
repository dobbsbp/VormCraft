import { serializeDocument } from '../io/fileFormat';
import { hashText } from '../io/versions';
import type { ToolController } from '../tools/ToolController';
import type { BackupStore } from './backups';
import type { Settings } from './settings';
import { isUntitled, tr } from '../i18n';

const SUFFIX = '.autosave.vorm';
const DAY = 24 * 3600_000;

/** What an autosaved copy says about the design it came from. */
export interface AutosaveInfo {
  /** The design's name (file name without extension, or Untitled). */
  name: string;
  /** Where the design is saved, if it has been. */
  path?: string;
  time: number;
}

/** An autosaved copy that can be recovered (left by a session that did not save or discard). */
export interface Recoverable extends AutosaveInfo {
  file: string;
  text: string;
}

/**
 * Autosave: every few minutes (Settings), if the design changed, record a version in its history
 * and write a recovery copy to the backup folder. The design's own file is never touched. The
 * copy is removed once the design is saved or its changes are discarded, so a copy still there
 * at startup means unsaved work to offer back.
 */
export class AutoSaver {
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastRevision = -1;
  /** This session's copy (named after the design, so a recovered design keeps using its copy). */
  private file: string | null = null;
  private readonly session = Date.now().toString(36);
  /** Called after each autosave (time) or failure (message). */
  onSaved: (time: number) => void = () => {};
  onError: (message: string) => void = () => {};

  constructor(
    private readonly controller: ToolController,
    private readonly design: () => { name: string; path?: string },
    private readonly store: BackupStore,
    private readonly settings: () => Settings,
    private readonly now: () => number = Date.now,
  ) {}

  /** (Re)start the timer from the current settings. */
  start(): void {
    this.stop();
    const s = this.settings();
    if (!s.autosave) return;
    this.timer = setInterval(() => void this.tick(), s.autosaveMinutes * 60_000);
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** The copy's file name for the current design. */
  private fileName(): string {
    const { name, path } = this.design();
    const safe = name.replace(/[^\w\- ]+/g, '_').slice(0, 60) || tr('Untitled');
    return `${safe}-${hashText(path ?? this.session).replace(/-/g, '')}${SUFFIX}`;
  }

  /**
   * Autosave now if anything changed since the last one. `force`: write the recovery copy even
   * if autosave is switched off (before installing an update). Returns whether it saved.
   */
  async tick(force = false): Promise<boolean> {
    const c = this.controller;
    const s = this.settings();
    if ((!s.autosave && !force) || c.previewing || !c.dirty || (!force && c.revision === this.lastRevision)) return false;
    const revision = c.revision;
    try {
      if (s.history) c.recordVersion('auto', s.historyLimitMB * 1024 * 1024);
      const time = this.now();
      const name = this.fileName();
      const design = this.design();
      // Never named: kept in English, so a copy recovered in another language is named in that one.
      const info: AutosaveInfo = { ...design, name: !design.path && isUntitled(design.name) ? 'Untitled' : design.name, time };
      const file = JSON.parse(serializeDocument(c.doc, { history: s.history, undo: s.history ? c.history.steps : undefined }));
      file.autosave = info;
      await this.store.write(name, JSON.stringify(file));
      // Renamed or saved elsewhere since the last copy: the old copy is not needed any more.
      if (this.file && this.file !== name) await this.store.remove(this.file);
      this.file = name;
      this.lastRevision = revision;
      this.onSaved(time);
      return true;
    } catch (err) {
      this.onError(tr('Autosave failed: {reason}', { reason: err instanceof Error ? err.message : String(err) }));
      return false;
    }
  }

  /**
   * Keep the whole design, saved or not, to go on with after a restart into another language: with
   * its history and undo steps, whatever Settings say about files. Returns the copy's file name,
   * or null if it could not be kept.
   */
  async handOver(): Promise<string | null> {
    const c = this.controller;
    try {
      const name = this.fileName();
      const file = JSON.parse(serializeDocument(c.doc, { history: true, undo: c.history.steps }));
      file.autosave = { ...this.design(), time: this.now() } satisfies AutosaveInfo;
      await this.store.write(name, JSON.stringify(file));
      if (this.file && this.file !== name) await this.store.remove(this.file).catch(() => {});
      this.file = name;
      return name;
    } catch {
      return null;
    }
  }

  /** The copy `handOver` kept, read back. `keep`: the design has unsaved changes, so it stays as its recovery copy. */
  async takeOver(file: string, keep: boolean): Promise<string> {
    const text = await this.store.read(file);
    if (keep) this.file = file;
    else await this.store.remove(file).catch(() => {});
    return text;
  }

  /** The design was saved or its changes discarded: its recovery copy is not needed. */
  async clear(): Promise<void> {
    await this.discarding()();
  }

  /**
   * The design's changes are about to be discarded: what removes its recovery copy, named as it
   * is now. Called once another design has replaced it, so cancelling New or Open (or an Open
   * that fails) keeps the copy.
   */
  discarding(): () => Promise<void> {
    const names = new Set([this.file, this.fileName()].filter((n): n is string => n !== null));
    return async () => {
      if (this.file !== null && names.has(this.file)) this.file = null;
      this.lastRevision = this.controller.revision;
      for (const n of names) await this.store.remove(n).catch(() => {});
    };
  }

  /**
   * Copies left by earlier sessions (newest first), after deleting those older than the
   * keep-for setting. Copies that cannot be read are skipped.
   */
  async recoverable(): Promise<Recoverable[]> {
    const keepFor = this.settings().keepBackupDays * DAY;
    const out: Recoverable[] = [];
    for (const e of await this.store.list()) {
      if (!e.name.endsWith(SUFFIX)) continue;
      if (this.now() - e.modified > keepFor) {
        await this.store.remove(e.name).catch(() => {});
        continue;
      }
      try {
        const text = await this.store.read(e.name);
        const info = JSON.parse(text).autosave as AutosaveInfo | undefined;
        out.push({ file: e.name, text, name: !info || (!info.path && isUntitled(info.name)) ? tr('Untitled') : info.name, path: info?.path, time: info?.time ?? e.modified });
      } catch {
        // Unreadable: leave it for the user to look at.
      }
    }
    return out.sort((a, b) => b.time - a.time);
  }

  /** Continue with a recovered copy: later autosaves replace it, and saving removes it. */
  adopt(r: Recoverable): void {
    this.file = r.file;
  }

  /** Throw away a recovered copy the user does not want. */
  async discard(r: Recoverable): Promise<void> {
    await this.store.remove(r.file);
  }
}
