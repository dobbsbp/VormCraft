import reviews from './reviews.json';

/** Where the language chosen in Settings is kept; not set, VormCraft follows the computer. */
export const LANGUAGE_KEY = 'vormcraft.language';

/** The languages VormCraft comes in, each listed by its own name. */
export const LANGUAGES = [
  { code: 'en', name: 'English', english: 'English' },
  { code: 'id', name: 'Bahasa Indonesia', english: 'Indonesian' },
  { code: 'es', name: 'Español', english: 'Spanish' },
  { code: 'it', name: 'Italiano', english: 'Italian' },
  { code: 'fr', name: 'Français', english: 'French' },
  { code: 'de', name: 'Deutsch', english: 'German' },
  { code: 'ru', name: 'Русский', english: 'Russian' },
  { code: 'fil', name: 'Filipino', english: 'Filipino' },
  { code: 'ja', name: '日本語', english: 'Japanese' },
  { code: 'zh', name: '简体中文', english: 'Chinese (Simplified)' },
  { code: 'ko', name: '한국어', english: 'Korean' },
  { code: 'th', name: 'ไทย', english: 'Thai' },
  { code: 'ms', name: 'Bahasa Melayu', english: 'Malay' },
  { code: 'vi', name: 'Tiếng Việt', english: 'Vietnamese' },
] as const;

export type LanguageCode = (typeof LANGUAGES)[number]['code'];

/** Someone who speaks the language has read the translation through: who, when, and in which version. */
export interface Review {
  by: string;
  date: string;
  version: string;
}

/** The check of a language, or null while it is still a Beta (nobody who speaks it has checked it). */
export function reviewOf(code: LanguageCode, all: Partial<Record<string, Review>> = reviews): Review | null {
  return all[code] ?? null;
}

export const isBeta = (code: LanguageCode): boolean => code !== 'en' && reviewOf(code) === null;

/** The language to start in: the one chosen, else the first of the computer's that there is, else English. */
export function pickLanguage(chosen: string | null, computer: readonly string[], available: readonly LanguageCode[]): LanguageCode {
  const find = (tag: string): LanguageCode | undefined => {
    const base = tag.toLowerCase().split(/[-_]/)[0];
    // Older names for Indonesian and Filipino (Tagalog).
    const code = base === 'in' ? 'id' : base === 'tl' ? 'fil' : base;
    return available.find((c) => c === code);
  };
  if (chosen) {
    const c = find(chosen);
    if (c) return c;
  }
  for (const tag of computer) {
    const c = find(tag);
    if (c) return c;
  }
  return 'en';
}
