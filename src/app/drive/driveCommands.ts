import { FILE_EXTENSION } from '../../io/fileFormat';
import { encodeVorm } from '../../io/vormFile';
import type { ToolController } from '../../tools/ToolController';
import type { MenuEntry } from '../../tools/contextMenu';
import { choiceDialog, confirmDialog, progressDialog, promptDialog } from '../dialogs';
import type { DriveSaving, FileCommands } from '../fileCommands';
import { isTauri } from '../files';
import type { Settings } from '../settings';
import { DriveAutosaveScheduler } from './driveAutosave';
import { folderLabel, showDriveBrowser, type DriveBrowserMode, type DriveBrowserSource } from './driveDialog';
import { DriveClash, DriveSession, readSettingsFile, writeSettingsFile, type KeyValueStore } from './driveSession';
import { showLoadSettingsDialog } from './settingsDialog';
import { applyPreferences, collectPreferences, deviceIdentity, guessDeviceName, renameDevice, type DeviceIdentity } from '../preferences';
import { APP_VERSION } from '../updater';
import { DesktopGoogleAuth, tauriSignIn } from './desktopAuth';
import { ChoosingGoogleAuth, DeviceGoogleAuth, deviceClient } from './deviceAuth';
import { askSignInWay, showDeviceCode } from './deviceSignInDialog';
import { SignInNeeded, WebGoogleAuth, type GoogleAuth } from './googleAuth';
import { DRIVE_IN_TESTING, DRIVE_TESTING_NOTE, driveShown } from './preview';
import { openLink } from '../help';
import { isUntitled, locale, tr } from '../../i18n';

const AUTOSAVE_KEY = 'vormcraft.drive.autosave';
const time = (t: number) => new Date(t).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });

