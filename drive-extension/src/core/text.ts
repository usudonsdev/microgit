/**
 * バイト列が「文字のファイル」かどうかを見分けて、文字列にする。違いの表示に使う。
 *
 * なぜ Shift_JIS も試すか: 日本の職場では、Excel が書き出す CSV やメモ帳の古いファイルが Shift_JIS のことが多い。
 * UTF-8 として読めなければ Shift_JIS を試す。どちらでも読めなければ文字のファイルとして扱わない。
 */
export const MAX_TEXT_BYTES = 2 * 1024 * 1024;

export function decodeText(bytes: Uint8Array): { text: string; encoding: 'utf-8' | 'shift_jis' } | null {
    if (bytes.byteLength > MAX_TEXT_BYTES) { return null; }
    const head = bytes.subarray(0, 8192);
    for (let i = 0; i < head.length; i++) { if (head[i] === 0) { return null; } } // NUL があれば文字のファイルではない（Office の文書は ZIP）
    for (const encoding of ['utf-8', 'shift_jis'] as const) {
        try {
            const text = new TextDecoder(encoding, { fatal: true, ignoreBOM: false }).decode(bytes);
            return { text, encoding };
        } catch { /* 次を試す */ }
    }
    return null;
}
