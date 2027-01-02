import { setLanguage, tr, type Messages } from '../i18n';
import { LANGUAGE_KEY, pickLanguage, type LanguageCode } from '../i18n/languages';

/**
 * Starts the app: the language first, then everything else. The rest is imported only after the
 * language is set, so names in constants (tools, menus) are in that language too: this file must import nothing
 * else of the app at the top (a test checks).
 */
const files = import.meta.glob<Messages>('../i18n/locales/*.json', { import: 'default' });
const codeOf = (path: string) => /([a-z]+)\.json$/.exec(path)![1] as LanguageCode;

async function loadLanguage(): Promise<void> {
  let chosen: string | null = null;
  try {
    chosen = localStorage.getItem(LANGUAGE_KEY);
  } catch {
    // Storage blocked: the computer's language.
  }
  const code = pickLanguage(chosen, navigator.languages ?? [navigator.language], ['en', ...Object.keys(files).map(codeOf)]);
  if (code === 'en') return;
  const load = Object.entries(files).find(([path]) => codeOf(path) === code)![1];
  try {
    setLanguage(code, await load());
  } catch {
    return; // English rather than no app.
  }
  document.documentElement.lang = code;
  translatePage();
}

/** The few texts written in index.html. */
function translatePage(): void {
  const label = (id: string, text: string) => document.getElementById(id)?.setAttribute('aria-label', text);
  label('palette', tr('Tools'));
  label('scene-tabs', tr('Scenes'));
  label('materials-panel', tr('Materials'));
  label('scenes-panel', tr('Scenes'));
  label('tags-panel', tr('Tags'));
  label('components-panel', tr('Components'));
  label('library-panel', tr('Library'));
  label('info-panel', tr('Entity Info'));
  label('history-panel', tr('History'));
  document.getElementById('context-badge')!.title = tr('Close the group (Esc)');
  document.getElementById('measurements-label')!.textContent = tr('Measurements');
}

void loadLanguage().then(() => import('./main'));
