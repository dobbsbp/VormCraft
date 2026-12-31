import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { collectTexts, localeCodes, readLocale } from '../scripts/i18n-texts.mjs';
import { inSentence, isUntitled, pluralForm, pluralForms, setLanguage, tr, trAttr } from '../src/i18n';
import { counted } from '../src/i18n/counts';
import { isBeta, LANGUAGES, pickLanguage, reviewOf, type LanguageCode } from '../src/i18n/languages';
import { searchCommands } from '../src/app/commands';
import { ROOMS } from '../src/library/catalog';
import { initBooleanKernel, Model } from '../src/core';
import { Document } from '../src/doc/Document';
import type { Scene } from '../src/doc/Scenes';
import { LIBRARY, searchLibrary } from '../src/library';

beforeAll(async () => {
  await initBooleanKernel();
});

afterEach(() => setLanguage('en', {}));

const { texts, unreadable } = collectTexts();

/** The values a text names, each once, and which of them pick a form by number. */
function values(text: string): { names: string[]; plurals: { name: string; forms: string[] }[] } {
  const found = [...text.matchAll(/\{(\w+)((?:\|[^{}|]*)*)\}/g)];
  return {
    names: [...new Set(found.map((m) => m[1]))].sort(),
    plurals: found.filter((m) => m[2]).map((m) => ({ name: m[1], forms: m[2].slice(1).split('|') })),
  };
}

describe('translation', () => {
  it('gives English as written, with values and plurals', () => {
    expect(tr('Click a face')).toBe('Click a face');
    expect(tr('Open##state')).toBe('Open');
    expect(tr('{n|# face|# faces} in {name}', { n: 1, name: 'Box' })).toBe('1 face in Box');
    expect(tr('{n|# face|# faces} in {name}', { n: 3, name: 'Box' })).toBe('3 faces in Box');
    expect(counted(0, 'face')).toBe('');
  });

  it('gives the translation, and English for a text that has none', () => {
    setLanguage('ru', { '{n|# face|# faces}': '{n|# грань|# грани|# граней}', Say: 'Скажи "да"' });
    expect([1, 2, 5, 11, 21, 104, 112].map((n) => counted(n, 'face'))).toEqual(['1 грань', '2 грани', '5 граней', '11 граней', '21 грань', '104 грани', '112 граней']);
    expect(trAttr('Say')).toBe('Скажи &quot;да&quot;');
    expect(tr('Line')).toBe('Line');
  });

  it('a value with braces or a $ in it is shown as it is', () => {
    expect(tr('Opened {name}.', { name: 'a {n} $& b' })).toBe('Opened a {n} $& b.');
  });

  it('every language picks one of its own forms for any number', () => {
    for (const { code } of LANGUAGES) for (const n of [0, 1, 2, 5, 11, 21, 1.5, 100]) expect(pluralForm(code, n)).toBeLessThan(pluralForms(code));
  });

  it('German nouns keep their capital inside a sentence', () => {
    expect(inSentence('Dining Chair')).toBe('dining chair');
    setLanguage('de', {});
    expect(inSentence('Esszimmerstuhl')).toBe('Esszimmerstuhl');
  });

  it('starts in the language chosen, else the computer’s, else English', () => {
    const all: LanguageCode[] = ['en', 'id', 'de', 'zh', 'fil'];
    expect(pickLanguage('de', ['id-ID'], all)).toBe('de');
    expect(pickLanguage(null, ['id-ID', 'en-US'], all)).toBe('id');
    expect(pickLanguage(null, ['in'], all)).toBe('id');
    expect(pickLanguage(null, ['tl-PH'], all)).toBe('fil');
    expect(pickLanguage(null, ['zh-Hans-CN'], all)).toBe('zh');
    expect(pickLanguage(null, ['nl', 'de-AT'], all)).toBe('de');
    expect(pickLanguage('xx', ['nl'], all)).toBe('en');
  });

  it('a language is a Beta until someone has checked it', () => {
    expect(isBeta('en')).toBe(false);
    expect(reviewOf('id', {})).toBeNull();
    expect(reviewOf('id', { id: { by: 'Someone', date: '2027-01-01', version: '1.1.0' } })?.by).toBe('Someone');
  });
});

