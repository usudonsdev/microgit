/**
 * メモリ上の VFS。単体テストで、共有フォルダ・ローカルの保存場所・利用者のフォルダの代わりに使う。
 * 拡張機能の本体からは使わない（esbuild の束に入らない。scripts/static-checks.mjs が確かめる）。
 *
 * 「Drive の同期」を真似るため、ファイルの一覧をそのまま別の MemVfs へ写す copyTo を持つ。
 */
import { NotFoundError, splitPath } from './vfs.js';
export class MemVfs {
    root = { kind: 'dir', children: new Map() };
    /** 時刻を進める元。テストで「更新時刻が変わった」を作るため、書くたびに 1 進める */
    clock = 1_700_000_000_000;
    /** テスト用: 書き込みの前に呼ぶ。例外を投げると書き込みが失敗する（容量不足・権限なしを真似る） */
    beforeWrite = null;
    /** テスト用: 読み込みのたびに呼ぶ（読んでいる途中に書き換わる、を真似る） */
    onRead = null;
    walk(parts, create) {
        let d = this.root;
        for (const p of parts) {
            let c = d.children.get(p);
            if (!c) {
                if (!create) {
                    return null;
                }
                c = { kind: 'dir', children: new Map() };
                d.children.set(p, c);
            }
            if (c.kind !== 'dir') {
                return null;
            }
            d = c;
        }
        return d;
    }
    getFileNode(path) {
        const parts = splitPath(path);
        const name = parts.pop();
        if (name === undefined) {
            return null;
        }
        const d = this.walk(parts, false);
        const f = d?.children.get(name);
        return f && f.kind === 'file' ? f : null;
    }
    async list(dir) {
        const d = this.walk(splitPath(dir), false);
        if (!d) {
            return null;
        }
        return [...d.children.entries()].map(([name, c]) => ({ name, kind: c.kind }));
    }
    async stat(path) {
        const f = this.getFileNode(path);
        return f ? { size: f.data.byteLength, mtime: f.mtime } : null;
    }
    async open(path) {
        const f = this.getFileNode(path);
        if (!f) {
            return null;
        }
        this.onRead?.(path);
        // 写しを渡す（読んでいる途中に書き換えられても、渡した Blob は変わらない。本物の File と同じ）
        return { size: f.data.byteLength, mtime: f.mtime, blob: new Blob([f.data.slice()]) };
    }
    async read(path) {
        const f = this.getFileNode(path);
        if (!f) {
            throw new NotFoundError(path);
        }
        this.onRead?.(path);
        return f.data.slice();
    }
    async write(path, data) {
        this.beforeWrite?.(path);
        const parts = splitPath(path);
        const name = parts.pop();
        if (name === undefined) {
            throw new Error('ルートには書けない');
        }
        const d = this.walk(parts, true);
        if (!d) {
            throw new Error(`フォルダを作れない: ${path}`);
        }
        const old = d.children.get(name);
        if (old && old.kind === 'dir') {
            throw new Error(`フォルダがある: ${path}`);
        }
        d.children.set(name, { kind: 'file', data: data.slice(), mtime: ++this.clock });
    }
    async rename(dir, from, to) {
        const d = this.walk(splitPath(dir), false);
        const f = d?.children.get(from);
        if (!d || !f) {
            throw new NotFoundError(`${dir}/${from}`);
        }
        d.children.delete(from);
        d.children.set(to, f);
    }
    async mkdirp(dir) {
        this.walk(splitPath(dir), true);
    }
    async remove(path, recursive = false) {
        const parts = splitPath(path);
        const name = parts.pop();
        if (name === undefined) {
            this.root.children.clear();
            return;
        }
        const d = this.walk(parts, false);
        const c = d?.children.get(name);
        if (!d || !c) {
            return;
        }
        if (c.kind === 'dir' && c.children.size && !recursive) {
            throw new Error(`空でないフォルダ: ${path}`);
        }
        d.children.delete(name);
    }
    // ---- テスト用の便利な関数 ----
    /** 文字列を書く（利用者が文書を保存した、を真似る） */
    async writeText(path, text) {
        await this.write(path, new TextEncoder().encode(text));
    }
    async readText(path) {
        return new TextDecoder().decode(await this.read(path));
    }
    /** 全ファイルのパスの一覧（並べ替え済み） */
    allFiles(prefix = '') {
        const out = [];
        const rec = (d, base) => {
            for (const [n, c] of d.children) {
                const p = base ? `${base}/${n}` : n;
                if (c.kind === 'dir') {
                    rec(c, p);
                }
                else {
                    out.push(p);
                }
            }
        };
        const start = this.walk(splitPath(prefix), false);
        if (start) {
            rec(start, prefix);
        }
        return out.sort();
    }
    /**
     * Drive の同期を真似る: filter に合うファイルを、別の MemVfs へ同じパスで写す（更新時刻は写し先で新しくなる）。
     * filter で一部だけ写すと「記録だけ先に届いた」などを作れる。
     */
    async copyTo(dest, filter = () => true) {
        const copied = [];
        for (const p of this.allFiles()) {
            if (!filter(p)) {
                continue;
            }
            await dest.write(p, await this.read(p));
            copied.push(p);
        }
        return copied;
    }
}
//# sourceMappingURL=memvfs.js.map