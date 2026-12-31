import { confirmDialog, messageDialog, progressDialog } from './dialogs';
import { renderNotes } from './releaseNotes';
import { isTauri } from './files';
import { checkWebUpdate } from './webApp';
import { tr } from '../i18n';

export const APP_VERSION = __APP_VERSION__;

export interface UpdateHooks {
  notify(message: string): void;
  /** Before installing: make sure no work is lost (save, or at least an autosave copy). */
  beforeInstall(): Promise<boolean>;
}

/** A plain-language reason the check failed. */
export function updateErrorMessage(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  // The newest release has no download for this system (Linux before the first stable release with it).
  if (/platform .* not found/i.test(text)) return tr('There is no newer version for this computer yet.');
  // An AppImage replaces itself, so it must be somewhere the person can write to.
  if (/permission denied|read-only file system|os error (13|30)/i.test(text)) return tr('VormCraft could not replace its own file. Move the VormCraft AppImage to a folder you can change, such as your home folder or ~/Applications, and try again.');
  if (/404|valid release json|not found/i.test(text)) return tr('No release has been published on GitHub yet.');
  if (/dns|connect|network|timed? ?out|offline|resolve|request/i.test(text)) return tr('GitHub could not be reached. Check your internet connection and try again.');
  if (/signature/i.test(text)) return tr('The update’s signature did not match, so it was not installed.');
  return text;
}

/**
 * Look for a newer version on GitHub (the desktop app's updater reads the latest release's
 * latest.json, and only installs downloads signed with our key). If there is one, show its notes
 * and offer to install and restart. `quiet` (at startup): say nothing unless there is an update;
 * otherwise the check shows a progress window and always says what it found.
 */
export async function checkForUpdates(hooks: UpdateHooks, quiet = false): Promise<void> {
  // The web version updates from its website instead.
  if (!isTauri()) return checkWebUpdate(hooks, APP_VERSION, quiet);
  let progress = quiet ? null : progressDialog(tr('Checking for updates'), tr('Looking for a newer version of VormCraft on GitHub…'));
  try {
    const { check } = await import('@tauri-apps/plugin-updater');
    const update = await check({ timeout: 30_000 });
    progress?.close();
    progress = null;
    if (!update) {
      if (!quiet) await messageDialog(tr('You’re up to date'), tr('VormCraft {APP_VERSION} is the latest version.', { APP_VERSION }));
      return;
    }
    const notes = (update.body ?? '').trim();
    const after = document.createElement('p');
    after.textContent = tr('VormCraft will close, update and open again.');
    const install = await confirmDialog(
      tr('VormCraft {version} is available', { version: update.version }),
      tr('You have {APP_VERSION}.{extra}', { APP_VERSION, extra: notes ? tr(' What’s new:') : '' }),
      tr('Install and restart'),
      tr('Later'),
      [...(notes ? [renderNotes(notes)] : []), after],
    );
    if (!install || !(await hooks.beforeInstall())) return;
    progress = progressDialog(tr('Updating to {version}', { version: update.version }), tr('Downloading…'));
    let total = 0;
    let got = 0;
    await update.downloadAndInstall((e) => {
      if (e.event === 'Started') total = e.data.contentLength ?? 0;
      else if (e.event === 'Progress') {
        got += e.data.chunkLength;
        progress?.set(total ? tr('Downloading… {round}%', { round: Math.round((got / total) * 100) }) : tr('Downloading…'));
      } else progress?.set(tr('Installing… VormCraft will restart.'));
    });
    const { relaunch } = await import('@tauri-apps/plugin-process');
    await relaunch();
  } catch (err) {
    progress?.close();
    // At startup a failed check (offline, say) is not worth interrupting anyone for.
    if (!quiet) await messageDialog(tr('Could not check for updates'), updateErrorMessage(err));
  }
}
