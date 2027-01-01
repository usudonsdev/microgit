/**
 * 層から読んだ部品の手元のキャッシュ（IndexedDB）。部品は中身で名付けていて変わらないので、消す決まりは要らない。
 * 読んだ部品は使う前にハッシュで確かめる（engine.ts）ので、キャッシュが壊れても違う中身を使わない。
 * 容量: ブラウザが決める上限を超えると書けない。そのときは書かずに進む（Drive から読み直すだけ）。
 */
import type { ByteCache } from '../core/engine.ts';

const DB = 'vereve-drive-web';
const STORE = 'bytes';

export class IdbCache implements ByteCache {
    private readonly db: Promise<IDBDatabase>;

    constructor() {
        this.db = new Promise((resolve, reject) => {
            const r = indexedDB.open(DB, 1);
            r.onupgradeneeded = () => { r.result.createObjectStore(STORE); };
            r.onsuccess = () => resolve(r.result);
            r.onerror = () => reject(r.error);
        });
    }

    async get(key: string): Promise<Uint8Array | undefined> {
        try {
            const db = await this.db;
            return await new Promise((resolve, reject) => {
                const r = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
                r.onsuccess = () => resolve(r.result instanceof Uint8Array ? r.result : undefined);
                r.onerror = () => reject(r.error);
            });
        } catch {
            return undefined;
        }
    }

    async put(key: string, bytes: Uint8Array): Promise<void> {
        try {
            const db = await this.db;
            await new Promise<void>((resolve, reject) => {
                const t = db.transaction(STORE, 'readwrite');
                t.objectStore(STORE).put(bytes, key);
                t.oncomplete = () => resolve();
                t.onerror = () => reject(t.error);
            });
        } catch {
            // 書けなくても進む
        }
    }
}
