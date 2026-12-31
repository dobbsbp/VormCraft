import type { WatertightReport } from '../core/check/watertight';
import { counted } from '../i18n/counts';
import { tr } from '../i18n';

export interface ExportChoice {
  maxDeviation: number | undefined;
  allowOpen: boolean;
}

const PRESETS: { id: string; label: string; value: number | undefined }[] = [
  { id: 'model', label: tr('As modelled'), value: undefined },
  { id: 'normal', label: tr('Normal (0.05 mm)'), value: 0.05 },
  { id: 'fine', label: tr('Fine (0.01 mm)'), value: 0.01 },
];
const STORAGE_KEY = 'vormcraft.export.resolution';

/**
 * The remembered curve resolution: a preset's id or "custom:<mm>". Anything else (it also comes
 * from settings loaded from Google Drive) is read as Normal; the dialog builds its HTML from it.
 */
export function cleanResolution(saved: string | null): string {
  if (saved !== null && PRESETS.some((p) => p.id === saved)) return saved;
  const custom = saved?.match(/^custom:(\d+(?:\.\d+)?(?:e-?\d+)?)$/i);
  return custom && Number(custom[1]) > 0 ? `custom:${Number(custom[1])}` : 'normal';
}

function remembered(): string {
  try {
    return cleanResolution(localStorage.getItem(STORAGE_KEY));
  } catch {
    return 'normal';
  }
}

function remember(v: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, v);
  } catch {
    // Not available (private window etc.): just don't remember.
  }
}

/** Ask for export settings. STL requires a watertight model unless "Export anyway" is ticked. */
export function showExportDialog(format: 'STL' | 'OBJ', report: WatertightReport): Promise<ExportChoice | null> {
  const requiresClosed = format === 'STL';
  const dlg = document.createElement('dialog');
  dlg.className = 'modal';
  const status = report.watertight
    ? `<p class="check ok">${[tr('Watertight solid'), counted(report.shells, 'shell'), counted(report.genus, 'throughHole')].filter(Boolean).join(' · ')}</p>`
    : `<p class="check bad">${report.shells === 0
          ? tr('The model is empty.')
          : tr('Not watertight: {problems}.', { problems: [counted(report.openEdges.length, 'openEdge'), counted(report.degenerateFaces.length, 'zeroFace')].filter(Boolean).join(', ') })}${requiresClosed ? tr(' 3D printers and slicers need a closed solid.') : ''}</p>`;
  const choice = remembered();
  dlg.innerHTML = `
    <form method="dialog">
      <h2>${tr('Export {format}', { format })}</h2>
      ${status}
      ${requiresClosed && !report.watertight && report.shells > 0 ? `<label class="row"><input type="checkbox" name="anyway"> ${tr('Export anyway')}</label>` : ''}
      <fieldset>
        <legend>${tr('Curve resolution')}</legend>
        ${PRESETS.map((p) => `<label class="row"><input type="radio" name="res" value="${p.id}" ${choice === p.id ? 'checked' : ''}> ${p.label}</label>`).join('')}
        <label class="row"><input type="radio" name="res" value="custom" ${choice.startsWith('custom') ? 'checked' : ''}> ${tr('Custom {field2} mm', { field2: `<input type="number" name="custom" min="0.0001" step="0.001" value="${choice.startsWith('custom:') ? choice.slice(7) : '0.02'}">` })}</label>
        <p class="note">${tr('Maximum distance between the true curves and the exported triangles.')}</p>
      </fieldset>
      <div class="buttons">
        <button type="button" value="cancel">${tr('Cancel')}</button>
        <button type="submit" value="export" class="primary">${tr('Export')}</button>
      </div>
    </form>`;
  document.body.append(dlg);
  const form = dlg.querySelector('form')!;
  const exportButton = form.querySelector<HTMLButtonElement>('button[value="export"]')!;
  const anyway = form.querySelector<HTMLInputElement>('input[name="anyway"]');
  const update = () => {
    exportButton.disabled = requiresClosed && !report.watertight && !anyway?.checked;
  };
  anyway?.addEventListener('change', update);
  update();

  return new Promise((resolve) => {
    const finish = (value: ExportChoice | null) => {
      dlg.close();
      dlg.remove();
      resolve(value);
    };
    form.querySelector('button[value="cancel"]')!.addEventListener('click', () => finish(null));
    dlg.addEventListener('cancel', () => finish(null));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const data = new FormData(form);
      const res = String(data.get('res') ?? 'normal');
      let maxDeviation = PRESETS.find((p) => p.id === res)?.value;
      if (res === 'custom') {
        const v = Number(data.get('custom'));
        if (!(v > 0)) return;
        maxDeviation = v;
        remember(`custom:${v}`);
      } else remember(res);
      finish({ maxDeviation, allowOpen: !!anyway?.checked });
    });
    dlg.showModal();
  });
}

