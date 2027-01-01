import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBackupStore } from '../src/app/backups';
import { createFileHost } from '../src/app/files';

/** The desktop shell, standing in (src-tauri/src/files.rs, which has tests of its own). */
const shell = vi.hoisted(() => ({ calls: [] as { cmd: string; args: unknown; headers?: Record<string, string> }[], answer: {} as Record<string, unknown> }));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: unknown, options?: { headers: Record<string, string> }) => {
    shell.calls.push({ cmd, args, headers: options?.headers });
    return shell.answer[cmd];
  },
}));
vi.mock('@tauri-apps/api/path', () => ({ documentDir: async () => 'C:\\Docs', join: async (...p: string[]) => p.join('\\') }));

const VORM = { name: 'VormCraft model', extensions: ['vorm'] };
const bytes = (text: string) => new TextEncoder().encode(text);

beforeEach(() => {
  shell.calls = [];
  shell.answer = {};
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
});
afterEach(() => vi.unstubAllGlobals());

describe('desktop file access', () => {
  it('the page has no free access to files, windows for choosing them, or Google’s sign-in addresses', () => {
    const { permissions } = JSON.parse(readFileSync('src-tauri/capabilities/default.json', 'utf8')) as { permissions: (string | { identifier: string })[] };
    const names = permissions.map((p) => (typeof p === 'string' ? p : p.identifier));
    expect(names.filter((n) => /^(fs|dialog|shell|http):|reveal/.test(n))).toEqual([]);
    expect(readFileSync('src-tauri/tauri.conf.json', 'utf8')).not.toContain('oauth2.googleapis.com');
  });

  it('opens the file chosen in the shell’s window', async () => {
    shell.answer = { pick_open: 'C:\\In\\Kök.vorm', file_read: bytes('{"é":1}').buffer };
    expect(await (await createFileHost()).open(VORM)).toEqual({ name: 'Kök.vorm', path: 'C:\\In\\Kök.vorm', text: '{"é":1}' });
    shell.answer = { pick_open: null };
    expect(await (await createFileHost()).openBinary(VORM)).toBeNull();
  });

  it('saves over a file it knows without asking', async () => {
    shell.answer = { file_writable: true };
    const host = await createFileHost();
    expect(await host.save(bytes('x'), 'ignored', VORM, 'C:\\In\\Kök.vorm')).toEqual({ name: 'Kök.vorm', path: 'C:\\In\\Kök.vorm' });
    expect(shell.calls.map((c) => c.cmd)).toEqual(['file_writable', 'file_write']);
    expect(decodeURIComponent(shell.calls[1].headers!.path)).toBe('C:\\In\\Kök.vorm');
  });

  it('asks where, starting at its own place, for a file the shell does not know', async () => {
    shell.answer = { file_writable: false, pick_save: 'D:\\Out\\Shed.vorm' };
    const host = await createFileHost();
    expect(await host.save(bytes('x'), 'ignored', VORM, 'C:\\In\\Shed.vorm')).toEqual({ name: 'Shed.vorm', path: 'D:\\Out\\Shed.vorm' });
    expect(shell.calls[1]).toMatchObject({ cmd: 'pick_save', args: { start: 'C:\\In\\Shed.vorm' } });
    shell.answer = { file_writable: false, pick_save: null };
    shell.calls = [];
    expect(await host.save('text', 'Shed.obj', VORM)).toBeNull();
    expect(shell.calls).toEqual([{ cmd: 'pick_save', args: { start: 'C:\\Docs\\Shed.obj', filter: VORM }, headers: undefined }]);
  });

  it('autosaved copies go through their own commands, in the folder from Settings', async () => {
    shell.answer = { backup_read: bytes('{}').buffer, backup_list: [] };
    let folder: string | null = null;
    const store = await createBackupStore(() => folder);
    await store.write('Shed-1.autosave.vorm', '{}');
    folder = 'D:\\Köpior';
    await store.write('Shed-1.autosave.vorm', '{}');
    expect(await store.read('Shed-1.autosave.vorm')).toBe('{}');
    expect(shell.calls.map((c) => c.headers?.folder && decodeURIComponent(c.headers.folder))).toEqual([undefined, 'D:\\Köpior', undefined]);
    expect(shell.calls[2].args).toEqual({ folder: 'D:\\Köpior', name: 'Shed-1.autosave.vorm' });
  });
});
