import { isTauri } from './files';
import { GRAPHICS_LABELS, type GraphicsChoice } from './graphics';
import { DRIVE_IN_TESTING, driveShown, setDriveShown } from './drive/preview';
import { classifyGpu, onWindows, switchHelp } from './graphicsTip';
import { cleanSettings, DEFAULT_SETTINGS, type Settings } from './settings';
import { language, tr, trAttr } from '../i18n';
import type { LanguageCode } from '../i18n/languages';
import { languageChoices } from './language';

export interface SettingsContext {
  /** Where backups go now (shown when the folder is the default). */
  defaultFolder: string;
  /** The app version, e.g. "0.2.0". */
  version: string;
  /** "Check now" for updates. */
  checkForUpdates: () => void;
  /** The graphics card choice (null where it cannot be chosen: the web version). */
  graphics: GraphicsChoice | null;
  /** The graphics card in use now (for showing). */
  graphicsInUse: string;
  /** Put the desktop window back to its first size and place (desktop only). */
  resetWindow?: () => void;
}

export interface SettingsResult {
  settings: Settings;
  graphics: GraphicsChoice | null;
  language: LanguageCode;
}

/** The Settings dialog. Resolves to the new settings (and graphics choice), or null if cancelled. */
export function showSettingsDialog(current: Settings, ctx: SettingsContext): Promise<SettingsResult | null> {
  const desktop = isTauri();
  const dlg = document.createElement('dialog');
  dlg.className = 'modal settings';
  dlg.innerHTML = `
    <form method="dialog">
      <h2>${tr('Settings')}</h2>
      <fieldset>
        <legend>${tr('Language')}</legend>
        <label class="row"><select name="language" aria-label="${trAttr('Language')}">${languageChoices().map((l) => `<option value="${l.code}" lang="${l.code}"${l.code === language() ? ' selected' : ''}>${l.label}</option>`).join('')}</select></label>
        <p class="note">${tr('Beta: no one who speaks the language has checked it yet. Names you have given and designs already saved are not changed.')}</p>
      </fieldset>
      <fieldset>
        <legend>${tr('Autosave')}</legend>
        <label class="row"><input type="checkbox" name="autosave"> ${tr('Autosave every {field2} minutes when something changed', { field2: `<input type="number" name="minutes" min="0.5" max="60" step="0.5">` })}</label>
        <label class="row stack">${tr('Backup folder')}
          <span class="folder"><input type="text" name="folder" readonly><button type="button" value="browse">${tr('Browse…')}</button><button type="button" value="default">${tr('Default')}</button></span>
        </label>
        <label class="row">${tr('Delete backups that were never recovered after {field} days', { field: `<input type="number" name="days" min="1" max="365" step="1">` })}</label>
        <p class="note">${tr('Autosave never changes your own file: it keeps a recovery copy in the backup folder, offered back if VormCraft closes without saving.')}</p>
      </fieldset>
      <fieldset>
        <legend>${tr('History')}</legend>
        <label class="row"><input type="checkbox" name="history"> ${tr('Keep a version history in each design, up to {field2} MB', { field2: `<input type="number" name="limit" min="1" max="1000" step="1">` })}</label>
        <p class="note">${tr('Versions are kept each time the design is autosaved or saved, compressed, in the .vorm file. Older ones are thinned out (all of the last day, then one an hour, then one a day). The last 100 undo steps are kept in the file too, so Undo works after reopening. Use History to go back to a version; use “Save a Copy Without History” to share a design without either.')}</p>
      </fieldset>
      <fieldset>
        <legend>${tr('Google Drive')}</legend>
        <label class="row"><input type="checkbox" name="drive"> ${tr('Show Google Drive saving')}</label>
        <p class="note">${DRIVE_IN_TESTING ? tr('While Google is still verifying VormCraft, only accounts on its test list can sign in. It will work for everyone once Google has verified VormCraft.') : tr('Save and open designs in your own Google Drive. VormCraft can only see the files it saved or that you opened with it.')}</p>
      </fieldset>
      <fieldset class="graphics">
        <legend>${tr('Graphics card')}</legend>
        ${(Object.keys(GRAPHICS_LABELS) as GraphicsChoice[]).map((g) => `<label class="row"><input type="radio" name="graphics" value="${g}"> ${GRAPHICS_LABELS[g]}</label>`).join('')}
        <p class="note">${tr('In use now: {span}. A change takes effect when VormCraft restarts.', { span: `<span class="gpu"></span>` })}</p>
      </fieldset>
      ${desktop && ctx.resetWindow ? `<fieldset>
        <legend>${tr('Window')}</legend>
        <p class="row note">${tr('VormCraft opens as you left it: maximised, full screen, or at the size and place it had.')} <button type="button" value="window">${tr('Reset window size and position')}</button></p>
      </fieldset>` : ''}
      <fieldset>
        <legend>${tr('Updates')}</legend>
        <label class="row"><input type="checkbox" name="updates"> ${tr('Check for a newer version when VormCraft starts')}</label>
        <p class="row note">${tr('This is VormCraft')} <span class="version"></span>. <button type="button" value="check">${tr('Check now')}</button></p>
      </fieldset>
      <div class="buttons">
        <button type="button" value="reset">${tr('Defaults')}</button>
        <span class="spacer"></span>
        <button type="button" value="cancel">${tr('Cancel')}</button>
        <button type="submit" value="ok" class="primary">${tr('Save')}</button>
      </div>
    </form>`;
  const form = dlg.querySelector('form')!;
  const input = (name: string) => form.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  let folder = current.backupFolder;
  const fill = (s: Settings) => {
    input('autosave').checked = s.autosave;
    input('minutes').value = String(s.autosaveMinutes);
    input('days').value = String(s.keepBackupDays);
    input('history').checked = s.history;
    input('limit').value = String(s.historyLimitMB);
    input('updates').checked = s.checkUpdates;
    folder = s.backupFolder;
    input('folder').value = folder ?? tr('{defaultFolder} (default)', { defaultFolder: ctx.defaultFolder });
  };
  fill(current);
  input('drive').checked = driveShown();
  dlg.querySelector('.version')!.textContent = ctx.version;
  dlg.querySelector('.gpu')!.textContent = ctx.graphicsInUse;
  const graphicsBox = dlg.querySelector<HTMLFieldSetElement>('fieldset.graphics')!;
  if (ctx.graphics === null) {
    // The web version (the browser picks the graphics card) or the Linux app (the system does).
    graphicsBox.querySelectorAll('label').forEach((l) => l.remove());
    const note = graphicsBox.querySelector<HTMLElement>('.note')!;
    const kind = classifyGpu(ctx.graphicsInUse);
    note.textContent = tr('In use now: {graphicsInUse}{extra}. {extra2}', { graphicsInUse: ctx.graphicsInUse, extra: desktop ? '' : kind === 'integrated' ? tr(' (built-in graphics)') : kind === 'dedicated' ? tr(' (graphics card)') : '', extra2: desktop ? tr('The system chooses the graphics card for VormCraft.') : tr('In the web version the browser chooses the graphics card{extra}', { extra: onWindows() ? tr('; Windows decides which one the browser gets.') : '.' }) });
    if (onWindows() && !desktop) {
      const intro = document.createElement('p');
      intro.className = 'note';
      intro.textContent = tr('To use a faster graphics card:');
      const help = switchHelp();
      help.classList.add('note');
      graphicsBox.append(intro, help);
    }
  }
  const setGraphics = (g: GraphicsChoice | null) => {
    graphicsBox.querySelectorAll<HTMLInputElement>('input[name="graphics"]').forEach((r) => (r.checked = r.value === g));
  };
  setGraphics(ctx.graphics);
  const browse = form.querySelector<HTMLButtonElement>('button[value="browse"]')!;
  const useDefault = form.querySelector<HTMLButtonElement>('button[value="default"]')!;
  browse.disabled = useDefault.disabled = !desktop;
  browse.addEventListener('click', async () => {
    const dialog = await import('@tauri-apps/plugin-dialog');
    const picked = await dialog.open({ directory: true, multiple: false, defaultPath: folder ?? undefined, title: tr('Folder for autosaved backups') });
    if (typeof picked === 'string') {
      folder = picked;
      input('folder').value = picked;
    }
  });
  useDefault.addEventListener('click', () => {
    folder = null;
    input('folder').value = `${ctx.defaultFolder} (default)`;
  });
  form.querySelector('button[value="check"]')!.addEventListener('click', () => ctx.checkForUpdates());
  form.querySelector('button[value="window"]')?.addEventListener('click', () => ctx.resetWindow?.());
  form.querySelector('button[value="reset"]')!.addEventListener('click', () => {
    fill(DEFAULT_SETTINGS);
    if (ctx.graphics !== null) setGraphics('high');
  });
  document.body.append(dlg);

  return new Promise((resolve) => {
    const finish = (v: SettingsResult | null) => {
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    form.querySelector('button[value="cancel"]')!.addEventListener('click', () => finish(null));
    dlg.addEventListener('cancel', () => finish(null));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      setDriveShown(input('drive').checked);
      const picked = graphicsBox.querySelector<HTMLInputElement>('input[name="graphics"]:checked');
      finish({
        language: form.querySelector<HTMLSelectElement>('select[name="language"]')!.value as LanguageCode,
        graphics: ctx.graphics === null ? null : ((picked?.value as GraphicsChoice | undefined) ?? ctx.graphics),
        settings: cleanSettings({
          autosave: input('autosave').checked,
          autosaveMinutes: Number(input('minutes').value),
          backupFolder: folder,
          keepBackupDays: Number(input('days').value),
          history: input('history').checked,
          historyLimitMB: Number(input('limit').value),
          checkUpdates: input('updates').checked,
        }),
      });
    });
    dlg.showModal();
  });
}
