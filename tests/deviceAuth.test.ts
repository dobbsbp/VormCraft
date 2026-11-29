import { describe, expect, it } from 'vitest';
import { ChoosingGoogleAuth, DeviceGoogleAuth, KEPT_KEY, type DeviceCode, type ShowCode, type SignInWay } from '../src/app/drive/deviceAuth';
import { minutesLeft } from '../src/app/drive/deviceSignInDialog';
import type { KeyValueStore } from '../src/app/drive/driveSession';
import { SignInNeeded, type GoogleAuth } from '../src/app/drive/googleAuth';

const CLIENT = { id: 'tv-client', secret: 'tv-secret' };

function memoryStore(): KeyValueStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
}

/** Google, standing in: answers the code request, then each poll in turn from `polls`. */
function google(polls: object[], code: object = { device_code: 'dev-1', user_code: 'ABCD-EFGH', verification_url: 'https://www.google.com/device', expires_in: 1800, interval: 5 }) {
  const calls: { url: string; form: URLSearchParams }[] = [];
  let codes = 0;
  const http = (async (url: string, init: RequestInit) => {
    const form = new URLSearchParams(String(init.body));
    calls.push({ url, form });
    if (url.endsWith('/device/code')) return new Response(JSON.stringify(typeof code === 'function' ? (code as (n: number) => object)(codes++) : code));
    if (url.endsWith('/revoke')) return new Response('{}');
    if (form.get('grant_type') === 'refresh_token') return new Response(JSON.stringify(polls.shift() ?? {}));
    return new Response(JSON.stringify(polls.shift() ?? { error: 'authorization_pending' }), { status: 428 });
  }) as typeof fetch;
  return { calls, http };
}

/** The dialog, standing in; `keep` is the checkbox. */
function screen(keep = false) {
  const s = { shown: [] as DeviceCode[], closed: 0, cancel: () => {}, keep };
  const show: ShowCode = (cancel) => {
    s.cancel = cancel;
    return { show: (c) => void s.shown.push(c), keep: () => s.keep, close: () => void s.closed++ };
  };
  return { s, show };
}

/** A clock that moves on by each wait, so the code runs out after enough polls. */
function clock() {
  const c = { t: 1_000_000, waits: [] as number[] };
  return {
    c,
    now: () => c.t,
    sleep: async (ms: number) => {
      c.waits.push(ms);
      c.t += ms;
    },
  };
}

