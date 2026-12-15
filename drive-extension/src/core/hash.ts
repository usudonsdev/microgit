/**
 * SHA-256（16 進の小文字 64 文字）。Web Crypto（crypto.subtle）を使う。
 *
 * なぜ Web Crypto か: 拡張機能のページ・Service Worker・Node（テスト）のどれでも同じ API で使え、
 * 自前の実装より速い。逐次（ストリーム）の計算が無いので、ファイル全体の名前は「チャンクの一覧（目録）」の
 * ハッシュで決める（docs/drive-extension-format.md §3）。チャンクは最大 512 KiB なので一度に計算できる。
 */
const HEX: string[] = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

export function toHex(buf: ArrayBuffer | Uint8Array): string {
    const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < u.length; i++) { s += HEX[u[i]]; }
    return s;
}

export async function sha256(data: Uint8Array): Promise<string> {
    // subtle.digest は ArrayBufferView を受け取る。SharedArrayBuffer 由来は受け取らないので、型を合わせて渡す
    const digest = await globalThis.crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>);
    return toHex(digest);
}

export const HASH_RE = /^[0-9a-f]{64}$/;

export function isHash(s: unknown): s is string {
    return typeof s === 'string' && HASH_RE.test(s);
}

/** ランダムな 16 進（端末 ID・一時名に使う）。 */
export function randomHex(bytes: number): string {
    const u = new Uint8Array(bytes);
    globalThis.crypto.getRandomValues(u);
    return toHex(u);
}
