/**
 * File System Access API（FileSystemDirectoryHandle）の上の VFS。
 * 共有フォルダ（利用者が選んだ、Drive for desktop で同期しているフォルダ）と、ローカルの保存場所（OPFS）の両方に使う。
 *
 * 罠（2026-12-15 に Chrome 158 で実測）:
 *   - createWritable() で書いている間、同じフォルダに「<名前>.crswap」が見える。閉じると置き換わる。
 *     共有フォルダでは Drive for desktop がこれを一瞬同期しうる。記録では ignore.ts が外し、共有では一時名＋改名を使う。
 *   - FileSystemFileHandle.move(新しい名前) は、行き先が既にあれば置き換える（OPFS で実測）。
 *     ローカルのフォルダ（Drive for desktop の配下）で使えるか・同じかは【未検証】。publish は改名の前に行き先が無いことを確かめ、
 *     改名が失敗したら写し（行き先へ直接書いて一時名を消す）で代える（core/vfs.ts の renameOrCopy。読み手はハッシュを確かめる）。
 */
import { NotFoundError, splitPath, type VEntry, type VFileInfo, type Vfs } from '../core/vfs.js';

function isNotFound(e: unknown): boolean {
    const n = (e as { name?: string })?.name;
    return n === 'NotFoundError' || n === 'TypeMismatchError';
}

export class HandleVfs implements Vfs {
    /** フォルダのハンドルのキャッシュ（毎回ルートからたどると遅いため）。1 回の操作ごとに作り直す前提 */
    private dirs = new Map<string, FileSystemDirectoryHandle>();

    constructor(readonly root: FileSystemDirectoryHandle) {
        this.dirs.set('', root);
    }

    private async dir(path: string, create: boolean): Promise<FileSystemDirectoryHandle | null> {
        const cached = this.dirs.get(path);
        if (cached) { return cached; }
        let d = this.root;
        let cur = '';
        for (const p of splitPath(path)) {
            cur = cur ? `${cur}/${p}` : p;
            const c = this.dirs.get(cur);
            if (c) { d = c; continue; }
            try {
                d = await d.getDirectoryHandle(p, { create });
            } catch (e) {
                if (isNotFound(e)) { return null; }
                throw e;
            }
            this.dirs.set(cur, d);
        }
        return d;
    }

    private async fileHandle(path: string, create: boolean): Promise<FileSystemFileHandle | null> {
        const parts = splitPath(path);
        const name = parts.pop();
        if (name === undefined) { return null; }
        const d = await this.dir(parts.join('/'), create);
        if (!d) { return null; }
        try {
            return await d.getFileHandle(name, { create });
        } catch (e) {
            if (isNotFound(e)) { return null; }
            throw e;
        }
    }

    async list(dir: string): Promise<VEntry[] | null> {
        const d = await this.dir(dir, false);
        if (!d) { return null; }
        const out: VEntry[] = [];
        try {
            for await (const [name, h] of d.entries()) {
                out.push({ name, kind: h.kind === 'directory' ? 'dir' : 'file' });
            }
        } catch (e) {
            if (isNotFound(e)) { this.dirs.delete(dir); return null; }
            throw e;
        }
        return out;
    }

    async stat(path: string): Promise<VFileInfo | null> {
        const h = await this.fileHandle(path, false);
        if (!h) { return null; }
        try {
            const f = await h.getFile();
            return { size: f.size, mtime: f.lastModified };
        } catch (e) {
            if (isNotFound(e)) { return null; }
            throw e;
        }
    }

    async open(path: string): Promise<(VFileInfo & { blob: Blob }) | null> {
        const h = await this.fileHandle(path, false);
        if (!h) { return null; }
        try {
            const f = await h.getFile();
            return { size: f.size, mtime: f.lastModified, blob: f };
        } catch (e) {
            if (isNotFound(e)) { return null; }
            throw e;
        }
    }

    async read(path: string): Promise<Uint8Array> {
        const h = await this.fileHandle(path, false);
        if (!h) { throw new NotFoundError(path); }
        try {
            return new Uint8Array(await (await h.getFile()).arrayBuffer());
        } catch (e) {
            if (isNotFound(e)) { throw new NotFoundError(path); }
            throw e;
        }
    }

    async write(path: string, data: Uint8Array): Promise<void> {
        const h = await this.fileHandle(path, true);
        if (!h) { throw new Error(`書けない: ${path}`); }
        const w = await h.createWritable({ keepExistingData: false });
        try {
            await w.write(data as Uint8Array<ArrayBuffer>);
            await w.close();
        } catch (e) {
            await w.abort().catch(() => undefined);
            throw e;
        }
    }

    async rename(dir: string, from: string, to: string): Promise<void> {
        const h = await this.fileHandle(dir ? `${dir}/${from}` : from, false);
        if (!h) { throw new NotFoundError(`${dir}/${from}`); }
        // move() は Chrome 110 以降の FileSystemHandle にある（型定義に無いことがあるので、形を確かめて呼ぶ）
        // 使えない・失敗したときは投げるだけ。呼び出し側（core/vfs.ts の renameOrCopy）が「写して元を消す」で代える
        const mv = (h as unknown as { move?: (name: string) => Promise<void> }).move;
        if (typeof mv !== 'function') {
            const e = new Error('このブラウザは改名（move）に対応していません');
            e.name = 'NotSupportedError';
            throw e;
        }
        await mv.call(h, to);
    }

    async mkdirp(dir: string): Promise<void> {
        await this.dir(dir, true);
    }

    async remove(path: string, recursive = false): Promise<void> {
        const parts = splitPath(path);
        const name = parts.pop();
        if (name === undefined) {
            for await (const [n] of this.root.entries()) { await this.root.removeEntry(n, { recursive: true }); }
            this.dirs = new Map([['', this.root]]);
            return;
        }
        const d = await this.dir(parts.join('/'), false);
        if (!d) { return; }
        try {
            await d.removeEntry(name, { recursive });
        } catch (e) {
            if (isNotFound(e)) { return; }
            throw e;
        }
        // 消したフォルダの下のキャッシュを捨てる
        for (const k of [...this.dirs.keys()]) { if (k === path || k.startsWith(`${path}/`)) { this.dirs.delete(k); } }
    }
}
