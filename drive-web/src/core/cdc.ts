/**
 * 内容で切れ目を決めるチャンク分割（FastCDC の考え方、Gear ハッシュ＋正規化した 2 段のマスク）。
 * 試作の Chrome 拡張（ブランチ claude/drive-extension-prototype の drive-extension/src/core/cdc.ts）から写した。
 *
 * なぜ内容で切るか: TranslayFS がファイル全体ではなく変わったブロックだけを上の層に写すのと同じく、
 * 大きな部品（動画・音声・ZIP の中の大きな画像）の途中が変わっても、後ろのチャンクは前の版と
 * 同じ名前（ハッシュ）のまま残り、層に入れずに済む（docs/drive-web-versioning-design.md §4.1）。
 *
 * パラメータ: 最小 32 KiB・目安 128 KiB・最大 512 KiB。小さすぎると目録（manifest）が大きくなり、
 * 大きすぎると少しの変更で大きなチャンクを層に入れ直す。
 *
 * 互換: 切れ目の決め方（Gear の表・マスク・大きさ）は、ほかの端末と一致していなくても正しさは壊れない。
 * チャンクはハッシュで名付けて、目録が順番を持つため。一致しないと重複の節約が減るだけ。
 * それでも変えるときは CHUNKER_ID を変えて、記録に残す。
 */

export const CHUNKER_ID = 'gear32-v1';

export interface ChunkerParams {
    min: number;
    avg: number;
    max: number;
}

export const DEFAULT_CHUNKER: ChunkerParams = { min: 32 * 1024, avg: 128 * 1024, max: 512 * 1024 };

/** 決まった種から作る Gear の表（32 ビット × 256）。splitmix32 で作る。表は形式の一部（CHUNKER_ID）。 */
function makeGear(): Uint32Array {
    const g = new Uint32Array(256);
    let s = 0x76657265; // "vere"
    for (let i = 0; i < 256; i++) {
        s = (s + 0x9e3779b9) >>> 0;
        let z = s;
        z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
        z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
        g[i] = (z ^ (z >>> 16)) >>> 0;
    }
    return g;
}
const GEAR = makeGear();

/** 上位 bits ビットが 1 のマスク。Gear は左へずらすので、上位ビットほど長い範囲のバイトを反映する */
function topMask(bits: number): number {
    return bits >= 32 ? 0xffffffff : (~((1 << (32 - bits)) - 1)) >>> 0;
}

/**
 * 少しずつ渡されたバイト列を、チャンクに分ける。push で渡し、最後に flush を呼ぶ。
 * メモリは最大チャンクの大きさ＋渡された 1 回分しか持たない（大きいファイルでも一度に読まない）。
 */
export class Chunker {
    private buf: Uint8Array;
    private len = 0;
    private readonly maskS: number;
    private readonly maskL: number;
    private readonly p: ChunkerParams;

    constructor(p: ChunkerParams = DEFAULT_CHUNKER) {
        this.p = p;
        if (!(p.min > 0 && p.min <= p.avg && p.avg <= p.max)) { throw new Error('チャンクの大きさの指定が正しくない'); }
        const bits = Math.round(Math.log2(p.avg));
        // 正規化（FastCDC の normalization level 2）: 目安より前は切れにくく、後ろは切れやすくして、大きさを目安に寄せる
        this.maskS = topMask(bits + 2);
        this.maskL = topMask(Math.max(1, bits - 2));
        this.buf = new Uint8Array(p.max * 2);
    }

    /** buf[0..len) の中で最初の切れ目の位置（長さ）。見つからなければ -1（データが足りない） */
    private cut(final: boolean): number {
        const { min, avg, max } = this.p;
        const n = this.len;
        if (n === 0) { return -1; }
        if (n <= min) { return final ? n : -1; }
        const end = Math.min(n, max);
        const mid = Math.min(end, avg);
        let h = 0;
        let i = min;
        const b = this.buf;
        for (; i < mid; i++) {
            h = ((h << 1) + GEAR[b[i]]) >>> 0;
            if ((h & this.maskS) === 0) { return i + 1; }
        }
        for (; i < end; i++) {
            h = ((h << 1) + GEAR[b[i]]) >>> 0;
            if ((h & this.maskL) === 0) { return i + 1; }
        }
        if (end === max) { return max; }
        return final ? n : -1;
    }

    push(data: Uint8Array): Uint8Array[] {
        const out: Uint8Array[] = [];
        let off = 0;
        while (off < data.length) {
            const take = Math.min(data.length - off, this.buf.length - this.len);
            this.buf.set(data.subarray(off, off + take), this.len);
            this.len += take;
            off += take;
            for (;;) {
                const c = this.cut(false);
                if (c < 0) { break; }
                out.push(this.buf.slice(0, c));
                this.buf.copyWithin(0, c, this.len);
                this.len -= c;
            }
        }
        return out;
    }

    flush(): Uint8Array[] {
        const out: Uint8Array[] = [];
        for (;;) {
            const c = this.cut(true);
            if (c < 0) { break; }
            out.push(this.buf.slice(0, c));
            this.buf.copyWithin(0, c, this.len);
            this.len -= c;
        }
        return out;
    }
}

/** バイト列全体を一度に分ける（テストと小さいファイル用）。 */
export function chunkAll(data: Uint8Array, p: ChunkerParams = DEFAULT_CHUNKER): Uint8Array[] {
    const c = new Chunker(p);
    return [...c.push(data), ...c.flush()];
}