describe('Signing in with a phone (Google’s device sign-in)', () => {
  it('shows the code, waits for access to be allowed, and keeps the sign-in for this visit only', async () => {
    const g = google([{ error: 'authorization_pending' }, { error: 'authorization_pending' }, { access_token: 'access-1', expires_in: 3600, refresh_token: 'refresh-1' }]);
    const { s, show } = screen(false);
    const t = clock();
    const store = memoryStore();
    const auth = new DeviceGoogleAuth(CLIENT, store, show, g.http, t.sleep, t.now);
    expect(await auth.signIn()).toBe('access-1');
    expect(g.calls[0].url).toBe('https://oauth2.googleapis.com/device/code');
    expect(g.calls[0].form.get('scope')).toBe('https://www.googleapis.com/auth/drive.file');
    expect(g.calls[0].form.get('client_secret')).toBeNull();
    const poll = g.calls[1].form;
    expect(poll.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:device_code');
    expect(poll.get('device_code')).toBe('dev-1');
    expect(poll.get('client_secret')).toBe('tv-secret');
    expect(s.shown).toEqual([{ userCode: 'ABCD-EFGH', url: 'https://www.google.com/device', expiresAt: 1_000_000 + 1_800_000 }]);
    expect(t.c.waits).toEqual([5000, 5000, 5000]);
    expect(s.closed).toBe(1);
    expect(auth.ready).toBe(true);
    expect(auth.kept).toBe(true);
    expect(store.map.has(KEPT_KEY)).toBe(false);
  });

  it('keeps the sign-in on the device when asked, and renews from it after a restart without asking', async () => {
    const store = memoryStore();
    const { show } = screen(true);
    const t = clock();
    await new DeviceGoogleAuth(CLIENT, store, show, google([{ access_token: 'a', refresh_token: 'refresh-1' }]).http, t.sleep, t.now).signIn();
    expect(store.map.get(KEPT_KEY)).toBe('refresh-1');

    const g = google([{ access_token: 'access-2', expires_in: 3600 }]);
    const later = new DeviceGoogleAuth(CLIENT, store, () => {
      throw new Error('should not ask');
    }, g.http, t.sleep, t.now);
    expect(later.kept).toBe(true);
    expect(await later.source(() => false)(false)).toBe('access-2');
    expect(g.calls[0].form.get('refresh_token')).toBe('refresh-1');
  });

  it('forgets a sign-in Google no longer accepts, and then needs the person', async () => {
    const store = memoryStore();
    store.setItem(KEPT_KEY, 'old');
    const t = clock();
    const auth = new DeviceGoogleAuth(CLIENT, store, screen().show, google([{ error: 'invalid_grant' }]).http, t.sleep, t.now);
    await expect(auth.source(() => false)(false)).rejects.toBeInstanceOf(SignInNeeded);
    expect(store.map.has(KEPT_KEY)).toBe(false);
    expect(auth.kept).toBe(false);
  });

  it('waits longer when Google says to slow down', async () => {
    const t = clock();
    const auth = new DeviceGoogleAuth(CLIENT, null, screen().show, google([{ error: 'slow_down' }, { error: 'authorization_pending' }, { access_token: 'a' }]).http, t.sleep, t.now);
    await auth.signIn();
    expect(t.c.waits).toEqual([5000, 10000, 10000]);
  });

  it('says so when access is refused on the phone', async () => {
    const { s, show } = screen();
    const t = clock();
    await expect(new DeviceGoogleAuth(CLIENT, null, show, google([{ error: 'access_denied' }]).http, t.sleep, t.now).signIn()).rejects.toThrow(/not allowed/);
    expect(s.closed).toBe(1);
  });

  it('offers a new code when one runs out, and gives up after a few', async () => {
    let n = 0;
    const g = google([], () => ({ device_code: `dev-${++n}`, user_code: `CODE-${n}`, verification_url: 'https://www.google.com/device', expires_in: 20, interval: 5 }) as object);
    const { s, show } = screen();
    const t = clock();
    await expect(new DeviceGoogleAuth(CLIENT, null, show, g.http, t.sleep, t.now).signIn()).rejects.toThrow(/ran out/);
    expect(s.shown.map((c) => c.userCode)).toEqual(['CODE-1', 'CODE-2', 'CODE-3']);
    // Google saying the code expired also moves on to a new one.
    let m = 0;
    const g2 = google([{ error: 'expired_token' }, { access_token: 'a' }], () => ({ device_code: `d${++m}`, user_code: `C${m}`, expires_in: 1800, interval: 5 }) as object);
    const second = screen();
    expect(await new DeviceGoogleAuth(CLIENT, null, second.show, g2.http, t.sleep, t.now).signIn()).toBe('a');
    expect(second.s.shown.map((c) => c.userCode)).toEqual(['C1', 'C2']);
    expect(second.s.shown[1].url).toBe('https://www.google.com/device');
  });

  it('stops when the person closes the window', async () => {
    const g = google([]);
    const { s, show } = screen();
    const t = clock();
    const auth = new DeviceGoogleAuth(CLIENT, null, show, g.http, async (ms) => {
      t.c.t += ms;
      if (t.c.waits.push(ms) === 2) s.cancel();
    }, t.now);
    await expect(auth.signIn()).rejects.toThrow(/closed before it finished/);
    expect(g.calls.filter((c) => c.url.endsWith('/token'))).toHaveLength(1);
    expect(auth.ready).toBe(false);
  });

  it('reports a code request Google refuses', async () => {
    const t = clock();
    const g = google([], { error: 'invalid_client', error_description: 'The OAuth client was not found.' });
    await expect(new DeviceGoogleAuth(CLIENT, null, screen().show, g.http, t.sleep, t.now).signIn()).rejects.toThrow('Google sign-in failed: The OAuth client was not found.');
  });

  it('gives the permission back and forgets the sign-in on sign-out', async () => {
    const store = memoryStore();
    store.setItem(KEPT_KEY, 'refresh-1');
    const g = google([]);
    const auth = new DeviceGoogleAuth(CLIENT, store, screen().show, g.http);
    await auth.signOut();
    expect(g.calls[0].url).toBe('https://oauth2.googleapis.com/revoke');
    expect(g.calls[0].form.get('token')).toBe('refresh-1');
    expect(store.map.size).toBe(0);
    expect(auth.kept).toBe(false);
  });

  it('words the time left on a code', () => {
    expect(minutesLeft(30 * 60_000)).toBe('The code works for 30 more minutes.');
    expect(minutesLeft(20_000)).toBe('The code works for 1 more minute.');
    expect(minutesLeft(-5)).toBe('The code works for 1 more minute.');
  });
});

/** Google's pop-up sign-in, standing in. */
function popup() {
  const p = { signIns: 0, signOuts: 0 };
  const auth: GoogleAuth = {
    get ready() {
      return p.signIns > 0;
    },
    source: () => async () => 'popup-token',
    signIn: async () => (p.signIns++, 'popup-token'),
    remember: () => {},
    signOut: async () => void p.signOuts++,
  };
  return { p, auth };
}

describe('Choosing how to sign in (web version)', () => {
  it('asks when connecting, and carries on the way chosen', async () => {
    const here = popup();
    const t = clock();
    const phone = new DeviceGoogleAuth(CLIENT, memoryStore(), screen().show, google([{ access_token: 'phone-token', expires_in: 3600, refresh_token: 'r' }]).http, t.sleep, t.now);
    let answer: SignInWay | null = 'phone';
    const auth = new ChoosingGoogleAuth(here.auth, phone, async () => answer);
    expect(await auth.signIn(true)).toBe('phone-token');
    expect(here.p.signIns).toBe(0);
    expect(await auth.source(() => false)(false)).toBe('phone-token');

    answer = null;
    await expect(auth.signIn(true)).rejects.toThrow(/closed before it finished/);
    answer = 'here';
    expect(await auth.signIn(true)).toBe('popup-token');
    // The phone's sign-in from before is given back.
    expect(phone.kept).toBe(false);
    expect(await auth.signIn(false)).toBe('popup-token');
    expect(here.p.signIns).toBe(2);
  });

  it('starts with the phone when its sign-in was kept on this device', async () => {
    const store = memoryStore();
    store.setItem(KEPT_KEY, 'kept');
    const here = popup();
    const g = google([{ access_token: 'renewed', expires_in: 3600 }]);
    const auth = new ChoosingGoogleAuth(here.auth, new DeviceGoogleAuth(CLIENT, store, screen().show, g.http), async () => {
      throw new Error('should not ask');
    });
    expect(await auth.source(() => false)(false)).toBe('renewed');
    await auth.signOut();
    expect(store.map.size).toBe(0);
    expect(here.p.signOuts).toBe(0);
  });
});