describe('the texts in the code', () => {
  it('can all be read by the script that collects them', () => {
    expect(unreadable).toEqual([]);
    expect(texts.size).toBeGreaterThan(1000);
  });

  it('are read after the language is set: boot.ts loads the app only then', () => {
    const imports = [...readFileSync('src/app/boot.ts', 'utf8').matchAll(/^import .* from '(.*)';$/gm)].map((m) => m[1]);
    expect(imports).toEqual(['../i18n', '../i18n/languages']);
  });

  it('include every name in the Library', () => {
    const shown = new Set<string>(ROOMS);
    for (const i of LIBRARY) {
      for (const s of [i.name, i.category, i.subcategory]) shown.add(s);
      for (const v of i.variants ?? []) shown.add(v.name);
      for (const p of i.params ?? []) for (const s of [p.name, p.note, ...(p.choices ?? [])]) if (s) shown.add(s);
      for (const p of i.build(i.variants?.[0].id)) shown.add(p.name);
    }
    const missing = [...shown].filter((s) => !texts.has(s) && !/^\d+( mm wide|")$/.test(s));
    expect(missing).toEqual([]);
  });
});

describe.each(localeCodes())('language %s', (code) => {
  const have = readLocale(code);
  const forms = pluralForms(code as LanguageCode);

  it('is one VormCraft lists', () => {
    expect(LANGUAGES.map((l) => l.code as string)).toContain(code);
  });

  it('has every text, and none that is no longer used', () => {
    expect([...texts.keys()].filter((t) => !have[t])).toEqual([]);
    expect(Object.keys(have).filter((t) => !texts.has(t))).toEqual([]);
  });

  it('keeps every value, the right number of forms, the spaces at the ends, and no HTML', () => {
    const wrong: string[] = [];
    for (const [english, own] of Object.entries(have)) {
      const a = values(english);
      const b = values(own);
      // A value that only picks an ending may go where the language has no such endings.
      const needed = a.names.filter((n) => !a.plurals.some((p) => p.name === n && !p.forms.some((f) => f.includes('#'))) || new RegExp(`\\{${n}\\}`).test(english));
      if (needed.some((n) => !b.names.includes(n)) || b.names.some((n) => !a.names.includes(n))) wrong.push(`values: ${own}`);
      if (b.plurals.some((p) => p.forms.length !== forms)) wrong.push(`forms: ${own}`);
      if (/[{}]/.test(own.replace(/\{\w+(\|[^{}|]*)*\}/g, ''))) wrong.push(`braces: ${own}`);
      if (/^\s*/.exec(english)![0] !== /^\s*/.exec(own)![0] || /\s*$/.exec(english)![0] !== /\s*$/.exec(own)![0]) wrong.push(`spaces: ${own}`);
      if (/[<>]/.test(own) && !/[<>]/.test(english)) wrong.push(`html: ${own}`);
    }
    expect(wrong).toEqual([]);
  });
});

describe('names given by VormCraft in another language', () => {
  it('scenes and tags are numbered on, and a component does not keep the name of its group', () => {
    setLanguage('id', { 'Scene {i}': 'Adegan {i}', 'Tag {i}': 'Label {i}', 'Group {id}': 'Grup {id}', 'Component {cid}': 'Komponen {cid}' });
    const doc = new Document();
    for (const name of ['Adegan 1', 'Adegan 2']) {
      expect(doc.scenes.nextName()).toBe(name);
      doc.scenes.add({ name, hidden: [] } as unknown as Omit<Scene, 'id'>);
    }
    const id = doc.groups.add(new Model(), null);
    expect(doc.groups.get(id)!.name).toBe('Grup 1');
    doc.groups.makeComponent(id);
    expect(doc.groups.get(id)!.name).toBe('Komponen 1');
  });
});

it('a design never named is known in the language in use and in English', () => {
  setLanguage('id', { Untitled: 'Tanpa Judul' });
  expect(['Untitled', 'Tanpa Judul', 'Rumah'].map(isUntitled)).toEqual([true, true, false]);
});

describe('searching in another language', () => {
  it('finds commands by their own name and by the English one', () => {
    setLanguage('ja', { Line: '線', 'Push/Pull': 'プッシュ/プル' });
    const list = [{ id: 'a', name: tr('Line'), run() {} }, { id: 'b', name: tr('Push/Pull'), run() {} }];
    expect(searchCommands(list, '線').map((c) => c.id)).toEqual(['a']);
    expect(searchCommands(list, 'line')[0].id).toBe('a');
    expect(searchCommands(list, 'push')[0].id).toBe('b');
  });

  it('finds Library items in scripts without spaces, and in English', () => {
    setLanguage('th', { 'Dining chair': 'เก้าอี้ทานอาหาร', Fridge: 'ตู้เย็น' });
    const items = LIBRARY.map((i) => ({ ...i })); // a list of its own: the index is kept per list
    expect(searchLibrary(items, 'ทานอาหาร')[0].item.name).toBe('Dining chair');
    expect(searchLibrary(items, 'dining chair')[0].item.name).toBe('Dining chair');
  });
});
