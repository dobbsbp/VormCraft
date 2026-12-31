import type { CameraView, DisplayStyle } from '../doc/Scenes';
import { language, tr } from '../i18n';
import { isBeta, LANGUAGE_KEY, LANGUAGES, type LanguageCode } from '../i18n/languages';
import type { OpenDesign } from './fileCommands';
import { LINKS, openLink } from './help';
import { APP_VERSION } from './updater';

/** The Beta language this device has been told about, so it is said once. */
const TOLD_KEY = 'vormcraft.language.betaTold';

const available = new Set<string>(['en', ...Object.keys(import.meta.glob('../i18n/locales/*.json')).map((p) => /([a-z]+)\.json$/.exec(p)![1])]);

/** The languages this version has, for the list in Settings. */
export const languageChoices = () => LANGUAGES.filter((l) => available.has(l.code)).map((l) => ({ code: l.code, label: isBeta(l.code) ? `${l.name} (Beta)` : l.name }));

export function rememberLanguage(code: LanguageCode): void {
  try {
    localStorage.setItem(LANGUAGE_KEY, code);
  } catch {
    // Storage blocked: the computer's language again next time.
  }
}

/** Kept over a restart into another language, for this tab or window only. */
const HANDOVER_KEY = 'vormcraft.language.handover';

/** What was open before a restart into another language: the kept copy, its place, and the view. */
export interface Handover {
  file: string;
  design: OpenDesign;
  camera: CameraView;
  style: DisplayStyle;
}

export function leaveHandover(h: Handover): void {
  try {
    sessionStorage.setItem(HANDOVER_KEY, JSON.stringify(h));
  } catch {
    // Storage blocked: the kept copy is offered back at startup instead.
  }
}

/** The handover left by the restart, once. */
export function takeHandover(): Handover | null {
  try {
    const text = sessionStorage.getItem(HANDOVER_KEY);
    sessionStorage.removeItem(HANDOVER_KEY);
    return text ? (JSON.parse(text) as Handover) : null;
  } catch {
    return null;
  }
}

/** Set once unsaved work is kept, just before restarting into another language: the browser need not warn. */
export const restart = { underway: false };

export const betaLanguage = (): boolean => isBeta(language());

/** Once per device: this language is a Beta, and where to help. Null when there is nothing to say. */
export function betaNotice(): string | null {
  if (!betaLanguage()) return null;
  try {
    if (localStorage.getItem(TOLD_KEY) === language()) return null;
    localStorage.setItem(TOLD_KEY, language());
  } catch {
    return null;
  }
  return tr('This translation is new and no one has checked it yet. You can help: Help → Improve This Translation…');
}

/** Where a report goes: a GitHub form with the language and version filled in, or an e-mail. */
export function reportLinks(code: LanguageCode, version: string): { problem: string; checked: string; email: string } {
  const name = LANGUAGES.find((l) => l.code === code)!.english;
  const form = (template: string, title: string) => `${LINKS.newIssue}?${new URLSearchParams({ template, title, language: name, version })}`;
  const body = `Language: ${name}\nVormCraft ${version}\n\nI have checked the whole translation and it is good: yes / no\n\nWhat is wrong, and what it should say:\n\n\nName to thank (optional):\n`;
  return {
    problem: form('translation-problem.yml', `Translation (${name}): `),
    checked: form('translation-checked.yml', `Translation checked: ${name}`),
    email: `${LINKS.contact}?subject=${encodeURIComponent(`VormCraft translation: ${name}`)}&body=${encodeURIComponent(body)}`,
  };
}

/** Help → Improve This Translation…: report a wrong text, or say the language has been checked. */
export function showTranslationHelp(): Promise<void> {
  const links = reportLinks(language(), APP_VERSION);
  const dlg = document.createElement('dialog');
  dlg.className = 'modal translation';
  const add = <K extends keyof HTMLElementTagNameMap>(parent: Element, tag: K, text = '', cls = '') => {
    const e = document.createElement(tag);
    e.textContent = text;
    e.className = cls;
    parent.append(e);
    return e;
  };
  const form = add(dlg, 'form');
  form.method = 'dialog';
  add(form, 'h2', tr('Improve this translation'));
  add(form, 'p', betaLanguage() ? tr('This translation is a Beta: no one who speaks the language has checked it yet. If you speak it well, your help is very welcome.') : tr('Someone who speaks this language has checked this translation. If you still find something wrong, please report it.'));
  const choice = (label: string, note: string, url: string) => {
    const b = add(form, 'button', label, 'translation-choice');
    b.type = 'button';
    b.addEventListener('click', () => void openLink(url));
    add(form, 'p', note, 'note');
  };
  choice(tr('Report a wrong text…'), tr('Opens a short form on GitHub (a free account is needed).'), links.problem);
  choice(tr('I have checked this language…'), tr('Use VormCraft for a while first: the tools, their hints, the menus and Settings. Then tell us whether it reads well.'), links.checked);
  choice(tr('Send an e-mail instead…'), tr('No GitHub account needed.'), links.email);
  const row = add(form, 'div', '', 'buttons');
  const close = add(row, 'button', tr('Close'), 'primary');
  close.type = 'submit';
  document.body.append(dlg);
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve();
    });
    dlg.showModal();
  });
}
