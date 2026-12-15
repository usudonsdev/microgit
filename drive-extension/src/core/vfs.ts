/**
 * ファイルの読み書きを抽象化した小さな境界（VFS）。
 *
 * なぜ: 記録・共有・取り込み・復元の中心の処理を、ブラウザ（File System Access API・OPFS）と
 * Node のテスト（メモリ上の FS）の両方で同じコードのまま動かすため。中心の処理はこの型だけを見る。
 *
 * パスは「/」区切りの相対パス（先頭・末尾の「/」なし）。空文字はそのフォルダ自身を指す。
 * 「..」や「.」は使わない（呼び出し側で作らない。splitPath が拒む）。
 */

export interface VEntry {
    name: string;
    kind: 'file' | 'dir';
}

export interface VFileInfo {
    size: number;
    /** 最終更新時刻（ミリ秒）。File System Access の File.lastModified と同じ意味 */
    mtime: number;
}

export interface Vfs {
    /** フォルダの中身。フォルダが無ければ null（例外にしない。共有フォルダは同期の途中で欠けることがあるため） */
    list(dir: string): Promise<VEntry[] | null>;
    /** ファイルの大きさと更新時刻。無ければ null */
    stat(path: string): Promise<VFileInfo | null>;
    /** ファイルを Blob として開く（大きいファイルを stream() で少しずつ読むため）。無ければ null */
    open(path: string): Promise<(VFileInfo & { blob: Blob }) | null>;
    /** ファイル全体を読む。無ければ例外（NotFoundError） */
    read(path: string): Promise<Uint8Array>;
    /** ファイルを書く。親のフォルダが無ければ作る。既にあれば中身を置き換える */
    write(path: string, data: Uint8Array): Promise<void>;
    /**
     * 同じフォルダの中で名前を変える（一時名 → 本当の名前）。行き先が既にあれば置き換える。
     * なぜ同じフォルダに限るか: Drive for desktop の同期で、別フォルダへの移動は「削除＋作成」に見えうるため、
     * 改名だけを使う（docs/drive-extension-design.md §5）。
     */
    rename(dir: string, from: string, to: string): Promise<void>;
    mkdirp(dir: string): Promise<void>;
    /** ファイルかフォルダを消す。無ければ何もしない */
    remove(path: string, recursive?: boolean): Promise<void>;
}

export class NotFoundError extends Error {
    constructor(path: string) {
        super(`見つからない: ${path}`);
        this.name = 'NotFoundError';
    }
}

/** パスを部品に分ける。危ない部品（「..」「.」・空・「\」入り）は例外にする。 */
export function splitPath(path: string): string[] {
    if (path === '') { return []; }
    const parts = path.split('/');
    for (const p of parts) {
        if (p === '' || p === '.' || p === '..' || p.includes('\\') || p.includes('\0')) {
            throw new Error(`使えないパス: ${JSON.stringify(path)}`);
        }
    }
    return parts;
}

export function joinPath(...parts: string[]): string {
    return parts.filter((p) => p !== '').join('/');
}

export function dirname(path: string): string {
    const i = path.lastIndexOf('/');
    return i < 0 ? '' : path.slice(0, i);
}

export function basename(path: string): string {
    const i = path.lastIndexOf('/');
    return i < 0 ? path : path.slice(i + 1);
}

/** 改名の結果。fallback が true なら、改名（move）が使えず「中身を写して元を消す」で代えた */
export interface RenameOutcome { fallback: boolean; error?: string }

/**
 * 一時名 → 本当の名前の改名。改名に失敗したら、行き先へ中身を直接書いて一時名を消す（写し）。
 *
 * なぜ: FileSystemHandle.move() が、OPFS ではなくローカルのフォルダ（Drive for desktop の配下）で使えるかは
 * 実機で確かめられていない（docs/drive-extension-design.md §4.5）。使えないと共有に出すことが全部止まる。
 * 写しで代えても安全な理由: 読み手はチャンク・記録・目印を、名前のハッシュや形の検査で必ず確かめ、
 * 書きかけ（ハッシュが合わない）は捨てて次の取り込みでまた見る。改名は「書きかけが正しい名前で見える時間を
 * 無くす」ための上乗せで、正しさの土台ではない。
 * 元（一時名）が無い（NotFoundError）ときは写せないので、そのまま投げる。
 */
export async function renameOrCopy(vfs: Vfs, dir: string, from: string, to: string): Promise<RenameOutcome> {
    try {
        await vfs.rename(dir, from, to);
        return { fallback: false };
    } catch (e) {
        if ((e as Error)?.name === 'NotFoundError') { throw e; }
        const error = `${(e as Error)?.name ?? 'Error'}: ${(e as Error)?.message ?? String(e)}`;
        let data: Uint8Array;
        try {
            data = await vfs.read(joinPath(dir, from));
        } catch (e2) {
            // 改名は済んだのに失敗が返った（元が無く、行き先がある）なら、改名できたとみなす
            if ((e2 as Error)?.name === 'NotFoundError' && await vfs.stat(joinPath(dir, to))) { return { fallback: false, error }; }
            throw e2;
        }
        await vfs.write(joinPath(dir, to), data);
        // 一時名が残っても読み手は見ない（.tmp-*）。消せなくても失敗にしない
        await vfs.remove(joinPath(dir, from)).catch(() => undefined);
        return { fallback: true, error };
    }
}

/** Blob を少しずつ読む（stream が無い古い環境では一度に読む）。 */
export async function* readBlobChunks(blob: Blob): AsyncGenerator<Uint8Array> {
    if (typeof blob.stream === 'function') {
        const reader = blob.stream().getReader();
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) { break; }
                if (value && value.byteLength) { yield value; }
            }
        } finally {
            reader.releaseLock();
        }
        return;
    }
    yield new Uint8Array(await blob.arrayBuffer());
}
