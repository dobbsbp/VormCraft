import type { SkpStats } from '../io/skpImport';
import { tr } from '../i18n';

export interface SkpChoice {
  scenes: boolean;
  guides: boolean;
  /** Groups and components not to bring in (`HeavyDefinition.id`). */
  leaveOut: number[];
  /** Tags (by name) to bring in hidden. */
  hiddenTags: string[];
}

/** Above this many faces (after every component copy is placed) VormCraft gets slow. */
export const LARGE_SKP = 300_000;
/**
 * Above this many faces the import runs out of memory and takes the app down with it (a file of
 * 1.5 million faces needed about 3 GB just to build), so it is refused until enough is left out.
 */
export const MAX_SKP = 600_000;

const KEY = 'vormcraft.import.skp';

/**
 * What a SketchUp file holds and what to bring in. Units need no question (SketchUp files are
 * exact); a very large model gets a warning, and the groups and components placed most often can
 * be left out (`suggested` ticked to start with). `count` gives the faces left with some left out.
 * The file's tags are listed, shown or hidden as in the file, to change before importing.
 * Resolves to the choice, or null if cancelled.
 */
export function showSkpDialog(fileName: string, stats: SkpStats, count: (leaveOut: number[]) => number, suggested: number[]): Promise<SkpChoice | null> {
  let start = { scenes: true, guides: true };
  try {
    start = { ...start, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    // Defaults.
  }
  const n = (x: number) => (Number.isFinite(x) ? x.toLocaleString() : tr('millions of'));
  const dlg = document.createElement('dialog');
  dlg.className = 'modal';
  dlg.innerHTML = `
    <form method="dialog">
      <h2></h2>
      <p class="note summary pre"></p>
      <div class="heavy" hidden>
        <p class="note">${tr('These are placed so often that they make up most of the model. Leave out:')}</p>
        <div class="rows"></div>
        <p class="note total"></p>
      </div>
      <p class="check bad warning" hidden></p>
      <div class="tags" hidden>
        <p class="note">${tr('Tags (layers). Everything on every tag comes in; unticked tags start hidden (show them in the Tags panel):')}</p>
        <div class="rows"></div>
      </div>
      <p class="check bad missing" hidden></p>
      <label class="row"><input type="checkbox" name="scenes"> ${tr('Bring in its scenes (camera views)')}</label>
      <label class="row"><input type="checkbox" name="guides"> ${tr('Bring in its guides')}</label>
      <p class="note">${tr('The file comes in as a group, with its groups and components inside as groups of their own, with their paint and tags.')}</p>
      <div class="buttons">
        <button type="button" value="cancel">${tr('Cancel')}</button>
        <button type="submit" value="ok" class="primary">${tr('Import')}</button>
      </div>
    </form>`;
  dlg.querySelector('h2')!.textContent = tr('Import {fileName}', { fileName: fileName.split(/[\\/]/).pop() });
  const year = /^\{?(\d+)\./.exec(stats.version)?.[1];
  dlg.querySelector('.summary')!.textContent = [
    tr('SketchUp {version} file{drawn}.', { version: year ? `20${year.padStart(2, '0')}` : stats.version, drawn: stats.units ? tr(', drawn in {units}', { units: `${stats.units.toLowerCase()}s` }) : '' }),
    tr('{placedFaces} faces in {placements} placed groups and components; {materials} materials, {scenes} scenes, {guides} guides.', { placedFaces: n(stats.placedFaces), placements: n(stats.placements), materials: n(stats.materials), scenes: n(stats.scenes), guides: n(stats.guides) }),
  ].join('\n');
  const form = dlg.querySelector('form')!;
  const box = (name: string) => form.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  box('scenes').checked = start.scenes;
  box('scenes').disabled = stats.scenes === 0;
  box('guides').checked = start.guides;
  box('guides').disabled = stats.guides === 0;
  const tagBoxes: { name: string; box: HTMLInputElement }[] = [];
  if (stats.tags.length) {
    const panel = dlg.querySelector<HTMLElement>('.tags')!;
    panel.hidden = false;
    for (const t of stats.tags) {
      const label = document.createElement('label');
      label.className = 'row';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = !t.hidden;
      label.append(box, tr(' {name}: {placements} {placements2|group|groups}{extra}', { name: t.name, placements: n(t.placements), placements2: t.placements, extra: t.hidden ? tr(' (hidden in the file)') : '' }));
      panel.querySelector('.rows')!.append(label);
      tagBoxes.push({ name: t.name, box });
    }
  }
  if (stats.missing) {
    const missing = dlg.querySelector<HTMLElement>('.missing')!;
    missing.hidden = false;
    missing.textContent = tr('{missing} placed {missing2|group or component refers|groups or components refer} to something missing from the file, so {missing2|it cannot|they cannot} be brought in.', { missing: n(stats.missing), missing2: stats.missing });
  }
  const ok = form.querySelector<HTMLButtonElement>('button[value="ok"]')!;
  const warning = dlg.querySelector<HTMLElement>('.warning')!;
  const heavyBoxes: { id: number; box: HTMLInputElement }[] = [];
  if (stats.placedFaces > LARGE_SKP && stats.heavy.length) {
    const panel = dlg.querySelector<HTMLElement>('.heavy')!;
    panel.hidden = false;
    for (const h of stats.heavy) {
      const label = document.createElement('label');
      label.className = 'row';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = suggested.includes(h.id);
      label.append(box, tr(' {name}: {copies} copies, {faces} faces', { name: h.name, copies: n(h.copies), faces: n(h.faces) }));
      panel.querySelector('.rows')!.append(label);
      heavyBoxes.push({ id: h.id, box });
    }
  }
  const leaveOut = () => heavyBoxes.filter((h) => h.box.checked).map((h) => h.id);
  const update = () => {
    const faces = heavyBoxes.length ? count(leaveOut()) : stats.placedFaces;
    const total = dlg.querySelector<HTMLElement>('.heavy .total')!;
    total.textContent = tr('The model comes in with {faces} faces.', { faces: n(faces) });
    warning.hidden = faces <= LARGE_SKP;
    ok.disabled = faces > MAX_SKP;
    ok.textContent = faces > LARGE_SKP && faces <= MAX_SKP ? tr('Import anyway') : tr('Import');
    if (faces > MAX_SKP) {
      warning.textContent = tr('This model is too large to import: {faces} faces once every copy of its components is placed ({definitionFaces} drawn), and VormCraft can hold about {MAX_SKP}.{extra}', { faces: n(faces), definitionFaces: n(stats.definitionFaces), MAX_SKP: n(MAX_SKP), extra: heavyBoxes.length ? tr(' Leave out more of the parts above.') : '' });
    } else {
      warning.textContent = tr('This is a large model: every copy of a SketchUp component is imported as geometry of its own ({definitionFaces} faces drawn, {faces} once placed). Importing may take a while and make VormCraft slow.', { definitionFaces: n(stats.definitionFaces), faces: n(faces) });
    }
  };
  for (const h of heavyBoxes) h.box.addEventListener('change', update);
  update();
  document.body.append(dlg);
  return new Promise((resolve) => {
    const finish = (v: SkpChoice | null) => {
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    form.querySelector('button[value="cancel"]')!.addEventListener('click', () => finish(null));
    dlg.addEventListener('cancel', () => finish(null));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (ok.disabled) return;
      const choice = { scenes: box('scenes').checked, guides: box('guides').checked };
      try {
        localStorage.setItem(KEY, JSON.stringify(choice));
      } catch {
        // Not remembered.
      }
      finish({ ...choice, leaveOut: leaveOut(), hiddenTags: tagBoxes.filter((t) => !t.box.checked).map((t) => t.name) });
    });
    dlg.showModal();
    // Keep the top where it opened, so ticking a part (which can show a warning) never moves the
    // list under the mouse. (Centred, the window would move up by half of what it grows.)
    if (heavyBoxes.length) {
      dlg.style.marginTop = `${Math.max(16, dlg.getBoundingClientRect().top - 40)}px`;
      dlg.style.marginBottom = 'auto';
    }
  });
}
