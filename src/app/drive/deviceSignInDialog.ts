import { choiceDialog } from '../dialogs';
import { qrSvg } from '../qrCode';
import type { CodeDisplay, DeviceCode, ShowCode, SignInWay } from './deviceAuth';
import { tr } from '../../i18n';

/** The address without its https:// and www., as people would type it. */
const shortUrl = (url: string) => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');

/** Minutes left on a code, in words. */
export function minutesLeft(ms: number): string {
  const min = Math.max(1, Math.ceil(ms / 60_000));
  return tr('The code works for {min} more minute{min||s}.', { min });
}

/**
 * The phone sign-in's window: a QR code that opens Google's page on the phone, the address for
 * typing instead, and the code (large, to read across a room). It stays open until access is
 * allowed (or refused), or the person closes it.
 */
export const showDeviceCode: ShowCode = (cancel) => {
  const dlg = document.createElement('dialog');
  dlg.className = 'modal device-signin';
  dlg.innerHTML = `
    <form method="dialog">
      <h2>${tr('Sign in with your phone')}</h2>
      <div class="device-qr"></div>
      <p class="device-steps">${tr('Scan this with your phone’s camera, or go to {b} on a phone or computer. Then enter this code:', { b: `<b class="device-url"></b>` })}</p>
      <p class="device-code" aria-live="polite">…</p>
      <p class="note device-left"></p>
      <label class="row"><input type="checkbox" name="keep"> ${tr('Stay signed in on this device')}</label>
      <p class="note">${tr('Leave this off on a TV or computer other people use. VormCraft carries on by itself once you allow access.')}</p>
      <div class="buttons"><button type="button" value="cancel">${tr('Cancel')}</button></div>
    </form>`;
  const left = dlg.querySelector<HTMLElement>('.device-left')!;
  let current: DeviceCode | null = null;
  const tick = () => {
    if (current) left.textContent = minutesLeft(current.expiresAt - Date.now());
  };
  const timer = setInterval(tick, 15_000);
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    clearInterval(timer);
    dlg.close();
    dlg.remove();
  };
  const cancelled = () => {
    close();
    cancel();
  };
  dlg.querySelector('button[value="cancel"]')!.addEventListener('click', cancelled);
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    cancelled();
  });
  document.body.append(dlg);
  dlg.showModal();
  const display: CodeDisplay = {
    show: (code) => {
      current = code;
      dlg.querySelector('.device-qr')!.innerHTML = qrSvg(code.url, tr('QR code for {url}', { url: shortUrl(code.url) }));
      dlg.querySelector('.device-url')!.textContent = shortUrl(code.url);
      dlg.querySelector('.device-code')!.textContent = code.userCode;
      tick();
    },
    keep: () => dlg.querySelector<HTMLInputElement>('input[name="keep"]')!.checked,
    close,
  };
  return display;
};

/** Whether this looks like a TV or touch screen (or Viewer mode is on): the phone is offered first. */
function phoneFirst(): boolean {
  try {
    return document.body.classList.contains('viewer-mode') || !matchMedia('(pointer: fine)').matches;
  } catch {
    return false;
  }
}

/** Connecting Google Drive in the web version: sign in here (Google's pop-up), or with a phone. */
export function askSignInWay(): Promise<SignInWay | null> {
  const here = { label: tr('Sign in here'), value: 'here' as const };
  const phone = { label: tr('Sign in with your phone'), value: 'phone' as const };
  return choiceDialog(
    tr('Connect Google Drive'),
    tr('Sign in here: Google’s sign-in opens in a new window.\nSign in with your phone: scan a code with your phone and allow access there. Handy on a TV, or wherever typing is hard.'),
    // The last one is the main button.
    phoneFirst() ? [here, phone] : [phone, here],
  );
}
