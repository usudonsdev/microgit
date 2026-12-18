/**
 * ZIP（Office の .xlsx・.docx・.pptx の入れ物）を、部品ごとのバイトの区間に分ける。
 *
 * なぜ展開せずに区間で分けるか（docs/drive-web-versioning-design.md §4.1）:
 * 部品を展開した XML で持つと、組み立て直したファイルは Office では開けても元とバイト単位では違う。
 * 「ローカルヘッダー＋圧縮されたままのデータ＋データ記述子」の区間をそのまま持ち（ヘッダーの更新時刻だけは layers.ts が除いて持つ）、区間をつなげば
 * 元のファイルとバイト単位で同じになる（SHA-256 で確かめる）。部品の中身が変わらず、保存した
 * ソフトが同じ圧縮をすれば区間のバイトも同じになり、層に入れずに済む（OverlayFS のファイル単位の
 * コピーアップの、ZIP の部品での置き換え）。
 *
 * 区間の切り方: 中央ディレクトリの各項目のローカルヘッダーの位置で切る。並びはファイルの中の位置の順。
 *   先頭の前置き（あれば）→ 各部品 → 中央ディレクトリ以降（目次）。全区間の長さの和がファイルの長さに
 *   一致しなければ（区間が重なる・ZIP64・壊れている）、ZIP として扱わない（呼び手はファイル全体を 1 区間にする）。
 */

export interface ZipSegment {
    /** 部品の名前（ZIP の中のパス）。前置きは「(前置き)」、中央ディレクトリ以降は「(目次)」 */
    name: string;
    start: number;
    end: number;
    /** 圧縮の方式（0: 無圧縮、8: deflate）。前置き・目次は -1 */
    method: number;
    /** 部品のデータ（圧縮されたまま）の、区間の中での位置。前置き・目次は -1 */
    dataStart: number;
    compressedSize: number;
    uncompressedSize: number;
}

export const PREFIX_NAME = '(前置き)';
export const DIRECTORY_NAME = '(目次)';

function u16(b: Uint8Array, o: number): number { return b[o] | (b[o + 1] << 8); }
function u32(b: Uint8Array, o: number): number { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

export function looksLikeZip(b: Uint8Array): boolean {
    return b.length >= 22 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
}

/** ZIP を区間に分ける。ZIP として扱えなければ null。 */
export function splitZip(b: Uint8Array): ZipSegment[] | null {
    if (!looksLikeZip(b)) { return null; }
    // 終端レコード（EOCD）を後ろから探す（コメントは最大 65535 バイト）
    let eocd = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
        if (u32(b, i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) { return null; }
    const count = u16(b, eocd + 10);
    const cdSize = u32(b, eocd + 12);
    const cdOff = u32(b, eocd + 16);
    if (count === 0xffff || cdOff === 0xffffffff || cdSize === 0xffffffff) { return null; } // ZIP64 は扱わない
    if (cdOff + cdSize > eocd) { return null; }
    const entries: { name: string; off: number; method: number; csize: number; usize: number }[] = [];
    let p = cdOff;
    const dec = new TextDecoder('utf-8');
    for (let i = 0; i < count; i++) {
        if (p + 46 > b.length || u32(b, p) !== 0x02014b50) { return null; }
        const method = u16(b, p + 10);
        const csize = u32(b, p + 20);
        const usize = u32(b, p + 24);
        const nlen = u16(b, p + 28);
        const xlen = u16(b, p + 30);
        const clen = u16(b, p + 32);
        const off = u32(b, p + 42);
        const name = dec.decode(b.subarray(p + 46, p + 46 + nlen));
        entries.push({ name, off, method, csize, usize });
        p += 46 + nlen + xlen + clen;
    }
    entries.sort((a, c) => a.off - c.off);
    const segs: ZipSegment[] = [];
    let cur = 0;
    if (entries.length > 0 && entries[0].off > 0) {
        segs.push({ name: PREFIX_NAME, start: 0, end: entries[0].off, method: -1, dataStart: -1, compressedSize: 0, uncompressedSize: 0 });
        cur = entries[0].off;
    }
    const seen = new Set<string>();
    for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (e.off !== cur) { return null; } // 隙間・重なり
        if (e.off + 30 > b.length || u32(b, e.off) !== 0x04034b50) { return null; }
        const end = i + 1 < entries.length ? entries[i + 1].off : cdOff;
        const lnlen = u16(b, e.off + 26);
        const lxlen = u16(b, e.off + 28);
        const dataStart = 30 + lnlen + lxlen;
        if (e.off + dataStart + e.csize > end) { return null; }
        // 同じ名前が 2 つある ZIP は、名前で部品を対応付けられないので扱わない
        if (seen.has(e.name)) { return null; }
        seen.add(e.name);
        segs.push({ name: e.name, start: e.off, end, method: e.method, dataStart, compressedSize: e.csize, uncompressedSize: e.usize });
        cur = end;
    }
    if (cur !== cdOff) { return null; }
    segs.push({ name: DIRECTORY_NAME, start: cdOff, end: b.length, method: -1, dataStart: -1, compressedSize: 0, uncompressedSize: 0 });
    return segs;
}

/** 区間（ローカルヘッダーから）の部品を展開する。無圧縮と deflate だけ。 */
export async function inflateSegment(segBytes: Uint8Array, seg: Pick<ZipSegment, 'method' | 'dataStart' | 'compressedSize'>): Promise<Uint8Array> {
    const data = segBytes.subarray(seg.dataStart, seg.dataStart + seg.compressedSize);
    if (seg.method === 0) { return data.slice(); }
    if (seg.method !== 8) { throw new Error(`この圧縮の方式（${seg.method}）は読めません`); }
    const ds = new DecompressionStream('deflate-raw');
    const out = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(out).arrayBuffer());
}

