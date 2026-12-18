/**
 * ファイルを「部品（segment）」と「チャンク（object）」に分け、版ごとに新しく要ったものだけを
 * 1 つの層（layer）にまとめる。OverlayFS の下の層・上の層の考え方を、カーネルの外に持ち出したもの
 * （docs/drive-web-versioning-design.md §4.1・§4.2）。
 *
 *   目録（manifest）: その版のファイルを組み立てる手順。部品の並びと、部品ごとのチャンクの並び。
 *                    チャンクは [ハッシュ, 置いてある層の ID, 長さ] で指す（下の層をたどる手間を、書くときに済ませておく）。
 *   層（layer）    : ある版で初めて現れたチャンクと、その版の目録を入れた 1 つのファイル。Drive の `.vereve` フォルダに置く。
 *   whiteout      : 前の版にあって今の版に無い部品。目録に載らないことで表す（差分の表示で「消えた」と出す）。
 *
 * 不変条件:
 *   - 目録の部品をこの順でつなぐと元のファイルとバイト単位で同じになり、その SHA-256 は manifest.sha256。
 *     組み立てたときに必ず確かめる（materialize）。違えば失敗にし、違うものを Drive に上げない。
 *   - 層は書いたあと変えない（中身で名付ける。層の ID は層のバイト列の SHA-256）。
 *   - ZIP の部品のローカルヘッダーの更新時刻（先頭から 10〜13 バイト目）は 0 にしてからハッシュを取り、チャンクに分ける。
 *     時刻は目録に持ち（ファイルで最も多い値を zipTime に 1 つ、違う部品だけ time に）、組み立てるときに書き戻す。
 *     LibreOffice・python-docx などは保存のたびに全部の部品に保存の時刻を書くため、そのままでは中身の変わらない部品まで
 *     「変わった」になり、層にも入る（docs/dev-log/binary-versioning/ の測定）。Microsoft Office は固定の時刻を書く。
 */
import { Chunker, CHUNKER_ID, DEFAULT_CHUNKER } from './cdc.ts';
import { canonicalJson, concatBytes, sha256Hex, utf8, utf8d } from './hash.ts';
import { splitZip } from './zip.ts';

/** これより大きい部品はチャンクに分ける（TranslayFS のブロック単位のコピーアップに当たる）。小さい部品は 1 つのまま */
export const SEGMENT_CHUNK_THRESHOLD = 1024 * 1024;

export type ChunkRef = [hash: string, layer: string, length: number];

export interface SegmentRef {
    /** 部品の名前（ZIP の中のパス、または「(前置き)」「(目次)」「(全体)」） */
    name: string;
    size: number;
    /** 部品のバイト列の SHA-256（差分で「同じ」かを見るため） */
    sha256: string;
    /** ZIP の部品のとき: 圧縮の方式と、区間の中のデータの位置（中身を読むときに使う） */
    method?: number;
    dataStart?: number;
    compressedSize?: number;
    /** ZIP の部品のローカルヘッダーの更新時刻（DOS 形式の 4 バイト、リトルエンディアン）。目録の zipTime と同じなら書かない */
    time?: number;
    chunks: ChunkRef[];
}

export interface Manifest {
    format: 1;
    kind: 'zip' | 'whole';
    /** ZIP の部品の更新時刻で最も多いもの（部品の time が無ければこれを書き戻す） */
    zipTime?: number;
    chunker: string;
    size: number;
    sha256: string;
    segments: SegmentRef[];
}

export const WHOLE_NAME = '(全体)';

/** 目録の下書き（チャンクの置き場所がまだ決まっていない） */
export interface Decomposed {
    kind: 'zip' | 'whole';
    size: number;
    sha256: string;
    zipTime?: number;
    segments: { name: string; size: number; sha256: string; method?: number; dataStart?: number; compressedSize?: number; time?: number; chunks: { hash: string; bytes: Uint8Array }[] }[];
}

