import { parseDocument } from '../io/fileFormat';
import type { ToolController } from '../tools/ToolController';
import type { Viewer } from '../view/Viewer';
import { AutoSaver } from './autosave';
import type { BackupStore } from './backups';
import { confirmDialog, messageDialog } from './dialogs';
import type { FileCommands } from './fileCommands';
import { isTauri } from './files';
import { loadSettings, saveSettings, type Settings } from './settings';
import { showSettingsDialog } from './settingsDialog';
import { APP_VERSION, checkForUpdates, type UpdateHooks } from './updater';
import { graphicsChoice, setGraphicsChoice } from './graphics';
import type { LanguageCode } from '../i18n/languages';
import { leaveHandover, rememberLanguage, restart, takeHandover } from './language';
import { LINKS, linkTo } from './help';
import { maybeShowGraphicsTip, onLinux } from './graphicsTip';
import { describeLinuxGraphics, linuxGraphics } from './linuxGraphics';
import { installedWebApp, startOffline } from './webApp';
import { language, locale, tr } from '../i18n';

/**
 * Keeping work safe and the app current: settings, autosave and recovery after a crash, update
 * checks, and the About box. Created once at startup by main.ts.
 */
export class Lifecycle {
  settings: Settings = loadSettings();
  readonly autosave: AutoSaver;
  /** When the last autosave happened (for the status bar). */
  lastAutosave: number | null = null;
  private files!: FileCommands;

  constructor(
    private readonly controller: ToolController,
    private readonly viewer: Viewer,
    private readonly backups: BackupStore,
  ) {
    this.autosave = new AutoSaver(controller, () => ({ name: this.files.name, path: this.files.path }), backups, () => this.settings);
    this.autosave.onSaved = (time) => {
      this.lastAutosave = time;
      controller.onUpdate();
    };
    this.autosave.onError = (message) => controller.notify(message);
  }

  /** Byte limit for a design's history, from the settings. */
  get historyLimit(): number {
    return this.settings.historyLimitMB * 1024 * 1024;
  }

  /** Connect the file commands (they need the autosaver, and it needs their file name). */
  attach(files: FileCommands): void {
    this.files = files;
  }

  readonly updateHooks: UpdateHooks = {
    notify: (message) => this.controller.notify(message),
    beforeInstall: async () => {
      if (!this.controller.dirty) return true;
      const save = await confirmDialog(
        tr('Unsaved changes'),
        tr('Save your changes before updating?\n\nIf you do not, they are kept as a recovery copy and offered back when VormCraft opens again.'),
        tr('Save and update'),
        tr('Update without saving'),
      );
      if (save) await this.files.save();
      if (this.controller.dirty) await this.autosave.tick(true);
      return true;
    },
  };

  checkForUpdates(quiet = false): Promise<void> {
    return checkForUpdates(this.updateHooks, quiet);
  }

  async openSettings(): Promise<void> {
    const graphics = await graphicsChoice().catch(() => null);
    const result = await showSettingsDialog(this.settings, {
      defaultFolder: isTauri() ? await this.backups.describe() : tr('This browser’s storage'),
      version: APP_VERSION,
      checkForUpdates: () => void this.checkForUpdates(),
      graphics,
      graphicsInUse: (await this.graphicsNow()).renderer,
      resetWindow: isTauri()
        ? () =>
            void import('@tauri-apps/api/core')
              .then(({ invoke }) => invoke('reset_window'))
              .then(() => this.controller.notify(tr('The window is back to its first size and place')))
              .catch(() => this.controller.notify(tr('The window could not be reset')))
        : undefined,
    });
    if (!result) return;
    this.settings = result.settings;
    saveSettings(result.settings);
    this.autosave.start();
    this.controller.notify(tr('Settings saved'));
    if (result.language !== language()) rememberLanguage(result.language);
    if (result.graphics && result.graphics !== graphics) {
      await setGraphicsChoice(result.graphics);
      const now = await confirmDialog(tr('Restart to switch graphics card'), tr('VormCraft needs to restart to use the other graphics card.'), tr('Restart now'), tr('Later'));
      if (now && (await this.updateHooks.beforeInstall())) {
        const { relaunch } = await import('@tauri-apps/plugin-process');
        await relaunch();
      }
    }
    await this.switchLanguage(result.language);
  }

  /**
   * Restart into another language, at once and without a question: whoever is choosing may not
   * read the language in use. The design comes back as it was, saved or not (`resumeDesign`).
   */
  async switchLanguage(code: LanguageCode): Promise<void> {
    if (code === language()) return;
    rememberLanguage(code);
    this.controller.endPreview();
    const design = this.files.openDesign();
    const file = await this.autosave.handOver();
    if (file) leaveHandover({ file, design, camera: this.viewer.cameraView(), style: this.viewer.displayStyle() });
    else if (design.dirty || this.files.where().kind !== 'nowhere') {
      this.controller.notify(tr('Your changes could not be kept, so VormCraft did not restart. Save the design, then restart it yourself.'));
      return;
    }
    restart.underway = true;
    location.reload();
  }

  /**
   * The graphics the view runs on, for showing. The Linux app asks the shell, because WebKitGTK
   * hides the real name from WebGL (it says "Apple GPU"); `linux` is then true.
   */
  private async graphicsNow(): Promise<{ renderer: string; software: boolean; linux: boolean }> {
    const linux = await linuxGraphics();
    if (linux) return { renderer: describeLinuxGraphics(linux), software: linux.checked && linux.software, linux: true };
    return { ...this.viewer.graphicsInfo(), linux: false };
  }

