/**
 * IndexedDB の上の MetaStore と、フォルダのハンドルの置き場。
 *
 * なぜ IndexedDB か: FileSystemDirectoryHandle を保存できるのは IndexedDB だけ（chrome.storage は JSON しか持てない）。
 * 拡張機能のページと Service Worker は同じ origin（chrome-extension://<ID>）なので、同じデータベースを読める
 * （2026-12-15 に Chrome 158 で実測: ページで保存したハンドルを Service Worker で読み、queryPermission が granted）。
 *
 * ストア:
 *   kv       … 端末・チーム・索引・共有済みの位置など（core/engine.ts の K）
 *   records  … 記録（キーは記録のハッシュ）
 *   handles  … 共有フォルダのハンドル（キー 'folder'）。meta の clear では消さない（clearAll で消す）
 */
import type { MetaStore } from '../core/meta.js';
import type { StoredRecord } from '../core/model.js';

const DB_NAME = 'vereve-drive';
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
    if (!dbPromise) {
        dbPromise = new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = () => {
                const db = req.result;
                for (const s of ['kv', 'records', 'handles']) {
                    if (!db.objectStoreNames.contains(s)) { db.createObjectStore(s); }
                }
            };
            req.onsuccess = () => {
                const db = req.result;
                // 別のページが版を上げようとしたら閉じる（古い接続が残って開けなくなるのを防ぐ）
                db.onversionchange = () => { db.close(); dbPromise = null; };
                resolve(db);
            };
            req.onerror = () => { dbPromise = null; reject(req.error); };
        });
    }
    return dbPromise;
}

function done(tx: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB のトランザクションが中止された'));
    });
}

function req<T>(r: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
    });
}

export class IdbMeta implements MetaStore {
    async get<T>(key: string): Promise<T | undefined> {
        const db = await openDb();
        return req(db.transaction('kv').objectStore('kv').get(key)) as Promise<T | undefined>;
    }

    async commit(records: StoredRecord[], kv: Record<string, unknown>, delKeys: string[] = [], delRecords: string[] = []): Promise<void> {
        const db = await openDb();
        const tx = db.transaction(['kv', 'records'], 'readwrite');
        const rs = tx.objectStore('records');
        const ks = tx.objectStore('kv');
        for (const r of records) { rs.put(r, r.hash); }
        for (const [k, v] of Object.entries(kv)) { ks.put(v, k); }
        for (const k of delKeys) { ks.delete(k); }
        for (const h of delRecords) { rs.delete(h); }
        await done(tx);
    }

    async getRecord(hash: string): Promise<StoredRecord | undefined> {
        const db = await openDb();
        return req(db.transaction('records').objectStore('records').get(hash)) as Promise<StoredRecord | undefined>;
    }

    async hasRecord(hash: string): Promise<boolean> {
        const db = await openDb();
        return (await req(db.transaction('records').objectStore('records').count(hash))) > 0;
    }

    async allRecords(): Promise<StoredRecord[]> {
        const db = await openDb();
        return req(db.transaction('records').objectStore('records').getAll()) as Promise<StoredRecord[]>;
    }

    async clear(): Promise<void> {
        const db = await openDb();
        const tx = db.transaction(['kv', 'records'], 'readwrite');
        tx.objectStore('kv').clear();
        tx.objectStore('records').clear();
        await done(tx);
    }
}

export async function saveFolderHandle(h: FileSystemDirectoryHandle | null): Promise<void> {
    const db = await openDb();
    const tx = db.transaction('handles', 'readwrite');
    if (h) { tx.objectStore('handles').put(h, 'folder'); } else { tx.objectStore('handles').delete('folder'); }
    await done(tx);
}

export async function loadFolderHandle(): Promise<FileSystemDirectoryHandle | null> {
    const db = await openDb();
    return ((await req(db.transaction('handles').objectStore('handles').get('folder'))) as FileSystemDirectoryHandle | undefined) ?? null;
}