/** ローカルヘッダーの更新時刻の位置（PK\x03\x04 の先頭から） */
const TIME_AT = 10;
function timeOf(b: Uint8Array): number { return (b[TIME_AT] | (b[TIME_AT + 1] << 8) | (b[TIME_AT + 2] << 16) | (b[TIME_AT + 3] << 24)) >>> 0; }
function putTime(b: Uint8Array, t: number): void { b[TIME_AT] = t & 0xff; b[TIME_AT + 1] = (t >>> 8) & 0xff; b[TIME_AT + 2] = (t >>> 16) & 0xff; b[TIME_AT + 3] = (t >>> 24) & 0xff; }

async function chunkSegment(bytes: Uint8Array): Promise<{ hash: string; bytes: Uint8Array }[]> {
    const parts = bytes.length > SEGMENT_CHUNK_THRESHOLD
        ? (() => { const c = new Chunker(DEFAULT_CHUNKER); return [...c.push(bytes), ...c.flush()]; })()
        : [bytes];
    const out: { hash: string; bytes: Uint8Array }[] = [];
    for (const p of parts) { out.push({ hash: await sha256Hex(p), bytes: p }); }
    return out;
}

/** ファイルを部品とチャンクに分ける。ZIP として読めれば部品ごと、読めなければ全体を 1 部品にする */
export async function decompose(file: Uint8Array): Promise<Decomposed> {
    const sha256 = await sha256Hex(file);
    const zs = splitZip(file);
    if (zs) {
        const segments: Decomposed['segments'] = [];
        const counts = new Map<number, number>();
        for (const z of zs) {
            let b = file.subarray(z.start, z.end);
            let time: number | undefined;
            if (z.method >= 0) {
                // 更新時刻を 0 にした形で持つ（中身が同じなら、保存した時刻が違っても同じチャンク・同じハッシュになる）
                time = timeOf(b);
                b = b.slice();
                putTime(b, 0);
                counts.set(time, (counts.get(time) ?? 0) + 1);
            }
            segments.push({
                name: z.name, size: b.length, sha256: await sha256Hex(b),
                ...(z.method >= 0 ? { method: z.method, dataStart: z.dataStart, compressedSize: z.compressedSize, time } : {}),
                chunks: await chunkSegment(b),
            });
        }
        const zipTime = [...counts].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0]?.[0];
        return { kind: 'zip', size: file.length, sha256, ...(zipTime !== undefined ? { zipTime } : {}), segments };
    }
    return { kind: 'whole', size: file.length, sha256, segments: [{ name: WHOLE_NAME, size: file.length, sha256, chunks: await chunkSegment(file) }] };
}

/** すでにどこかの層にあるチャンク（ハッシュ → [層の ID, 長さ]） */
export type ObjectIndex = Map<string, [string, number]>;

/** 目録から、その目録が指すチャンクを索引に足す（親や各ブランチの先頭の目録から、使い回せるチャンクを集める） */
export function indexManifest(m: Manifest, idx: ObjectIndex, manifestRef?: { hash: string; layer: string; length: number }): void {
    for (const s of m.segments) {
        for (const [h, l, n] of s.chunks) { if (!idx.has(h)) { idx.set(h, [l, n]); } }
    }
    if (manifestRef && !idx.has(manifestRef.hash)) { idx.set(manifestRef.hash, [manifestRef.layer, manifestRef.length]); }
}

export interface BuiltLayer {
    /** 層の ID（層のバイト列の SHA-256）。新しいチャンクが 1 つも無く、目録も既にあれば null（層を書かない） */
    layerId: string | null;
    bytes: Uint8Array | null;
    headerLength: number;
    manifest: Manifest;
    manifestHash: string;
    manifestLength: number;
    /** 層に入れたチャンクの数とバイト数（目録を除く）。記事と画面の「この版で増えた容量」 */
    newObjects: number;
    newBytes: number;
}

const MAGIC = utf8.encode('VVL1');
/** 層の ID が決まる前に目録の中で層を指すための仮の名前。書くときに本当の ID に置き換える */
const SELF = '@self';

