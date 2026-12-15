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
