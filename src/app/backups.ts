import { isTauri } from './files';
import { tr } from '../i18n';

/** An autosaved copy in the backup folder. */
export interface BackupEntry {
  name: string;
  /** When it was written (milliseconds since 1970). */
  modified: number;
}

/**
 * Where autosaved copies live: a real folder on the desktop (the app's data folder, or one chosen
 * in Settings), or the browser's own storage in the web version.
 */
export interface BackupStore {
  /** Where the copies are, for showing in Settings. */
  describe(): Promise<string>;
  write(name: string, text: string): Promise<void>;
  read(name: string): Promise<string>;
  remove(name: string): Promise<void>;
  list(): Promise<BackupEntry[]>;
}

export async function createBackupStore(folder: () => string | null): Promise<BackupStore> {
  return isTauri() ? folderStore(folder) : browserStore();
}

async function folderStore(chosen: () => string | null): Promise<BackupStore> {
  const { invoke } = await import('@tauri-apps/api/core');
  return {
    describe: () => invoke('backup_folder', { folder: chosen() }),
    async write(name, text) {
      const folder = chosen();
      const headers = { name: encodeURIComponent(name), ...(folder ? { folder: encodeURIComponent(folder) } : {}) };
      await invoke('backup_write', new TextEncoder().encode(text), { headers });
    },
    read: async (name) => new TextDecoder().decode(await invoke<ArrayBuffer>('backup_read', { folder: chosen(), name })),
    remove: (name) => invoke('backup_remove', { folder: chosen(), name }),
    list: () => invoke('backup_list', { folder: chosen() }),
  };
}

/** The web version: copies in IndexedDB (localStorage is too small for models with textures). */
function browserStore(): BackupStore {
  const db = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('vormcraft-backups', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('files');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const run = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const store = (await db).transaction('files', mode).objectStore('files');
    return new Promise((resolve, reject) => {
      const req = fn(store);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  };
  return {
    describe: async () => tr('This browser’s storage'),
    write: async (name, text) => void (await run('readwrite', (s) => s.put({ text, modified: Date.now() }, name))),
    read: async (name) => ((await run('readonly', (s) => s.get(name))) as { text: string }).text,
    remove: async (name) => void (await run('readwrite', (s) => s.delete(name))),
    async list() {
      const keys = (await run('readonly', (s) => s.getAllKeys())) as string[];
      const values = (await run('readonly', (s) => s.getAll())) as { modified: number }[];
      return keys.map((name, i) => ({ name, modified: values[i]?.modified ?? 0 }));
    },
  };
}