/**
 * 層を作る。idx にあるチャンクは前の層を指し、無いものだけを層に入れる。
 *
 * 層の形: "VVL1"（4 バイト）＋ 見出しの長さ（4 バイト、ビッグエンディアン）＋ 見出し（JSON）＋ データ。
 *   見出し: { format: 1, objects: [[ハッシュ, データの中の位置, 長さ], ...], manifest: 目録のハッシュ }
 *
 * 目録は自分の層の ID を含む（新しいチャンクを指すため）が、層の ID は目録を含んだ層のバイト列の
 * ハッシュなので、循環する。目録の中では自分の層を「@self」と書き、読むときに層の ID に読み替える。
 */
export async function buildLayer(d: Decomposed, idx: ObjectIndex): Promise<BuiltLayer> {
    const fresh = new Map<string, Uint8Array>();
    const segments: SegmentRef[] = d.segments.map((s) => ({
        name: s.name, size: s.size, sha256: s.sha256,
        ...(s.method !== undefined ? { method: s.method, dataStart: s.dataStart, compressedSize: s.compressedSize } : {}),
        ...(s.time !== undefined && s.time !== d.zipTime ? { time: s.time } : {}),
        chunks: s.chunks.map((c): ChunkRef => {
            const known = idx.get(c.hash);
            if (known) { return [c.hash, known[0], c.bytes.length]; }
            if (!fresh.has(c.hash)) { fresh.set(c.hash, c.bytes); }
            return [c.hash, SELF, c.bytes.length];
        }),
    }));
    const manifest: Manifest = { format: 1, kind: d.kind, chunker: CHUNKER_ID, size: d.size, sha256: d.sha256, ...(d.zipTime !== undefined ? { zipTime: d.zipTime } : {}), segments };
    const mBytes = utf8.encode(canonicalJson(manifest));
    const manifestHash = await sha256Hex(mBytes);
    let newBytes = 0;
    for (const b of fresh.values()) { newBytes += b.length; }
    const known = idx.get(manifestHash);
    if (fresh.size === 0 && known) {
        return { layerId: null, bytes: null, headerLength: 0, manifest, manifestHash, manifestLength: mBytes.length, newObjects: 0, newBytes: 0 };
    }
    const objects: [string, number, number][] = [];
    const datas: Uint8Array[] = [];
    let off = 0;
    for (const [h, b] of [...fresh.entries(), [manifestHash, mBytes] as [string, Uint8Array]]) {
        objects.push([h, off, b.length]);
        datas.push(b);
        off += b.length;
    }
    const header = utf8.encode(canonicalJson({ format: 1, manifest: manifestHash, objects }));
    const lenBytes = new Uint8Array(4);
    new DataView(lenBytes.buffer).setUint32(0, header.length, false);
    const bytes = concatBytes([MAGIC, lenBytes, header, ...datas]);
    const layerId = await sha256Hex(bytes);
    return { layerId, bytes, headerLength: 8 + header.length, manifest: resolveSelf(manifest, layerId), manifestHash, manifestLength: mBytes.length, newObjects: fresh.size, newBytes };
}

/**
 * 目録の「@self」を層の ID に読み替え、ZIP の部品の time を埋める（目録のハッシュは、読み替える前の形で取る。
 * 読み替えた目録は手元で使うだけで、書き出さない）
 */
export function resolveSelf(m: Manifest, layerId: string): Manifest {
    return {
        ...m,
        segments: m.segments.map((s) => ({
            ...s,
            ...(s.method !== undefined && s.time === undefined && m.zipTime !== undefined ? { time: m.zipTime } : {}),
            chunks: s.chunks.map(([h, l, n]): ChunkRef => [h, l === SELF ? layerId : l, n]),
        })),
    };
}

export interface LayerHeader {
    manifest: string;
    objects: Map<string, [number, number]>;
    dataOffset: number;
}

