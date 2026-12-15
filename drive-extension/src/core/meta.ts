/**
 * 小さな情報（記録・索引・端末・チーム・共有済みの位置）の置き場の境界。
 * ブラウザでは IndexedDB（src/platform/idbmeta.ts）、テストではメモリ（MemoryMeta）。
 *
 * なぜ commit を 1 つの操作にするか: 「記録を足す」と「索引・次の連番・前の記録を更新する」が
 * 途中で切れる（Service Worker が止められる、ブラウザが落ちる）と、同じ変更を 2 回記録したり、
 * 連番が飛んだりする。IndexedDB の 1 つのトランザクションでまとめて書く。
 */
import type { StoredRecord } from './model.js';

export interface MetaStore {
    get<T>(key: string): Promise<T | undefined>;
    /** 記録と、いくつかの kv を一度に書く（全部書けるか、何も書かないか）。delRecords は消す記録のハッシュ */
    commit(records: StoredRecord[], kv: Record<string, unknown>, delKeys?: string[], delRecords?: string[]): Promise<void>;
    getRecord(hash: string): Promise<StoredRecord | undefined>;
    hasRecord(hash: string): Promise<boolean>;
    allRecords(): Promise<StoredRecord[]>;
    /** 全部消す（設定の「この PC の履歴を全部消す」） */
    clear(): Promise<void>;
}

export class MemoryMeta implements MetaStore {
    kv = new Map<string, unknown>();
    records = new Map<string, StoredRecord>();
    /** テスト用: commit の前に呼ぶ。例外を投げると commit が失敗する（途中で止まった、を真似る） */
    beforeCommit: (() => void) | null = null;

    async get<T>(key: string): Promise<T | undefined> {
        const v = this.kv.get(key);
        // 呼び出し側が書き換えても中身が変わらないよう、写しを返す（IndexedDB の structured clone と同じ振る舞い）
        return v === undefined ? undefined : structuredClone(v) as T;
    }

    async commit(records: StoredRecord[], kv: Record<string, unknown>, delKeys: string[] = [], delRecords: string[] = []): Promise<void> {
        this.beforeCommit?.();
        for (const h of delRecords) { this.records.delete(h); }
        for (const r of records) { this.records.set(r.hash, structuredClone(r)); }
        for (const [k, v] of Object.entries(kv)) { this.kv.set(k, structuredClone(v)); }
        for (const k of delKeys) { this.kv.delete(k); }
    }

    async getRecord(hash: string): Promise<StoredRecord | undefined> {
        const r = this.records.get(hash);
        return r ? structuredClone(r) : undefined;
    }

    async hasRecord(hash: string): Promise<boolean> {
        return this.records.has(hash);
    }

    async allRecords(): Promise<StoredRecord[]> {
        return [...this.records.values()].map((r) => structuredClone(r));
    }

    async clear(): Promise<void> {
        this.kv.clear();
        this.records.clear();
    }
}
