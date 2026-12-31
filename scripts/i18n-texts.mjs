/**
 * Every text VormCraft shows, collected from the code: the first argument of `tr()` and
 * `trAttr()`, and the names in the Library. Used by the tests (every language has them all, none
 * is left over) and by `node scripts/i18n-texts.mjs`:
 *   (nothing)  how complete each language is
 *   todo <xx>  the texts language xx has no translation for, as JSON to fill in
 *   checked <xx> "<name>"  someone who speaks language xx has checked it: it is no longer a Beta
 *   sort       write each language file in the order of the code, leaving out texts no longer used
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const LOCALES = 'src/i18n/locales';
const LIBRARY = /src\/library\/(household|building|catalog|kit)\.ts$/;
/** Properties of Library items (and their parts and settings) that are shown. */
const NAMES = new Set(['name', 'category', 'subcategory', 'note', 'description']);
const LISTS = new Set(['choices']);

const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : e.name.endsWith('.ts') ? [`${dir}/${e.name}`] : []));
const literal = (n) => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);

/** The texts, each with the files it is in; and calls whose text cannot be read from the code. */
export function collectTexts() {
  const texts = new Map();
  const unreadable = [];
  const add = (text, file) => {
    if (!/\p{L}/u.test(text)) return;
    if (!texts.has(text)) texts.set(text, new Set());
    texts.get(text).add(file);
  };
  for (const file of files('src')) {
    if (file === 'src/i18n/index.ts') continue;
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const visit = (n) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && (n.expression.text === 'tr' || n.expression.text === 'trAttr')) {
        if (literal(n.arguments[0])) add(n.arguments[0].text, file);
        else unreadable.push(`${file}:${source.getLineAndCharacterOfPosition(n.getStart()).line + 1}`);
      }
      // Library names given to the helpers: part('Frame', …), length('width', 'Width', …, 'a note').
      if (LIBRARY.test(file) && ts.isCallExpression(n) && /^(part|length|count)$/.test(n.expression.getText()))
        for (const a of n.expression.getText() === 'part' ? n.arguments.slice(0, 1) : n.arguments.slice(1)) if (literal(a)) add(a.text, file);
      // Sizes with a name of their own ([1600, '2-seat (1600 mm)']), and the rooms.
      if (LIBRARY.test(file) && ts.isArrayLiteralExpression(n)) {
        const [first, second] = n.elements;
        if (n.elements.length === 2 && ts.isNumericLiteral(first) && literal(second)) add(second.text, file);
        // Lists of names (rooms, shapes, materials); search words are in small letters.
        for (const e of n.elements) if (literal(e) && /^[A-Z]/.test(e.text) && !(ts.isPropertyAssignment(n.parent) && n.parent.name.getText() === 'tags')) add(e.text, file);
      }
      if (LIBRARY.test(file) && ts.isPropertyAssignment(n)) {
        const key = n.name.getText();
        if (NAMES.has(key) && literal(n.initializer)) add(n.initializer.text, file);
        if (LISTS.has(key) && ts.isArrayLiteralExpression(n.initializer)) for (const e of n.initializer.elements) if (literal(e)) add(e.text, file);
      }
      ts.forEachChild(n, visit);
    };
    visit(source);
  }
  return { texts, unreadable };
}

export const readLocale = (code) => JSON.parse(readFileSync(`${LOCALES}/${code}.json`, 'utf8'));
export const localeCodes = () => readdirSync(LOCALES).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { texts, unreadable } = collectTexts();
  const [command, code] = process.argv.slice(2);
  if (command === 'todo') {
    const have = localeCodes().includes(code) ? readLocale(code) : {};
    console.log(JSON.stringify(Object.fromEntries([...texts.keys()].filter((t) => !(t in have)).map((t) => [t, ''])), null, 1));
  } else if (command === 'checked') {
    // Someone who speaks the language has checked it: it loses its Beta mark.
    const name = process.argv[4];
    if (!localeCodes().includes(code) || !name) throw new Error('Use: node scripts/i18n-texts.mjs checked <language> "<who checked it>"');
    const all = JSON.parse(readFileSync('src/i18n/reviews.json', 'utf8'));
    all[code] = { by: name, date: new Date().toISOString().slice(0, 10), version: JSON.parse(readFileSync('package.json', 'utf8')).version };
    writeFileSync('src/i18n/reviews.json', `${JSON.stringify(all, null, 2)}\n`);
    console.log(`${code}: checked by ${name}`);
  } else if (command === 'sort') {
    for (const c of localeCodes()) {
      const have = readLocale(c);
      writeFileSync(`${LOCALES}/${c}.json`, `${JSON.stringify(Object.fromEntries([...texts.keys()].filter((t) => have[t]).map((t) => [t, have[t]])), null, 1)}\n`);
    }
  } else {
    console.log(`${texts.size} texts${unreadable.length ? `; not readable: ${unreadable.join(', ')}` : ''}`);
    for (const c of localeCodes()) console.log(`${c}: ${[...texts.keys()].filter((t) => t in readLocale(c)).length}`);
  }
}
