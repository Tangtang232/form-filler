// Knowledge base persisted in the extension's IndexedDB (shared by options page,
// popup and background service worker — all run on the extension origin).
import type { KbItem } from './types';

const DB_NAME = 'ai-autofill';
const STORE = 'kb';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    const req = fn(store);
    let result: T | undefined;
    if (req) req.onsuccess = () => (result = req.result);
    t.oncomplete = () => {
      db.close();
      resolve(result);
    };
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export function newId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export async function listItems(): Promise<KbItem[]> {
  const items = (await tx<KbItem[]>('readonly', (s) => s.getAll())) ?? [];
  return items.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function putItem(item: KbItem): Promise<void> {
  await tx('readwrite', (s) => s.put(item));
}

export async function deleteItem(id: string): Promise<void> {
  await tx('readwrite', (s) => s.delete(id));
}

export async function replaceAll(items: KbItem[]): Promise<void> {
  await tx('readwrite', (s) => {
    s.clear();
    for (const it of items) s.put(it);
  });
}

export async function mergeItems(items: KbItem[]): Promise<void> {
  await tx('readwrite', (s) => {
    for (const it of items) s.put(it);
  });
}

export function isKbItem(x: unknown): x is KbItem {
  const o = x as KbItem;
  return !!o && typeof o.id === 'string' && typeof o.title === 'string' && typeof o.content === 'string' &&
    (o.type === 'document' || o.type === 'note') && Array.isArray(o.tags);
}
