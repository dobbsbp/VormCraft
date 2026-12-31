import type { LanguageCode } from './languages';

/**
 * Translation. The English text in the code is the key: `tr('Click a face')` gives the translation
 * in the language in use, or the English when there is none. Pure (no DOM), so the geometry core
 * and the tools use it too. The language is set once, before the app's own code loads (`boot.ts`),
 * so text in constants is translated as well.
 *
 * In a text, `{name}` is replaced by a value, and `{count|# face|# faces}` picks a form by number
 * (`#` is the number). A translation has as many forms as its language needs (`pluralForm`).
 * Text after `##` in a key only tells two uses of one English word apart; it is never shown.
 */
export type Messages = Readonly<Record<string, string>>;
export type Values = Readonly<Record<string, string | number | undefined>>;

let code: LanguageCode = 'en';
let messages: Messages = {};
/** What has been shown, back to its English, so Search finds English words in every language. */
const originals = new Map<string, string>();

export function setLanguage(language: LanguageCode, texts: Messages): void {
  code = language;
  messages = texts;
  originals.clear();
}

export const language = (): LanguageCode => code;
/** The texts in use, to hand to a worker (it has its own copy of this module). */
export const languageTexts = (): Messages => messages;
/** For dates: the language chosen, or the computer's own way of writing them in English. */
export const locale = (): string | undefined => (code === 'en' ? undefined : code);

/** How many forms a language has for `{n|…}`, in the order of `pluralForm`. */
export function pluralForms(language: LanguageCode): number {
  if (language === 'ru') return 3;
  return ['id', 'ja', 'zh', 'ko', 'th', 'ms', 'vi'].includes(language) ? 1 : 2;
}

/** Which form a number takes: one / other, or for Russian 1, 21… / 2–4, 22… / the rest. */
export function pluralForm(language: LanguageCode, n: number): number {
  if (pluralForms(language) === 1) return 0;
  if (language === 'ru') {
    const a = Math.abs(n) % 100;
    const b = a % 10;
    if (b === 1 && a !== 11) return 0;
    return b >= 2 && b <= 4 && (a < 12 || a > 14) ? 1 : 2;
  }
  if (language === 'fr') return Math.abs(n) < 2 ? 0 : 1;
  return n === 1 ? 0 : 1;
}

function fill(text: string, values: Values | undefined, language: LanguageCode): string {
  if (!values) return text;
  return text.replace(/\{(\w+)((?:\|[^{}|]*)*)\}/g, (whole, name: string, forms: string) => {
    const v = values[name];
    if (v === undefined) return whole;
    if (!forms) return String(v);
    const all = forms.slice(1).split('|');
    return (all[pluralForm(language, Number(v))] ?? all[all.length - 1]).replace(/#/g, String(v));
  });
}

export function tr(english: string, values?: Values): string {
  const own = code === 'en' ? undefined : messages[english];
  if (own === undefined) return fill(english.replace(/##.*$/s, ''), values, 'en');
  const text = fill(own, values, code);
  // (Not every changing status text: enough for all names of commands.)
  if (!values || originals.size < 4000) originals.set(text, fill(english.replace(/##.*$/s, ''), values, 'en'));
  return text;
}

/** The name of a Library item, part, setting or room (listed by `scripts/i18n-texts.mjs` from the items). */
export const trName = (name: string): string => tr(name);

/** A design never named, also one started (and recovered) before the language was changed. */
export const isUntitled = (name: string): boolean => name === 'Untitled' || name === tr('Untitled');

/** `tr` for an HTML attribute inside a template: quotes in the translation cannot end it. */
export const trAttr = (english: string, values?: Values): string => tr(english, values).replace(/"/g, '&quot;');

/** The English of a text `tr` gave (the text itself if it is not a translation). */
export const originalOf = (text: string): string => originals.get(text) ?? text;

/** A name in the middle of a sentence: small letters, except in German, where nouns keep their capital. */
export const inSentence = (name: string): string => (code === 'de' ? name : name.toLowerCase());
