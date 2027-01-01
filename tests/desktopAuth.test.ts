import { describe, expect, it } from 'vitest';
import { DesktopGoogleAuth, type DesktopSignIn, type Pass } from '../src/app/drive/desktopAuth';
import { SignInNeeded } from '../src/app/drive/googleAuth';

/** The desktop shell, standing in (the real one, and its exchange with Google, is tested in google.rs). */
function shell(over: Partial<DesktopSignIn> = {}) {
  const calls: unknown[][] = [];
  const log = <A extends unknown[], T>(name: string, f: (...a: A) => Promise<T>) => (...a: A) => (calls.push([name, ...a]), f(...a));
  const native: DesktopSignIn = {
    available: async () => true,
    signIn: log('signIn', over.signIn ?? (async () => ({ token: 'access-1', expires_in: 3600 }))),
    renew: log('renew', over.renew ?? (async () => null)),
    signOut: log('signOut', over.signOut ?? (async () => undefined)),
  };
  return { calls, native };
}
const fails = (failure: object) => async (): Promise<Pass> => Promise.reject(failure);

describe('Desktop app Google sign-in', () => {
  it('signs in through the shell and keeps the token for its hour', async () => {
    const s = shell();
    const auth = new DesktopGoogleAuth('me@example.com', s.native);
    expect(await auth.signIn(false)).toBe('access-1');
    expect(auth.ready).toBe(true);
    expect(await auth.source(() => false)(false)).toBe('access-1');
    // Another account: Google asks which, with no hint.
    await auth.signIn(true);
    expect(s.calls).toEqual([['signIn', false, 'me@example.com'], ['signIn', true, undefined]]);
  });

  it('says what went wrong', async () => {
    const says = (f: object) => expect(new DesktopGoogleAuth(undefined, shell({ signIn: fails(f) }).native).signIn(false)).rejects;
    await says({ kind: 'mismatch' }).toThrow(/did not match/);
    await says({ kind: 'refused', detail: 'access_denied' }).toThrow(/not allowed/);
    await says({ kind: 'refused', detail: 'Bad code' }).toThrow('Google sign-in failed: Bad code');
    await says({ kind: 'refused', detail: '' }).toThrow(/^Google sign-in failed$/);
    await says({ kind: 'unreachable' }).toThrow(/could not be reached/);
    await says({ kind: 'unavailable' }).toThrow(/without Google Drive/);
    await says({ kind: 'other', detail: 'Google sign-in was cancelled.' }).toThrow('Google sign-in was cancelled.');
  });

  it('renews from the kept sign-in without asking, once for requests made together', async () => {
    const s = shell({ renew: async () => ({ token: 'access-2', expires_in: 3600 }) });
    const source = new DesktopGoogleAuth(undefined, s.native).source(() => false);
    expect(await Promise.all([source(false), source(false)])).toEqual(['access-2', 'access-2']);
    expect(await source(false)).toBe('access-2');
    expect(s.calls).toEqual([['renew']]);
    // Google refused the token: a new one even though its hour is not over.
    await source(true);
    expect(s.calls).toHaveLength(2);
  });

  it('with no kept sign-in it needs the person', async () => {
    const s = shell();
    const auth = new DesktopGoogleAuth(undefined, s.native);
    await expect(auth.source(() => false)(false)).rejects.toBeInstanceOf(SignInNeeded);
    expect(await auth.source(() => true)(false)).toBe('access-1');
  });

  it('being offline does not count as signed out', async () => {
    const auth = new DesktopGoogleAuth(undefined, shell({ renew: fails({ kind: 'unreachable' }) }).native);
    await expect(auth.source(() => true)(false)).rejects.toThrow(/could not be reached/);
  });

  it('disconnecting forgets the token and has the shell take the sign-in back', async () => {
    const s = shell();
    const auth = new DesktopGoogleAuth(undefined, s.native);
    await auth.signIn(false);
    await auth.signOut();
    expect(s.calls.at(-1)).toEqual(['signOut', 'access-1']);
    expect(auth.ready).toBe(false);
  });
});
