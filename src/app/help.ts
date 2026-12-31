import type { MenuEntry } from '../tools/contextMenu';
import { isTauri } from './files';
import { KEY_BINDINGS } from './keymap';
import { APP_VERSION } from './updater';
import { tr } from '../i18n';

export const LINKS = {
  project: 'https://github.com/dobbsbp/VormCraft',
  releaseNotes: `https://github.com/dobbsbp/VormCraft/releases/tag/v${APP_VERSION}`,
  newIssue: 'https://github.com/dobbsbp/VormCraft/issues/new',
  /** Donations (GitHub Sponsors). */
  support: 'https://github.com/sponsors/dobbsbp',
  /** The newest desktop app (the Windows installer and the Linux AppImages). */
  windowsApp: 'https://github.com/dobbsbp/VormCraft/releases/latest',
  /** The pages around the app (public/about, public/privacy, public/terms). */
  about: 'https://vormcraft.app/about/',
  privacy: 'https://vormcraft.app/privacy/',
  terms: 'https://vormcraft.app/terms/',
  contact: 'mailto:info@vormcraft.app',
};

/** Open a web page in the user's browser (the desktop app hands it to the system). */
export async function openLink(url: string): Promise<void> {
  if (isTauri()) {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(url);
  } else window.open(url, '_blank', 'noopener');
}

/**
 * A link to show in a window (About): web pages open in a new tab, an e-mail address in the mail
 * program; the desktop app hands both to the system, as `openLink` does.
 */
export function linkTo(url: string, text = url.replace(/^(https:\/\/|mailto:)/, '').replace(/\/$/, '')): HTMLAnchorElement {
  const a = document.createElement('a');
  a.href = url;
  a.textContent = text;
  if (url.startsWith('https:')) {
    a.target = '_blank';
    a.rel = 'noopener';
  }
  if (isTauri())
    a.addEventListener('click', (e) => {
      e.preventDefault();
      void openLink(url);
    });
  return a;
}

/** Shortcuts that are not in the key map (Ctrl combinations and fixed keys). */
const OTHER_KEYS: [string, string][] = [
  ['Ctrl+N / Ctrl+O', tr('New / Open')],
  ['Ctrl+S / Ctrl+Shift+S', tr('Save / Save As')],
  ['Ctrl+Z / Ctrl+Y', tr('Undo / Redo')],
  ['Ctrl+A', tr('Select everything in the model')],
  ['Ctrl+G', tr('Make Group')],
  ['Ctrl+H / Ctrl+Shift+H', tr('Hide the selection (or unhide it, if only hidden things are selected) / Unhide all (in the open group, only there)')],
  ['Ctrl+Alt+H', tr('Unhide the last hide')],
  [tr('Shift (Rectangle, Circle, Polygon)'), tr('Keep the shape on the face it starts on, instead of drawing it through other shapes')],
  [tr('Delete##key'), tr('Erase the selection')],
  ['Esc', tr('Cancel; clear the selection; close a group; leave an earlier version')],
  ['Page Down / Page Up', tr('Next / previous scene')],
  ['Ctrl', tr('Copy in Move and Rotate; new starting face in Push/Pull; keep the cut-away shapes in Subtract (+ on the cursor)')],
  ['F1', tr('This list')],
];

const MOUSE: [string, string][] = [
  [tr('Left button'), tr('The active tool')],
  [tr('Middle-drag'), tr('Orbit')],
  [tr('Right-drag'), tr('Pan')],
  [tr('Right-click'), tr('Menu for what is under the cursor')],
  [tr('Double-click / triple-click'), tr('A face with its edges / everything joined to the line or face')],
  [tr('Double middle-click'), tr('Re-centre the view')],
  [tr('Wheel'), tr('Zoom toward the cursor')],
];

/** The keyboard and mouse reference (from the live key map, so it never goes out of date). */
export function showShortcuts(): void {
  const dlg = document.createElement('dialog');
  dlg.className = 'modal shortcuts';
  const form = document.createElement('form');
  form.method = 'dialog';
  const h = document.createElement('h2');
  h.textContent = tr('Keyboard and mouse');
  const table = (rows: [string, string][]) => {
    const t = document.createElement('table');
    for (const [key, what] of rows) {
      const tr = t.insertRow();
      const k = tr.insertCell();
      const kbd = document.createElement('kbd');
      kbd.textContent = key;
      k.append(kbd);
      tr.insertCell().textContent = what;
    }
    return t;
  };
  const keys: [string, string][] = KEY_BINDINGS.filter((b) => b.action.type !== 'unavailable').map((b) => [b.label, b.name]);
  const cols = document.createElement('div');
  cols.className = 'shortcut-columns';
  const half = Math.ceil(keys.length / 2);
  cols.append(table(keys.slice(0, half)), table(keys.slice(half)));
  const more = document.createElement('div');
  more.className = 'shortcut-columns';
  more.append(table(OTHER_KEYS), table(MOUSE));
  const buttons = document.createElement('div');
  buttons.className = 'buttons';
  const ok = document.createElement('button');
  ok.type = 'submit';
  ok.className = 'primary';
  ok.textContent = tr('Close');
  buttons.append(ok);
  const note = document.createElement('p');
  note.className = 'note';
  note.textContent = tr('Every tool and command can also be found by name: press Shift+S and type.');
  form.append(h, cols, more, note, buttons);
  dlg.append(form);
  document.body.append(dlg);
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    close();
  });
  dlg.addEventListener('cancel', close);
  dlg.showModal();
}

/** The Help menu (toolbar "?" button). */
export function helpMenu(actions: { checkForUpdates(): void; about(): void; support(): void; translation: (() => void) | null }): MenuEntry[] {
  return [
    { label: tr('Keyboard and Mouse'), shortcut: 'F1', run: showShortcuts },
    { label: tr('What’s New in This Version'), run: () => void openLink(LINKS.releaseNotes) },
    { label: tr('Check for Updates…'), run: actions.checkForUpdates },
    'separator',
    { label: tr('Report a Problem or Idea…'), run: () => void openLink(LINKS.newIssue) },
    ...(actions.translation ? [{ label: tr('Improve This Translation…'), run: actions.translation }] : []),
    { label: tr('VormCraft on GitHub'), run: () => void openLink(LINKS.project) },
    { label: tr('Support VormCraft ♥'), run: actions.support },
    'separator',
    { label: tr('Privacy Policy'), run: () => void openLink(LINKS.privacy) },
    { label: tr('Terms of Use'), run: () => void openLink(LINKS.terms) },
    { label: tr('About VormCraft'), run: actions.about },
  ];
}