/** A small modal question (our own, not window.confirm). Resolves true for the confirming button. */
export function confirmDialog(title: string, message: string, confirmLabel: string, cancelLabel = tr('Cancel'), extra: Node[] = []): Promise<boolean> {
  const dlg = document.createElement('dialog');
  dlg.className = 'modal';
  dlg.innerHTML = `
    <form method="dialog">
      <h2></h2>
      <p></p>
      <div class="buttons">
        <button type="button" value="cancel">${tr('Cancel')}</button>
        <button type="submit" value="ok" class="primary"></button>
      </div>
    </form>`;
  dlg.querySelector('h2')!.textContent = title;
  dlg.querySelector('p')!.textContent = message;
  dlg.querySelector('button[value="ok"]')!.textContent = confirmLabel;
  dlg.querySelector('button[value="cancel"]')!.textContent = cancelLabel;
  dlg.querySelector('p')!.classList.add('pre');
  // More content under the message (e.g. formatted release notes).
  dlg.querySelector('p')!.after(...extra);
  document.body.append(dlg);
  return new Promise((resolve) => {
    const finish = (v: boolean) => {
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    dlg.querySelector('button[value="cancel"]')!.addEventListener('click', () => finish(false));
    dlg.addEventListener('cancel', () => finish(false));
    dlg.querySelector('form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      finish(true);
    });
    dlg.showModal();
  });
}

/** A message with a single OK button. `body` may hold a few lines (shown as written); `extra` goes under it. */
/** `body`: plain text, or nodes (text with links, for example) shown the same way. */
export function messageDialog(title: string, body: string | Node[], extra: Node[] = []): Promise<void> {
  const dlg = document.createElement('dialog');
  dlg.className = 'modal';
  dlg.innerHTML = `
    <form method="dialog">
      <h2></h2>
      <p class="pre"></p>
      <div class="buttons"><button type="submit" class="primary" autofocus>${tr('OK')}</button></div>
    </form>`;
  dlg.querySelector('h2')!.textContent = title;
  if (typeof body === 'string') dlg.querySelector('p')!.textContent = body;
  else dlg.querySelector('p')!.append(...body);
  dlg.querySelector('p')!.after(...extra);
  document.body.append(dlg);
  return new Promise((resolve) => {
    const finish = () => {
      dlg.close();
      dlg.remove();
      resolve();
    };
    dlg.addEventListener('cancel', finish);
    dlg.querySelector('form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      finish();
    });
    dlg.showModal();
  });
}

/** A small window showing that something is happening (no buttons); update its text, then close it. */
export function progressDialog(title: string, message: string): { set(message: string): void; close(): void } {
  const dlg = document.createElement('dialog');
  dlg.className = 'modal progress';
  dlg.innerHTML = `<form method="dialog"><h2></h2><p></p><div class="progress-bar"><span></span></div></form>`;
  dlg.querySelector('h2')!.textContent = title;
  const p = dlg.querySelector('p')!;
  p.textContent = message;
  // Not dismissed with Esc: it closes itself when the work is done.
  dlg.addEventListener('cancel', (e) => e.preventDefault());
  document.body.append(dlg);
  dlg.showModal();
  return {
    set: (text) => (p.textContent = text),
    close: () => {
      dlg.close();
      dlg.remove();
    },
  };
}

/**
 * Ask for a line of text (a name). Resolves to the trimmed text, or null if cancelled; with
 * `allowEmpty`, an empty answer is allowed (and resolves to '').
 */
export function promptDialog(title: string, label: string, value: string, okLabel = 'OK', allowEmpty = false): Promise<string | null> {
  const dlg = document.createElement('dialog');
  dlg.className = 'modal';
  dlg.innerHTML = `
    <form method="dialog">
      <h2></h2>
      <label class="field"><span></span><input type="text" required spellcheck="false" /></label>
      <div class="buttons">
        <button type="button" value="cancel">${tr('Cancel')}</button>
        <button type="submit" value="ok" class="primary"></button>
      </div>
    </form>`;
  dlg.querySelector('h2')!.textContent = title;
  dlg.querySelector('label span')!.textContent = label;
  const input = dlg.querySelector('input')!;
  input.value = value;
  input.required = !allowEmpty;
  dlg.querySelector('button[value="ok"]')!.textContent = okLabel;
  document.body.append(dlg);
  return new Promise((resolve) => {
    const finish = (v: string | null) => {
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    dlg.querySelector('button[value="cancel"]')!.addEventListener('click', () => finish(null));
    dlg.addEventListener('cancel', () => finish(null));
    dlg.querySelector('form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      finish(allowEmpty ? input.value.trim() : input.value.trim() || null);
    });
    dlg.showModal();
    input.select();
  });
}

/** A question with several answers (the last is the main one). Resolves to the chosen value, or null if cancelled. */
export function choiceDialog<T extends string>(title: string, message: string, choices: { label: string; value: T }[]): Promise<T | null> {
  const dlg = document.createElement('dialog');
  dlg.className = 'modal';
  dlg.innerHTML = `<form method="dialog"><h2></h2><p class="pre"></p><div class="buttons"><button type="button" value="">${tr('Cancel')}</button></div></form>`;
  dlg.querySelector('h2')!.textContent = title;
  dlg.querySelector('p')!.textContent = message;
  const row = dlg.querySelector('.buttons')!;
  choices.forEach((c, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.value = c.value;
    b.textContent = c.label;
    if (i === choices.length - 1) b.className = 'primary';
    row.append(b);
  });
  document.body.append(dlg);
  return new Promise((resolve) => {
    const finish = (v: T | null) => {
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    row.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (b) finish((b.value || null) as T | null);
    });
    dlg.addEventListener('cancel', () => finish(null));
    dlg.showModal();
  });
}
