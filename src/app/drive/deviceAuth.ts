import { tr } from '../../i18n';
import { DRIVE_SCOPE, type TokenSource } from './driveApi';
import type { KeyValueStore } from './driveSession';
import { SignInNeeded, type GoogleAuth } from './googleAuth';
import { accessDeniedMessage } from './preview';

const CODE_URL = 'https://oauth2.googleapis.com/device/code';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
/** The lasting sign-in, when the person chose to stay signed in on this device. */
export const KEPT_KEY = 'vormcraft.drive.deviceSignIn';
/** New codes offered after one runs out (each lasts about half an hour), before giving up. */
const MAX_CODES = 3;
const CLOSED = tr('Google sign-in was closed before it finished.');

interface TokenReply {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  error?: string;
  error_description?: string;
}

/** A form posted to one of Google's sign-in endpoints, and its JSON answer (errors come back as JSON too). */
async function postForm<T = TokenReply>(http: typeof fetch, url: string, form: Record<string, string>): Promise<T> {
  let r: Response;
  try {
    r = await http(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() });
  } catch {
    throw new Error(tr('Google could not be reached. Check the internet connection.'));
  }
  return ((await r.json().catch(() => null)) as T | null) ?? ({} as T);
}

/**
 * VormCraft's client at Google for TVs and devices without a keyboard, from the build
 * (VITE_GOOGLE_DEVICE_CLIENT_ID and _SECRET). Google treats this kind of client's secret as
 * public: it ships in the app, and only works with Google's own approval page. Without it, the
 * phone sign-in is not offered.
 */
export function deviceClient(): { id: string; secret: string } | null {
  const id = import.meta.env.VITE_GOOGLE_DEVICE_CLIENT_ID as string | undefined;
  const secret = import.meta.env.VITE_GOOGLE_DEVICE_CLIENT_SECRET as string | undefined;
  return id && secret ? { id, secret } : null;
}

/** A code to enter on another device, and where. */
export interface DeviceCode {
  userCode: string;
  url: string;
  /** When it stops working (ms, like Date.now()). */
  expiresAt: number;
}

/** What the person sees while signing in on their phone (the dialog; a stand-in in tests). */
export interface CodeDisplay {
  /** Show a code (again with a new one after the last ran out). */
  show(code: DeviceCode): void;
  /** Whether the person asked to stay signed in on this device. */
  keep(): boolean;
  close(): void;
}

/** Open the display; `cancel` is called if the person closes it. */
export type ShowCode = (cancel: () => void) => CodeDisplay;

interface CodeReply {
  device_code?: string;
  user_code?: string;
  verification_url?: string;
  expires_in?: number;
  interval?: number;
  error?: string;
  error_description?: string;
}

const failed = (r: { error?: string; error_description?: string }) => new Error(tr('Google sign-in failed{why}', { why: r.error_description ? `: ${r.error_description}` : r.error ? `: ${r.error}` : '' }));

/** Wait `ms`, or less if `signal` aborts. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });
}

function read(store: KeyValueStore | null): string | null {
  try {
    return store?.getItem(KEPT_KEY) ?? null;
  } catch {
    return null;
  }
}

/**
 * Signing in with another device (Google's sign-in for TVs and devices without a keyboard): this
 * screen shows a QR code and a short code; the person opens google.com/device on their phone,
 * enters the code and allows access there, while VormCraft asks Google every few seconds
 * whether it was allowed. No typing on the TV, and no pop-up. Google always gives such devices
 * a lasting sign-in: it is kept only for this visit, unless the person asks to stay signed in on
 * this device (then in localStorage, which a shared TV should not do).
 */
export class DeviceGoogleAuth implements GoogleAuth {
  private token: string | null = null;
  private expires = 0;
  /** The lasting sign-in for this visit only. */
  private unkept: string | null = null;
  private renewing: Promise<string | null> | null = null;

  constructor(
    private readonly client: { id: string; secret: string },
    private readonly store: KeyValueStore | null,
    private readonly display: ShowCode,
    private readonly http: typeof fetch = (...a) => fetch(...a),
    private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void> = wait,
    private readonly now: () => number = () => Date.now(),
  ) {}

  get ready(): boolean {
    return this.token !== null && this.now() < this.expires - 60_000;
  }

  /** Whether a lasting sign-in is in hand (kept on this device, or from earlier in this visit). */
  get kept(): boolean {
    return this.unkept !== null || read(this.store) !== null;
  }

  source(interactive: () => boolean): TokenSource {
    return async (renew) => {
      if (this.ready && !renew) return this.token!;
      const renewed = await this.renew();
      if (renewed) return renewed;
      if (!interactive()) throw new SignInNeeded();
      return this.signIn();
    };
  }