  async about(): Promise<void> {
    const gpu = await this.graphicsNow();
    await messageDialog(
      tr('About VormCraft'),
      [
        [
          `VormCraft ${APP_VERSION}`,
          tr('A free, open-source push/pull 3D modeler.'),
          '',
          tr('Graphics: {renderer}{extra}', { renderer: gpu.renderer, extra: gpu.software && !gpu.linux ? tr(' (software: no hardware acceleration)') : '' }),
          tr('Running as: {extra}', { extra: isTauri() ? tr('desktop app') : installedWebApp() ? tr('installed web app (works offline)') : tr('web page') }),
          '',
          '',
        ].join('\n'),
        linkTo(LINKS.project, LINKS.project),
        tr('\nMIT licence. Privacy Policy and Terms of Use: Help menu, or '),
        linkTo(LINKS.privacy),
        tr(' and '),
        linkTo(LINKS.terms),
        '.\nContact: ',
        linkTo(LINKS.contact),
        tr('\n\nVormCraft is free and always will be. If it is useful to you, a small donation helps pay for the website and upkeep: Help → Support VormCraft ♥.'),
      ].map((part) => (typeof part === 'string' ? document.createTextNode(part) : part)),
    );
  }

  /**
   * Startup: warn about software rendering, open a file the app was started with (or offer to
   * recover unsaved work from last time), start autosave, then look for updates.
   */
  async start(): Promise<void> {
    // On Linux, let the view draw once first, so WebKit has opened its graphics device.
    if (onLinux() && isTauri()) await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const gpu = await this.graphicsNow();
    if (gpu.software) {
      await messageDialog(
        tr('Graphics acceleration is off'),
        tr('VormCraft is drawing without the graphics card{extra}, so it will be slow.\n\n{extra2}', { extra: gpu.linux ? '' : ` (${gpu.renderer})`, extra2: onLinux()
            ? tr('Installing or updating the graphics drivers usually fixes this (Mesa, or the driver from the graphics card’s maker).')
            : tr('Updating your graphics drivers usually fixes this. On a laptop with two graphics chips, you can also set VormCraft to "High performance" in Windows Settings → System → Display → Graphics.') }),
      );
    } else if (!isTauri()) {
      void maybeShowGraphicsTip(document.getElementById('viewport')!, gpu.renderer);
    }
    await startOffline();
    const resumed = await this.resumeDesign();
    const launched = resumed ? null : await this.launchFile();
    if (resumed) this.controller.onUpdate();
    else if (launched) await this.files.openPath(launched);
    else await this.offerRecovery();
    this.listenForOpenedFiles();
    this.autosave.start();
    if (this.settings.checkUpdates) setTimeout(() => void this.checkForUpdates(true), 3000);
  }

  /**
   * The installed web app on a computer (Chrome, Edge) can open .vorm files from the file manager:
   * the browser hands them over through `launchQueue`.
   */
  private listenForOpenedFiles(): void {
    const queue = (window as unknown as { launchQueue?: { setConsumer(fn: (p: { files: { getFile(): Promise<File> }[] }) => void): void } }).launchQueue;
    queue?.setConsumer(async (params) => {
      const handle = params.files[0];
      if (!handle) return;
      const file = await handle.getFile();
      await this.files.openBytes(file.name, new Uint8Array(await file.arrayBuffer()));
    });
  }

  /** The .vorm file double-clicked in Explorer to start the app (desktop), if any. */
  private async launchFile(): Promise<string | null> {
    if (!isTauri()) return null;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const f = await invoke<{ name: string; path: string } | null>('launch_file');
      return f?.path ?? null;
    } catch {
      return null;
    }
  }

  /** After a restart into another language: go on with the design that was open. False if there is none. */
  private async resumeDesign(): Promise<boolean> {
    const was = takeHandover();
    if (!was) return false;
    try {
      const doc = parseDocument(await this.autosave.takeOver(was.file, was.design.dirty));
      await this.files.resume(doc, was.design);
      this.viewer.setDisplayStyle(was.style);
      this.viewer.setCameraView(was.camera, 0);
      return true;
    } catch {
      return false; // The copy is offered back like any other unsaved work.
    }
  }

  /** Unsaved work left by a session that ended without saving: offer the newest back. */
  private async offerRecovery(): Promise<void> {
    let found;
    try {
      found = await this.autosave.recoverable();
    } catch {
      return;
    }
    const r = found[0];
    if (!r) return;
    const when = new Date(r.time).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });
    const more = found.length > 1 ? tr('\n\n({found} older unsaved {extra} also in the backup folder.)', { found: found.length - 1, extra: found.length === 2 ? tr('copy is') : tr('copies are') }) : '';
    const ok = await confirmDialog(
      tr('Recover unsaved work?'),
      tr('VormCraft closed without saving “{name}”. An autosaved copy from {when} can be opened.{more}\n\nIf you choose Not now, the copy stays in the backup folder for {keepBackupDays} days.', { name: r.name, when, more, keepBackupDays: this.settings.keepBackupDays }),
      tr('Recover'),
      tr('Not now'),
    );
    if (!ok) return;
    try {
      this.files.recovered(parseDocument(r.text), r.name, r.path);
      this.autosave.adopt(r);
      this.controller.notify(tr('Recovered “{name}” from {when}. Save it to keep it.', { name: r.name, when }));
    } catch (err) {
      this.controller.notify(tr('Could not recover that copy: {reason}', { reason: err instanceof Error ? err.message : String(err) }));
    }
  }
}