// ---- 書く側（見本のファイルと試験のためだけ。無圧縮で書く） ----

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) { c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; }
        t[n] = c >>> 0;
    }
    return t;
})();

export function crc32(b: Uint8Array): number {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) { c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8); }
    return (c ^ 0xffffffff) >>> 0;
}

/** 無圧縮の ZIP を作る。時刻は 1980-01-01 に固定（同じ中身なら同じバイト列にする。Office も多くは固定） */
export function writeStoredZip(files: { name: string; data: Uint8Array }[]): Uint8Array {
    const enc = new TextEncoder();
    const locals: Uint8Array[] = [];
    const centrals: Uint8Array[] = [];
    let off = 0;
    for (const f of files) {
        const name = enc.encode(f.name);
        const crc = crc32(f.data);
        const lh = new Uint8Array(30 + name.length);
        const dv = new DataView(lh.buffer);
        dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 0x0800, true);
        dv.setUint16(8, 0, true); dv.setUint16(10, 0, true); dv.setUint16(12, 0x21, true);
        dv.setUint32(14, crc, true); dv.setUint32(18, f.data.length, true); dv.setUint32(22, f.data.length, true);
        dv.setUint16(26, name.length, true); dv.setUint16(28, 0, true);
        lh.set(name, 30);
        const ch = new Uint8Array(46 + name.length);
        const cv = new DataView(ch.buffer);
        cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true);
        cv.setUint16(10, 0, true); cv.setUint16(12, 0, true); cv.setUint16(14, 0x21, true);
        cv.setUint32(16, crc, true); cv.setUint32(20, f.data.length, true); cv.setUint32(24, f.data.length, true);
        cv.setUint16(28, name.length, true); cv.setUint32(42, off, true);
        ch.set(name, 46);
        locals.push(lh, f.data);
        centrals.push(ch);
        off += lh.length + f.data.length;
    }
    let cdSize = 0;
    for (const c of centrals) { cdSize += c.length; }
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdSize, true); ev.setUint32(16, off, true);
    const all = [...locals, ...centrals, eocd];
    let n = 0;
    for (const a of all) { n += a.length; }
    const out = new Uint8Array(n);
    let o = 0;
    for (const a of all) { out.set(a, o); o += a.length; }
    return out;
}
