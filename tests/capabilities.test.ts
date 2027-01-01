import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function* sources(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* sources(p);
    else if (/\.ts$/.test(e.name)) yield p;
  }
}

/**
 * The page asks the desktop shell by command name; one the shell does not have fails only in the
 * installed app (never in tests or the browser). So: every `invoke('some_command'` in the source
 * must be in the shell's list, and nothing may be left there that the page does not use.
 */
describe('desktop commands', () => {
  it('every command the page calls is one the shell has, and the other way round', () => {
    const used = new Set<string>();
    for (const file of sources('src')) {
      const text = readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(/@tauri-apps\/plugin-(fs|dialog)/);
      for (const m of text.matchAll(/\b(?:invoke|call)(?:<[^()]*>)?\('([a-z_]+)'/g)) used.add(m[1]);
    }
    const list = /generate_handler!\[([^\]]*)\]/.exec(readFileSync('src-tauri/src/lib.rs', 'utf8'))![1];
    const has = list.split(',').map((c) => c.trim().split('::').pop()!).filter(Boolean);
    expect([...used].sort()).toEqual(has.sort());
  });
});

describe('desktop links', () => {
  it('every link the app opens is allowed by the desktop opener scope', async () => {
    const { LINKS } = await import('../src/app/help');
    const caps = JSON.parse(readFileSync('src-tauri/capabilities/default.json', 'utf8')) as { permissions: (string | { identifier: string; allow?: { url: string }[] })[] };
    const scope = caps.permissions.flatMap((p) => (typeof p !== 'string' && p.identifier === 'opener:allow-open-url' ? (p.allow ?? []) : []));
    // Scope entries are a URL, optionally ending in * (anything after it).
    const allowed = (url: string) => scope.some((s) => (s.url.endsWith('*') ? url.startsWith(s.url.slice(0, -1)) : url === s.url));
    expect(Object.values(LINKS).filter((url) => !allowed(url))).toEqual([]);
  });
});

describe('web Content-Security-Policy', () => {
  it('allows the Google addresses the web app uses for Drive, and nothing inline', async () => {
    const { WEB_CSP } = await import('../scripts/csp');
    const directive = (name: string) => WEB_CSP.split('; ').find((d) => d.startsWith(`${name} `))!.split(' ').slice(1);
    const allows = (name: string, url: string) => directive(name).some((s) => s === url || (s.endsWith('/') && url.startsWith(s)) || url.startsWith(`${s}/`));
    const read = (file: string, name: string) => new RegExp(`const ${name} = '([^']+)'`).exec(readFileSync(file, 'utf8'))![1];
    expect(allows('script-src', read('src/app/drive/googleAuth.ts', 'GIS_SCRIPT'))).toBe(true);
    expect(allows('connect-src', read('src/app/drive/driveApi.ts', 'API'))).toBe(true);
    expect(allows('connect-src', read('src/app/drive/driveApi.ts', 'UPLOAD'))).toBe(true);
    // Signing in with a phone talks to Google's token endpoints from the page.
    for (const name of ['CODE_URL', 'TOKEN_URL', 'REVOKE_URL']) expect(allows('connect-src', read('src/app/drive/deviceAuth.ts', name))).toBe(true);
    expect(directive('script-src')).not.toContain("'unsafe-inline'");
    expect(directive('script-src')).not.toContain("'unsafe-eval'");
  });
});
