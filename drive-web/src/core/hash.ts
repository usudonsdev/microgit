/** SHA-256 の 16 進。ブラウザと Node（22 以上）の両方にある Web Crypto を使う。 */
export async function sha256Hex(data: Uint8Array): Promise<string> {
    const d = await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>);
    return toHex(new Uint8Array(d));
}

export function toHex(b: Uint8Array): string {
    let s = '';
    for (let i = 0; i < b.length; i++) { s += b[i].toString(16).padStart(2, '0'); }
    return s;
}

export const utf8 = new TextEncoder();
export const utf8d = new TextDecoder('utf-8', { fatal: false });

export function concatBytes(parts: Uint8Array[]): Uint8Array {
    let n = 0;
    for (const p of parts) { n += p.length; }
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
}

/** キーを並べた JSON（ハッシュを取る前に、同じ中身なら同じ文字列にする） */
export function canonicalJson(v: unknown): string {
    if (v === null || typeof v !== 'object') { return JSON.stringify(v); }
    if (Array.isArray(v)) { return '[' + v.map(canonicalJson).join(',') + ']'; }
    const o = v as Record<string, unknown>;
    return '{' + Object.keys(o).filter((k) => o[k] !== undefined).sort()
        .map((k) => JSON.stringify(k) + ':' + canonicalJson(o[k])).join(',') + '}';
}
