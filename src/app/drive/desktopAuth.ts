import { tr } from '../../i18n';
import type { TokenSource } from './driveApi';
import { SignInNeeded, type GoogleAuth } from './googleAuth';
import { accessDeniedMessage } from './preview';

/** A short-lived access token: all the page ever gets of the sign-in. */
export interface Pass {
  token: string;
  /** Seconds. */
  expires_in: number;
}

/** Why the shell could not sign in (`Failure` in google.rs). */
export interface SignInFailure {
  kind: 'unavailable' | 'unreachable' | 'mismatch' | 'refused' | 'other';
  detail?: string;
}

/** What the desktop shell does for sign-in (src-tauri/src/google.rs); a stand-in in tests. */
export interface DesktopSignIn {
  /** Whether this build has VormCraft's desktop client at Google. */
  available(): Promise<boolean>;
  /** Google's sign-in in the browser; the lasting sign-in is kept by the shell. */
  signIn(chooseAccount: boolean, hint: string | undefined): Promise<Pass>;
  /** A new token from the kept sign-in, or null if there is none (or Google no longer accepts it). */
  renew(): Promise<Pass | null>;
  /** Give the permission back to Google and forget the sign-in. */
  signOut(token: string | null): Promise<void>;
}

export function tauriSignIn(): DesktopSignIn {
  const call = async <T>(cmd: string, args?: Record<string, unknown>) => (await import('@tauri-apps/api/core')).invoke<T>(cmd, args);
  return {
    available: () => call('google_available'),
    signIn: (chooseAccount, hint) => call('google_sign_in', { chooseAccount, hint: hint ?? null }),
    renew: () => call('google_renew'),
    signOut: (token) => call('google_sign_out', { token }),
  };
}

/** The shell's failure, in words. */
function told(err: unknown): Error {
  const f = err as Partial<SignInFailure> | null;
  const failed = (why: string | undefined) => tr('Google sign-in failed{why}', { why: why ? `: ${why}` : '' });
  switch (f?.kind) {
    case 'unavailable':
      return new Error(tr('This copy of VormCraft was built without Google Drive.'));
    case 'unreachable':
      return new Error(tr('Google could not be reached. Check the internet connection.'));
    case 'mismatch':
      return new Error(tr('Google sign-in did not finish (the answer did not match). Try again.'));
    case 'refused':
      return new Error(f.detail === 'access_denied' ? accessDeniedMessage() : failed(f.detail));
    case 'other':
      return new Error(f.detail || failed(undefined));
    default:
      return err instanceof Error ? err : new Error(failed(String(err)));
  }
}

/**
 * The desktop app's sign-in. The shell does all of it: Google's page in the person's own browser
 * (with PKCE), and keeping the lasting sign-in in Windows Credential Manager (or a Linux
 * keyring), so it carries over between sessions and a token that runs out is renewed without
 * asking. This page only holds the access token in use, which lasts about an hour.
 */
export class DesktopGoogleAuth implements GoogleAuth {
  private token: string | null = null;
  private expires = 0;
  private renewing: Promise<string | null> | null = null;

  constructor(
    private hint: string | undefined,
    private readonly native: DesktopSignIn = tauriSignIn(),
  ) {}

  get ready(): boolean {
    return this.token !== null && Date.now() < this.expires - 60_000;
  }

  source(interactive: () => boolean): TokenSource {
    return async (renew) => {
      if (this.ready && !renew) return this.token!;
      const renewed = await this.renew();
      if (renewed) return renewed;
      if (!interactive()) throw new SignInNeeded();
      return this.signIn(false);
    };
  }

  private took(p: Pass): string {
    this.token = p.token;
    this.expires = Date.now() + p.expires_in * 1000;
    return this.token;
  }

  private renew(): Promise<string | null> {
    this.renewing ??= (async () => {
      try {
        const p = await this.native.renew();
        return p && this.took(p);
      } catch (err) {
        throw told(err);
      } finally {
        this.renewing = null;
      }
    })();
    return this.renewing;
  }

  async signIn(chooseAccount: boolean): Promise<string> {
    try {
      return this.took(await this.native.signIn(chooseAccount, chooseAccount ? undefined : this.hint));
    } catch (err) {
      throw told(err);
    }
  }

  remember(email: string): void {
    this.hint = email || undefined;
  }

  /** Disconnect: give the permission back to Google and forget the sign-in on this computer. */
  async signOut(): Promise<void> {
    const token = this.token;
    this.token = null;
    this.expires = 0;
    await this.native.signOut(token).catch(() => undefined);
  }
}
