export class MemoryMeta {
    kv = new Map();
    records = new Map();
    /** テスト用: commit の前に呼ぶ。例外を投げると commit が失敗する（途中で止まった、を真似る） */
    beforeCommit = null;
    async get(key) {
        const v = this.kv.get(key);
        // 呼び出し側が書き換えても中身が変わらないよう、写しを返す（IndexedDB の structured clone と同じ振る舞い）
        return v === undefined ? undefined : structuredClone(v);
    }
    async commit(records, kv, delKeys = []) {
        this.beforeCommit?.();
        for (const r of records) {
            this.records.set(r.hash, structuredClone(r));
        }
        for (const [k, v] of Object.entries(kv)) {
            this.kv.set(k, structuredClone(v));
        }
        for (const k of delKeys) {
            this.kv.delete(k);
        }
    }
    async getRecord(hash) {
        const r = this.records.get(hash);
        return r ? structuredClone(r) : undefined;
    }
    async hasRecord(hash) {
        return this.records.has(hash);
    }
    async allRecords() {
        return [...this.records.values()].map((r) => structuredClone(r));
    }
    async clear() {
        this.kv.clear();
        this.records.clear();
    }
}
//# sourceMappingURL=meta.js.map