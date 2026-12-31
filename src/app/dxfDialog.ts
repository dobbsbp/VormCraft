import { DEFAULT_CURVE_DETAIL, type CurveDetail } from '../core/ops/drawingCurves';
import type { DxfDrawing } from '../io/dxfFile';
import { countSegments, defaultLayers, drawingBounds, type DxfChoice } from '../io/dxfImport';
import { UNIT_MM, type ImportUnit } from '../io/meshFiles';
import { inSentence, tr } from '../i18n';

const UNIT_LABELS: Record<ImportUnit, string> = { mm: tr('Millimetres'), cm: tr('Centimetres'), m: tr('Metres'), in: tr('Inches'), ft: tr('Feet') };
const KEY = 'vormcraft.import.dxf';

interface Remembered {
  unit: ImportUnit;
  detail: CurveDetail;
  faces: boolean;
}

function remembered(): Remembered {
  const fallback: Remembered = { unit: 'mm', detail: DEFAULT_CURVE_DETAIL, faces: true };
  try {
    const r = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Remembered>;
    return { ...fallback, ...r, detail: { ...fallback.detail, ...r.detail } };
  } catch {
    return fallback;
  }
}

function remember(r: Remembered): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(r));
  } catch {
    // Not remembered: fine.
  }
}

const fmt = (mm: number) => (mm >= 10000 ? `${Math.round(mm / 10) / 100} m` : `${Math.round(mm * 10) / 10} mm`);
const n = (x: number) => x.toLocaleString();

/**
 * What a DXF drawing holds and how to bring it in: its units (from the file when it says), how
 * finely curves become segments (with a live count), whether closed outlines become faces, and
 * which layers. Resolves to the choice, or null if cancelled.
 */
