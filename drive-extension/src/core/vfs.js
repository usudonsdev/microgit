/**
 * ファイルの読み書きを抽象化した小さな境界（VFS）。
 *
 * なぜ: 記録・共有・取り込み・復元の中心の処理を、ブラウザ（File System Access API・OPFS）と
 * Node のテスト（メモリ上の FS）の両方で同じコードのまま動かすため。中心の処理はこの型だけを見る。
 *
 * パスは「/」区切りの相対パス（先頭・末尾の「/」なし）。空文字はそのフォルダ自身を指す。
 * 「..」や「.」は使わない（呼び出し側で作らない。splitPath が拒む）。
 */
export class NotFoundError extends Error {
    constructor(path) {
        super(`見つからない: ${path}`);
        this.name = 'NotFoundError';
    }
}
/** パスを部品に分ける。危ない部品（「..」「.」・空・「\」入り）は例外にする。 */
export function splitPath(path) {
    if (path === '') {
        return [];
    }
    const parts = path.split('/');
    for (const p of parts) {
        if (p === '' || p === '.' || p === '..' || p.includes('\\') || p.includes('\0')) {
            throw new Error(`使えないパス: ${JSON.stringify(path)}`);
        }
    }
    return parts;
}
export function joinPath(...parts) {
    return parts.filter((p) => p !== '').join('/');
}
export function dirname(path) {
    const i = path.lastIndexOf('/');
    return i < 0 ? '' : path.slice(0, i);
}
export function basename(path) {
    const i = path.lastIndexOf('/');
    return i < 0 ? path : path.slice(i + 1);
}
/** Blob を少しずつ読む（stream が無い古い環境では一度に読む）。 */
export async function* readBlobChunks(blob) {
    if (typeof blob.stream === 'function') {
        const reader = blob.stream().getReader();
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) {
                    break;
                }
                if (value && value.byteLength) {
                    yield value;
                }
            }
        }
        finally {
            reader.releaseLock();
        }
        return;
    }
    yield new Uint8Array(await blob.arrayBuffer());
}
//# sourceMappingURL=vfs.js.map