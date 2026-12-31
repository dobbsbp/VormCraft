export function collectTexts(): { texts: Map<string, Set<string>>; unreadable: string[] };
export function readLocale(code: string): Record<string, string>;
export function localeCodes(): string[];