  private took(r: TokenReply): string {
    this.token = r.access_token!;
    this.expires = this.now() + (r.expires_in ?? 3600) * 1000;
    return this.token;
  }

  private renew(): Promise<string | null> {
    this.renewing ??= (async () => {
      try {
        const refresh = this.unkept ?? read(this.store);
        if (!refresh) return null;
        const r = await postForm(this.http, TOKEN_URL, { client_id: this.client.id, client_secret: this.client.secret, refresh_token: refresh, grant_type: 'refresh_token' });
        if (r.access_token) return this.took(r);
        if (r.error === 'invalid_grant') this.forget();
        return null;
      } finally {
        this.renewing = null;
      }
    })();
    return this.renewing;
  }

  /** Show a code, then wait for the person to allow access on their phone. */
  async signIn(): Promise<string> {
    const stop = new AbortController();
    const display = this.display(() => stop.abort());
    try {
      for (let codes = 0; codes < MAX_CODES; codes++) {
        const code = await postForm<CodeReply>(this.http, CODE_URL, { client_id: this.client.id, scope: DRIVE_SCOPE });
        if (stop.signal.aborted) throw new Error(CLOSED);
        if (!code.device_code || !code.user_code) throw failed(code);
        const expiresAt = this.now() + (code.expires_in ?? 1800) * 1000;
        display.show({ userCode: code.user_code, url: code.verification_url ?? 'https://www.google.com/device', expiresAt });
        let interval = (code.interval ?? 5) * 1000;
        while (this.now() < expiresAt) {
          await this.sleep(interval, stop.signal);
          if (stop.signal.aborted) throw new Error(CLOSED);
          const r = await postForm(this.http, TOKEN_URL, { client_id: this.client.id, client_secret: this.client.secret, device_code: code.device_code, grant_type: DEVICE_GRANT });
          if (stop.signal.aborted) throw new Error(CLOSED);
          if (r.access_token) {
            if (r.refresh_token) this.keep(r.refresh_token, display.keep());
            return this.took(r);
          }
          if (r.error === 'authorization_pending') continue;
          if (r.error === 'slow_down') {
            interval += 5000;
            continue;
          }
          if (r.error === 'access_denied') throw new Error(accessDeniedMessage());
          if (r.error === 'expired_token') break;
          throw failed(r);
        }
      }
      throw new Error(tr('The sign-in code ran out before access was allowed. Try again.'));
    } finally {
      display.close();
    }
  }

  private keep(refresh: string, onDevice: boolean): void {
    this.unkept = refresh;
    try {
      if (onDevice) this.store?.setItem(KEPT_KEY, refresh);
      else this.store?.removeItem(KEPT_KEY);
    } catch {
      // Not available (private window etc.): kept for this visit only.
    }
  }

  private forget(): void {
    this.unkept = null;
    try {
      this.store?.removeItem(KEPT_KEY);
    } catch {
      // Nothing was kept.
    }
  }

  remember(): void {
    // Google's approval page on the phone chooses the account.
  }

  /** Disconnect: give the permission back to Google and forget the sign-in on this device. */
  async signOut(): Promise<void> {
    const token = this.unkept ?? read(this.store) ?? this.token;
    this.token = null;
    this.expires = 0;
    this.forget();
    if (token) await postForm(this.http, REVOKE_URL, { token }).catch(() => undefined);
  }
}

export type SignInWay = 'here' | 'phone';

/**
 * The web version's sign-in when both ways are on offer: Google's pop-up here, or the phone.
 * Connecting asks which; afterwards the way last used carries on (the phone's after a restart,
 * if it was kept on this device).
 */
export class ChoosingGoogleAuth implements GoogleAuth {
  private using: GoogleAuth;

  constructor(
    private readonly here: GoogleAuth,
    private readonly phone: DeviceGoogleAuth,
    private readonly ask: () => Promise<SignInWay | null>,
  ) {
    this.using = phone.kept ? phone : here;
  }

  get ready(): boolean {
    return this.using.ready;
  }

  source(interactive: () => boolean): TokenSource {
    return (renew) => this.using.source(interactive)(renew);
  }

  async signIn(chooseAccount: boolean): Promise<string> {
    if (!chooseAccount) return this.using.signIn(false);
    const way = await this.ask();
    if (!way) throw new Error(CLOSED);
    const next = way === 'phone' ? this.phone : this.here;
    const token = await next.signIn(true);
    // Signed in the other way now: a phone sign-in kept from before is given back.
    if (next !== this.phone && this.phone.kept) await this.phone.signOut();
    this.using = next;
    return token;
  }

  remember(email: string): void {
    this.here.remember(email);
  }

  async signOut(): Promise<void> {
    await this.using.signOut();
    if (this.using !== this.phone && this.phone.kept) await this.phone.signOut();
  }
}