function storage(): KeyValueStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** The page was just clicked or typed in (browsers only open a sign-in pop-up then). */
const userActive = () => (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive ?? true;

/** The web version's sign-in: Google's pop-up, and signing in with a phone if this build has its client. */
function webAuth(hint: string | undefined, store: KeyValueStore | null): GoogleAuth {
  const popup = new WebGoogleAuth(hint);
  const client = deviceClient();
  return client ? new ChoosingGoogleAuth(popup, new DeviceGoogleAuth(client, store, showDeviceCode), askSignInWay) : popup;
}

/**
 * Google Drive in the app (web version and Windows app): connect an account, save a design to VormCraft's
 * folder and open one from it (Ctrl+S then saves back there), and, if switched on, keep an
 * autosaved copy in VormCraft/Autosave. The design's own file is only written by Save.
 */
export class DriveCommands {
  readonly auth: GoogleAuth;
  readonly session: DriveSession;
  private readonly scheduler: DriveAutosaveScheduler;
  private readonly sessionKey = `session-${Date.now().toString(36)}`;
  private autosaveOn: boolean;
  private lastCopy: number | null = null;
  private problem: string | null = null;
  private uploading = false;

  constructor(
    private readonly files: FileCommands,
    private readonly controller: ToolController,
    private readonly settings: () => Settings,
  ) {
    const store = storage();
    this.session = new DriveSession(async (renew) => this.auth.source(userActive)(renew), store);
    this.auth = isTauri() ? new DesktopGoogleAuth(this.session.email || undefined) : webAuth(this.session.email || undefined, store);
    this.autosaveOn = store?.getItem(AUTOSAVE_KEY) === '1';
    this.scheduler = new DriveAutosaveScheduler((revision) => this.uploadCopy(revision));
    files.driveSaving = this.driveSaving;
    document.addEventListener('visibilitychange', this.onVisibility);
    // A design opened from Drive before this (a recovered one keeps no Drive file) shows its folders.
    void this.describeFolder();
  }

  private readonly driveSaving: DriveSaving = {
    connected: () => this.session.connected,
    save: () => this.save(),
    saveAs: () => this.saveAs(),
  };

  /** Leaving the page (closing the tab, switching away): send a waiting copy now. */
  private readonly onVisibility = () => {
    if (document.visibilityState === 'hidden') this.scheduler.flush();
  };

  /**
   * Google Drive was switched off in Settings: no copy waiting to upload is sent, and Save
   * writes to this device again. The sign-in is kept for when it is switched on again.
   */
  dispose(): void {
    this.scheduler.stop();
    if (this.files.driveSaving === this.driveSaving) this.files.driveSaving = null;
    document.removeEventListener('visibilitychange', this.onVisibility);
  }

  /**
   * Whether to offer Drive: unless switched off (see `driveShown`), and in the Windows app only
   * if it was built with VormCraft's desktop sign-in at Google.
   */
  static async available(): Promise<boolean> {
    if (!driveShown()) return false;
    if (!isTauri()) return true;
    try {
      return (await tauriSignIn().client()) !== null;
    } catch {
      return false;
    }
  }

  /** For the status bar: the autosaved copy, or what needs attention. */
  statusText(): string {
    if (this.problem) return tr('Google Drive: {problem}', { problem: this.problem });
    if (this.uploading) return tr('Google Drive: uploading…');
    if (this.autosaveOn && this.session.connected && this.lastCopy) return tr('Copy in Google Drive {lastCopy}', { lastCopy: time(this.lastCopy) });
    return '';
  }

  get needsAttention(): boolean {
    return this.problem !== null;
  }

  /** Call on every change: the autosaved copy follows the design. */
  changed(): void {
    if (!this.autosaveOn || !this.session.connected || this.controller.previewing) return;
    if (!this.controller.dirty) this.scheduler.settled(this.controller.revision);
    else this.scheduler.changed(this.controller.revision);
  }

  private async uploadCopy(revision: number): Promise<void> {
    if (revision !== this.controller.revision && !this.controller.dirty) return;
    const key = this.files.drive?.fileId ?? this.files.path ?? this.sessionKey;
    const history = this.settings().history;
    const bytes = encodeVorm(this.controller.doc, { history, undo: history ? this.controller.history.steps : undefined, savedBy: `VormCraft ${APP_VERSION}` });
    this.uploading = true;
    this.controller.onUpdate();
    try {
      await this.session.autosave(key, `${this.files.name} (autosave).${FILE_EXTENSION}`, bytes);
      this.lastCopy = Date.now();
      this.problem = null;
    } catch (err) {
      this.problem = err instanceof SignInNeeded ? tr('sign in again to keep the copy up to date (click the Drive button)') : tr('copy not uploaded ({reason}); trying again', { reason: err instanceof Error ? err.message : String(err) });
      throw err;
    } finally {
      this.uploading = false;
      this.controller.onUpdate();
    }
  }

  /** Sign in (choosing the account) and set up VormCraft's folder. */
  async connect(): Promise<boolean> {
    if (DRIVE_IN_TESTING && !(await confirmDialog(tr('Google Drive is in testing'), DRIVE_TESTING_NOTE, tr('Continue')))) return false;
    try {
      await this.auth.signIn(true);
      await this.session.connect();
      this.auth.remember(this.session.email);
      this.problem = null;
      this.controller.notify(tr('Google Drive connected: {email}. Designs go in the VormCraft folder.', { email: this.session.email }));
      return true;
    } catch (err) {
      this.fail(err);
      return false;
    }
  }

  async disconnect(): Promise<void> {
    const ok = await confirmDialog(tr('Disconnect Google Drive'), tr('VormCraft will stop using {email}\'s Google Drive and give back its permission. Your files stay in Google Drive.', { email: this.session.email }), tr('Disconnect'));
    if (!ok) return;
    this.scheduler.stop();
    await this.auth.signOut();
    this.session.disconnect();
    this.problem = null;
    this.lastCopy = null;
    this.files.drive = undefined;
    this.controller.notify(tr('Google Drive disconnected'));
  }

  private async ready(): Promise<boolean> {
    if (this.session.connected) return true;
    return this.connect();
  }

  /** What the Drive browser works on. */
  private browserSource(): DriveBrowserSource {
    const s = this.session;
    return {
      account: s.email,
      rootId: s.folderId,
      folders: (id) => s.folders(id),
      designs: (id) => s.list(id),
      everywhere: () => s.everywhere(),
      pathTo: (id) => s.pathTo(id),
      makeFolder: (name, parent) => s.makeFolder(name, parent),
      rename: (item, name, folder) => s.rename(item, name, folder),
      move: (item, to, folder) => s.move(item, to, folder),
      contents: (id) => s.contents(id),
      trash: (item) => s.trash(item),
      link: (id) => s.folderLink(id),
      designChanged: (file, trashed) => {
        if (trashed) return;
        this.files.driveFileChanged(file.id, file.name, file.parents?.[0]);
        void this.describeFolder();
      },
    };
  }

  private browse(mode: DriveBrowserMode, start: string) {
    return showDriveBrowser(this.browserSource(), mode, start);
  }

  /**
   * Save to Google Drive as a new file: pick the folder and the name. It starts in the open
   * design's folder, or for a new design in the folder last saved in on this device.
   */
  async saveAs(): Promise<void> {
    if (!(await this.ready())) return;
    const start = this.files.drive ? (this.files.drive.folderId ?? this.session.folderId) : this.session.lastFolderId;
    const picked = await this.browse({ kind: 'save', name: isUntitled(this.files.name) ? '' : this.files.name }, start);
    if (picked?.kind !== 'save') return;
    const name = picked.name;
    await this.files.guard(async () => {
      const progress = progressDialog(tr('Saving to Google Drive'), tr('Uploading {name}…', { name }));
      try {
        const bytes = this.files.bytesForSave();
        const fileName = `${name}.${FILE_EXTENSION}`;
        const { file, location } = picked.replace
          ? await this.session.update({ fileId: picked.replace.id, revision: undefined, folderId: picked.folderId }, fileName, bytes, true)
          : await this.session.create(fileName, bytes, picked.folderId);
        await this.files.savedElsewhere(file.name, location);
        await this.afterSave();
      } finally {
        progress.close();
      }
    });
  }

  /** Save a design that lives in Google Drive back to its file (Ctrl+S). */
  async save(replace = false): Promise<void> {
    const location = this.files.drive;
    if (!location) return this.saveAs();
    if (!(await this.ready())) return;
    this.controller.endPreview();
    let clash: DriveClash | null = null;
    await this.files.guard(async () => {
      const progress = progressDialog(tr('Saving to Google Drive'), tr('Uploading {name}…', { name: this.files.name }));
      try {
        const bytes = this.files.bytesForSave();
        const { file, location: next } = await this.session.update(location, `${this.files.name}.${FILE_EXTENSION}`, bytes, replace);
        await this.files.savedElsewhere(file.name, next);
        await this.afterSave();
      } catch (err) {
        if (err instanceof DriveClash) clash = err;
        else throw err;
      } finally {
        progress.close();
      }
    });
    if (clash) await this.resolveClash(clash);
  }

  private async resolveClash(clash: DriveClash): Promise<void> {
    const changed = new Date(clash.current.modifiedTime).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });
    const choice = await choiceDialog(
      tr('Changed in Google Drive'),
      tr('“{name}” in Google Drive was changed somewhere else ({changed}) since you opened it here.\n\nKeep both: your version is saved as a new file next to it.\nReplace: your version replaces the one in Drive (Drive keeps the old one in its version history).', { name: clash.current.name, changed }),
      [
        { label: tr('Replace'), value: 'replace' },
        { label: tr('Keep both'), value: 'both' },
      ],
    );
    if (choice === 'replace') await this.save(true);
    else if (choice === 'both') {
      await this.files.guard(async () => {
        const bytes = this.files.bytesForSave();
        const { file, location } = await this.session.create(`${this.files.name}.${FILE_EXTENSION}`, bytes, this.files.drive?.folderId);
        await this.files.savedElsewhere(file.name, location);
        await this.afterSave();
      });
    }
  }

  private async afterSave(): Promise<void> {
    this.problem = null;
    this.scheduler.settled(this.controller.revision);
    await this.describeFolder();
    this.files.announceSaved(tr('Saved to {whereText}', { whereText: this.files.whereText() }));
  }

  /** Look up the folders the open design's Drive file is in, to show where it is saved. */
  private async describeFolder(): Promise<void> {
    const location = this.files.drive;
    // Looked up once per folder (FileCommands forgets it when the design moves to another).
    if (!location || this.files.driveFolder !== undefined || !this.session.connected) return;
    try {
      const path = await this.session.pathTo(location.folderId ?? this.session.folderId);
      if (this.files.drive?.fileId !== location.fileId) return;
      this.files.driveFolder = folderLabel(path?.map((f) => f.name) ?? null);
      this.files.onTitleChange();
    } catch {
      // Only for showing where it is: the design is saved all the same.
    }
  }

  /** Open the folder the design is in, in Google Drive (in the browser). */
  showFolder(): void {
    const location = this.files.drive;
    if (!location || !this.session.connected) return;
    void openLink(this.session.folderLink(location.folderId ?? this.session.folderId));
  }

  async open(): Promise<void> {
    if (!(await this.ready())) return;
    if (!(await this.files.confirmDiscard())) return;
    await this.files.guard(async () => {
      const start = this.files.drive?.folderId ?? this.session.lastFolderId;
      const chosen = await this.browse({ kind: 'open' }, start);
      if (chosen?.kind !== 'open') return;
      const picked = chosen.file;
      const loading = progressDialog(tr('Opening from Google Drive'), tr('Downloading {name}…', { name: picked.name }));
      try {
        const { bytes, location } = await this.session.open(picked);
        await this.files.openFromDrive(picked.name, bytes, location);
        this.scheduler.settled(this.controller.revision);
        void this.describeFolder();
      } finally {
        loading.close();
      }
    });
  }

  async toggleAutosave(): Promise<void> {
    if (!this.autosaveOn && !(await this.ready())) return;
    this.autosaveOn = !this.autosaveOn;
    try {
      storage()?.setItem(AUTOSAVE_KEY, this.autosaveOn ? '1' : '0');
    } catch {
      // Just for this session.
    }
    if (this.autosaveOn) {
      this.controller.notify(tr('Autosaving a copy to Google Drive (VormCraft/Autosave) after each pause in your work. Your own file only changes when you save.'));
      this.changed();
    } else {
      this.scheduler.stop();
      this.controller.notify(tr('No longer autosaving a copy to Google Drive'));
    }
  }

  /** This device's id and name (made up the first time). */
  private device(store: KeyValueStore): DeviceIdentity {
    return deviceIdentity(store, () => guessDeviceName(navigator.userAgent, isTauri()), () => crypto.randomUUID());
  }

  /**
   * Save this device's settings to the settings file in VormCraft's folder, under a name for the
   * device (asked each time, starting with the last one). Other devices' settings are kept.
   */
  async saveSettings(): Promise<void> {
    const store = storage();
    if (!store || !(await this.ready())) return;
    const name = (await promptDialog(tr('Save settings to Google Drive'), tr('Name for this device'), this.device(store).name, tr('Save')))?.trim();
    if (!name) return;
    const device = renameDevice(store, this.device(store), name);
    await this.files.guard(async () => {
      const progress = progressDialog(tr('Google Drive'), tr('Saving this device’s settings…'));
      try {
        const { file, settings } = await readSettingsFile(this.session);
        settings.devices[device.id] = { name, saved: Date.now(), app: APP_VERSION, settings: collectPreferences(store) };
        await writeSettingsFile(this.session, file, settings);
      } finally {
        progress.close();
      }
      this.controller.notify(tr('Settings saved to Google Drive as “{name}”', { name }));
    });
  }

  /**
   * Load settings saved in Google Drive onto this device (this device's own, or another's), or
   * delete a device's saved settings. Loaded settings take full effect after a restart.
   */
  async loadSettings(): Promise<void> {
    const store = storage();
    if (!store || !(await this.ready())) return;
    const device = this.device(store);
    await this.files.guard(async () => {
      const progress = progressDialog(tr('Google Drive'), tr('Looking for saved settings…'));
      let found;
      try {
        found = await readSettingsFile(this.session);
      } finally {
        progress.close();
      }
      const choice = await showLoadSettingsDialog(found.settings.devices, device.id);
      if (!choice) return;
      if ('delete' in choice) {
        const d = found.settings.devices[choice.delete];
        if (!(await confirmDialog(tr('Delete saved settings'), tr('Delete the settings saved for “{name}” from Google Drive? That device keeps its own settings.', { name: d.name }), tr('Delete')))) return;
        delete found.settings.devices[choice.delete];
        await writeSettingsFile(this.session, found.file, found.settings);
        this.controller.notify(tr('Saved settings for “{name}” deleted from Google Drive', { name: d.name }));
        return;
      }
      const d = found.settings.devices[choice.load];
      const failed = applyPreferences(store, d.settings);
      if (failed.length) {
        this.controller.error = tr('Some settings from “{name}” could not be stored on this device ({failed} of them): the browser refused them, perhaps because its storage is full.', { name: d.name, failed: failed.length });
        this.controller.onUpdate();
      } else this.controller.notify(tr('Settings from “{name}” loaded', { name: d.name }));
      const restart = await confirmDialog(tr('Settings loaded'), tr('The settings from “{name}” are on this device now. Restart VormCraft to use them all?', { name: d.name }), tr('Restart now'), tr('Later'));
      if (restart && (await this.files.confirmLeave())) location.reload();
    });
  }

  /** The Google Drive button's menu. */
  menu(): MenuEntry[] {
    if (!this.session.connected) {
      return [
        { label: tr('Connect Google Drive…'), run: () => void this.connect() },
        'separator',
        { label: tr('Save to Google Drive…'), run: () => void this.saveAs() },
        { label: tr('Open from Google Drive…'), run: () => void this.open() },
        'separator',
        { label: tr('Save This Device’s Settings to Google Drive…'), run: () => void this.saveSettings() },
        { label: tr('Load Settings from Google Drive…'), run: () => void this.loadSettings() },
      ];
    }
    const inDrive = this.files.drive !== undefined;
    const folder = this.session.folderUrl;
    return [
      ...(this.problem ? [{ label: tr('Sign in again'), run: () => void this.reauthorize() } as MenuEntry, 'separator' as const] : []),
      ...(inDrive ? [{ label: tr('Save to Google Drive'), shortcut: 'Ctrl+S', run: () => void this.save() } as MenuEntry] : []),
      { label: inDrive ? tr('Save as a New File in Google Drive…') : tr('Save to Google Drive…'), run: () => void this.saveAs() },
      { label: tr('Open from Google Drive…'), run: () => void this.open() },
      'separator',
      { label: tr('{extra}Autosave a Copy to Google Drive', { extra: this.autosaveOn ? '✓ ' : '' }), run: () => void this.toggleAutosave() },
      ...(folder ? [{ label: tr('Show the VormCraft Folder in Google Drive'), run: () => void openLink(folder) } as MenuEntry] : []),
      'separator',
      { label: tr('Save This Device’s Settings to Google Drive…'), run: () => void this.saveSettings() },
      { label: tr('Load Settings from Google Drive…'), run: () => void this.loadSettings() },
      'separator',
      { label: tr('Disconnect {email}', { email: this.session.email }), run: () => void this.disconnect() },
    ];
  }

  /** After the token ran out: sign in again (from a click) and send the waiting copy. */
  private async reauthorize(): Promise<void> {
    try {
      await this.auth.signIn(false);
      this.problem = null;
      this.scheduler.flush();
      this.controller.onUpdate();
    } catch (err) {
      this.fail(err);
    }
  }

  private fail(err: unknown): void {
    this.controller.error = err instanceof Error ? err.message : String(err);
    this.controller.onUpdate();
  }
}