/** 層の頭（見出しまで）を読む。bytes は層の先頭から少なくとも見出しの終わりまで */
export function parseLayerHeader(bytes: Uint8Array): LayerHeader {
    if (bytes.length < 8 || MAGIC.some((v, i) => bytes[i] !== v)) { throw new Error('層のファイルの形が違います'); }
    const hl = new DataView(bytes.buffer, bytes.byteOffset, 8).getUint32(4, false);
    if (bytes.length < 8 + hl) { throw new Error('層の見出しが途中で切れています'); }
    const j = JSON.parse(utf8d.decode(bytes.subarray(8, 8 + hl))) as { format: number; manifest: string; objects: [string, number, number][] };
    if (j.format !== 1 || !Array.isArray(j.objects)) { throw new Error('知らない形の層です'); }
    const objects = new Map<string, [number, number]>();
    for (const [h, o, n] of j.objects) { objects.set(h, [o, n]); }
    return { manifest: j.manifest, objects, dataOffset: 8 + hl };
}

/** チャンクを取り出す口（層を読む側。Drive・手元のキャッシュ・試験のメモリ） */
export interface ObjectReader {
    get(hash: string, layerId: string, length: number): Promise<Uint8Array>;
}

/** 目録を読む（JSON を解いて形を確かめる） */
export function parseManifest(bytes: Uint8Array, layerId: string): Manifest {
    const m = JSON.parse(utf8d.decode(bytes)) as Manifest;
    if (m.format !== 1 || (m.kind !== 'zip' && m.kind !== 'whole') || !Array.isArray(m.segments)) { throw new Error('知らない形の目録です'); }
    const u32ok = (t: unknown) => t === undefined || (Number.isInteger(t) && (t as number) >= 0 && (t as number) <= 0xffffffff);
    if (!u32ok(m.zipTime) || m.segments.some((s) => !u32ok(s.time) || (s.time !== undefined && s.method === undefined))) { throw new Error('目録の時刻の欄が壊れています'); }
    return resolveSelf(m, layerId);
}

/** 部品 1 つのバイト列を組み立てる（ハッシュを確かめる） */
export async function readSegment(s: SegmentRef, r: ObjectReader): Promise<Uint8Array> {
    const parts: Uint8Array[] = [];
    for (const [h, l, n] of s.chunks) { parts.push(await r.get(h, l, n)); }
    const b = concatBytes(parts);
    if (b.length !== s.size || (await sha256Hex(b)) !== s.sha256) { throw new Error(`部品「${s.name}」の中身が記録と違います`); }
    // 0 にして持っていた更新時刻を書き戻す（ハッシュは 0 の形で確かめた。ファイル全体は materialize で確かめる）
    if (s.time && s.method !== undefined && b.length >= TIME_AT + 4) {
        const out = parts.length === 1 ? b.slice() : b;
        putTime(out, s.time);
        return out;
    }
    return b;
}

/** 版のファイルを組み立てる。全体の SHA-256 が目録と違えば失敗にする */
export async function materialize(m: Manifest, r: ObjectReader): Promise<Uint8Array> {
    const parts: Uint8Array[] = [];
    for (const s of m.segments) { parts.push(await readSegment(s, r)); }
    const b = concatBytes(parts);
    if (b.length !== m.size || (await sha256Hex(b)) !== m.sha256) { throw new Error('組み立てたファイルが記録と違います（壊れた層か、読み違い）'); }
    return b;
}

export type SegmentState = 'added' | 'removed' | 'changed' | 'same';

export interface SegmentDiff {
    name: string;
    state: SegmentState;
    before?: number;
    after?: number;
}

/** 2 つの版の部品を名前で対応付けて比べる（removed が whiteout に当たる） */
export function diffManifests(before: Manifest | null, after: Manifest): SegmentDiff[] {
    const a = new Map((before?.segments ?? []).map((s) => [s.name, s]));
    const out: SegmentDiff[] = [];
    for (const s of after.segments) {
        const p = a.get(s.name);
        if (!p) { out.push({ name: s.name, state: before ? 'added' : 'same', after: s.size }); continue; }
        out.push({ name: s.name, state: p.sha256 === s.sha256 ? 'same' : 'changed', before: p.size, after: s.size });
        a.delete(s.name);
    }
    for (const p of a.values()) { out.push({ name: p.name, state: 'removed', before: p.size }); }
    return out;
}