export function showDxfDialog(fileName: string, d: DxfDrawing): Promise<DxfChoice | null> {
  const start = remembered();
  const kinds = { path: 0, conic: 0, spline: 0 };
  for (const c of d.curves) kinds[c.curve.kind]++;
  const dlg = document.createElement('dialog');
  dlg.className = 'modal dxf-import';
  dlg.innerHTML = `
    <form method="dialog">
      <h2></h2>
      <p class="note summary pre"></p>
      <fieldset>
        <legend>${tr('Units in the file')}</legend>
        <label class="row">${tr('One unit in the file is')} <select name="unit">${(Object.keys(UNIT_LABELS) as ImportUnit[]).map((u) => `<option value="${u}">${UNIT_LABELS[u]}</option>`).join('')}</select></label>
        <p class="row note said"></p>
        <p class="row size"></p>
      </fieldset>
      <fieldset>
        <legend>${tr('Curves')}</legend>
        <label class="row"><input type="number" name="segments" min="3" max="720" step="1"> ${tr('segments for a full circle (arcs get their share)')}</label>
        <label class="row"><input type="number" name="tolerance" min="0.001" max="100" step="any"> ${tr('mm: the largest gap between other curves and their lines')}</label>
        <label class="row"><input type="checkbox" name="arcs"> ${tr('Find arcs and circles drawn as splines (they become true circles)')}</label>
        <p class="row note count"></p>
      </fieldset>
      <label class="row"><input type="checkbox" name="faces"> ${tr('Make faces where outlines close, so shapes can be pushed and pulled')}</label>
      <fieldset class="layers">
        <legend>${tr('Layers')}</legend>
        <div class="layer-list"></div>
      </fieldset>
      <div class="buttons">
        <button type="button" value="cancel">${tr('Cancel')}</button>
        <button type="submit" value="ok" class="primary">${tr('Import')}</button>
      </div>
    </form>`;
  dlg.querySelector('h2')!.textContent = tr('Import {fileName}', { fileName: fileName.split(/[\\/]/).pop() });
  const left = [...d.skipped].map(([what, count]) => `${n(count)} ${what}`);
  dlg.querySelector('.summary')!.textContent = [
    `${tr('{n} {n2|line or curve|lines and curves}', { n: n(d.curves.length), n2: d.curves.length })} (${tr('{n} {n2|arc, circle or ellipse|arcs, circles and ellipses}', { n: n(kinds.conic), n2: kinds.conic })}, ${tr('{n} {n2|spline|splines}', { n: n(kinds.spline), n2: kinds.spline })}), ${tr('{n} {n2|text|texts}', { n: n(d.texts.length), n2: d.texts.length })}, ${tr('{n} {n2|dimension|dimensions}', { n: n(d.dimensions.length), n2: d.dimensions.length })}${d.faces.length ? `, ${tr('{n} {n2|3D face|3D faces}', { n: n(d.faces.length), n2: d.faces.length })}` : ''}.`,
    tr('The drawing comes in as a group, with a group for each layer; texts and dimensions become labels.'),
    ...(left.length ? [tr('Left out: {left}.', { left: left.join(', ') })] : []),
  ].join('\n');

  const form = dlg.querySelector('form')!;
  const unit = form.querySelector<HTMLSelectElement>('select[name="unit"]')!;
  const input = (name: string) => form.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  unit.value = d.units ?? start.unit;
  dlg.querySelector('.said')!.textContent = d.units ? tr('The file says {units}.', { units: inSentence(UNIT_LABELS[d.units]) }) : tr('The file does not say; check the size below.');
  input('segments').value = String(start.detail.circleSegments);
  input('tolerance').value = String(start.detail.tolerance);
  input('arcs').checked = start.detail.arcs;
  input('faces').checked = start.faces;

  const on = new Set(defaultLayers(d));
  const list = dlg.querySelector('.layer-list')!;
  for (const l of d.layers) {
    const row = document.createElement('label');
    row.className = 'row';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = on.has(l.name);
    box.dataset.layer = l.name;
    row.append(box, ` ${l.name} `);
    const note = document.createElement('span');
    note.className = 'note';
    note.textContent = `${n(l.count)}${l.off ? tr(', off in the file') : /hidden/i.test(l.name) ? tr(', hidden lines') : ''}`;
    row.append(note);
    list.append(row);
  }
  const layers = () => Array.from(list.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).filter((b) => b.checked).map((b) => b.dataset.layer!);
  const detail = (): CurveDetail => ({
    circleSegments: Math.min(720, Math.max(3, Math.round(Number(input('segments').value) || DEFAULT_CURVE_DETAIL.circleSegments))),
    tolerance: Math.min(100, Math.max(0.001, Number(input('tolerance').value) || DEFAULT_CURVE_DETAIL.tolerance)),
    arcs: input('arcs').checked,
  });

  const showSize = () => {
    const b = drawingBounds(d, layers());
    const k = UNIT_MM[unit.value as ImportUnit];
    dlg.querySelector('.size')!.textContent = b ? tr('Size: {value} (width × depth × height)', { value: [0, 1, 2].map((i) => fmt((b.max[i] - b.min[i]) * k)).join(' × ') }) : tr('No layers chosen.');
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const showCount = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const segs = countSegments(d, { unit: unit.value as ImportUnit, detail: detail(), layers: layers() });
      dlg.querySelector('.count')!.textContent = tr('About {segs} edges.', { segs: n(segs) });
    }, 120);
  };
  const update = () => {
    showSize();
    showCount();
  };
  form.addEventListener('input', update);
  form.addEventListener('change', update);
  update();
  document.body.append(dlg);

  return new Promise((resolve) => {
    const finish = (v: DxfChoice | null) => {
      clearTimeout(timer);
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    form.querySelector('button[value="cancel"]')!.addEventListener('click', () => finish(null));
    dlg.addEventListener('cancel', () => finish(null));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const choice: DxfChoice = { unit: unit.value as ImportUnit, detail: detail(), faces: input('faces').checked, layers: layers() };
      remember({ unit: choice.unit, detail: choice.detail, faces: choice.faces });
      finish(choice);
    });
    dlg.showModal();
  });
}
