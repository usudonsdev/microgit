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
 *   - 目録は「重ねて」書く（format 2。0.2.0）: 親の目録を下の層にして、変わった部品だけを書く。下へたどるのは MAX_MANIFEST_DEPTH 段まで。
 *     丸ごと書いたほうが小さいとき・段が尽きたときは丸ごと書く。手元で扱う目録（Manifest）はいつも展開した形で、重ね方は書き出しと読み込みだけが知る。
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

/** 目録を指す（コミットの manifest 欄と同じ形） */
export interface ManifestRef { hash: string; layer: string; length: number }

/** 手元で扱う、展開した目録。ZIP の部品の time はいつも埋まっている（読み込み・作るときに埋める） */
export interface Manifest {
    format: 1 | 2;
    kind: 'zip' | 'whole';
    /** ZIP の部品の更新時刻で最も多いもの（部品の time が無ければこれを書き戻す） */
    zipTime?: number;
    chunker: string;
    size: number;
    sha256: string;
    segments: SegmentRef[];
    /** 何段の目録を重ねたものか（丸ごと書いた目録は 0）。次の版が重ねてよいかを決める */
    depth?: number;
}

/** 目録を重ねる段の上限。開くときに下へたどる読み出しの回数の上限でもある */
export const MAX_MANIFEST_DEPTH = 16;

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
const HEX64 = /^[0-9a-f]{64}$/;

/** 重ねる元（親の版の目録） */
export interface ManifestBase { manifest: Manifest; ref: ManifestRef }

/**
 * 層を作る。idx にあるチャンクは前の層を指し、無いものだけを層に入れる。base を渡すと、目録をその上に重ねて書く。
 *
 * 層の形: "VVL1"（4 バイト）＋ 見出しの長さ（4 バイト、ビッグエンディアン）＋ 見出し（JSON）＋ データ。
 *   見出し: { format: 1, objects: [[ハッシュ, データの中の位置, 長さ], ...], manifest: 目録のハッシュ }
 *
 * 目録は自分の層の ID を含む（新しいチャンクを指すため）が、層の ID は目録を含んだ層のバイト列の
 * ハッシュなので、循環する。目録の中では自分の層を「@self」と書き、読むときに層の ID に読み替える。
 */
export async function buildLayer(d: Decomposed, idx: ObjectIndex, base?: ManifestBase): Promise<BuiltLayer> {
    const fresh = new Map<string, Uint8Array>();
    const segments: SegmentRef[] = d.segments.map((s) => ({
        name: s.name, size: s.size, sha256: s.sha256,
        ...(s.method !== undefined ? { method: s.method, dataStart: s.dataStart, compressedSize: s.compressedSize, time: s.time ?? d.zipTime ?? 0 } : {}),
        chunks: s.chunks.map((c): ChunkRef => {
            const known = idx.get(c.hash);
            if (known) { return [c.hash, known[0], c.bytes.length]; }
            if (!fresh.has(c.hash)) { fresh.set(c.hash, c.bytes); }
            return [c.hash, SELF, c.bytes.length];
        }),
    }));
    const full: Manifest = { format: 2, kind: d.kind, chunker: CHUNKER_ID, size: d.size, sha256: d.sha256, ...(d.zipTime !== undefined ? { zipTime: d.zipTime } : {}), segments };
    const { bytes: mBytes, depth } = encodeManifest(full, base);
    const manifestHash = await sha256Hex(mBytes);
    let newBytes = 0;
    for (const b of fresh.values()) { newBytes += b.length; }
    const known = idx.get(manifestHash);
    if (fresh.size === 0 && known) {
        return { layerId: null, bytes: null, headerLength: 0, manifest: { ...full, depth }, manifestHash, manifestLength: mBytes.length, newObjects: 0, newBytes: 0 };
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
    return { layerId, bytes, headerLength: 8 + header.length, manifest: { ...resolveSelf(full, layerId), depth }, manifestHash, manifestLength: mBytes.length, newObjects: fresh.size, newBytes };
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
            ...(s.method !== undefined && s.time === undefined ? { time: m.zipTime ?? 0 } : {}),
            chunks: s.chunks.map(([h, l, n]): ChunkRef => [h, l === SELF ? layerId : l, n]),
        })),
    };
}

// ---- 目録の書き出し（format 2） ----
//
// { format: 2, kind, chunker, size, sha256, zipTime?,
//   L: [層の ID か "@self", ...],                 ← 層の表。チャンクは層をこの番号で指す（64 文字の ID を部品ごとに繰り返さない）
//   base?: [目録のハッシュ, 層の番号, 長さ], depth?: 段の数,   ← 重ねる元（親の版の目録）
//   s: [ 部品, ... ],                              ← 部品の並び。[i, n] は「元の目録の i 番目から n 個をそのまま」
//   T?: [[部品の番号, 時刻], ...] }                  ← ZIP の部品の時刻が zipTime と違うもの（番号は展開したあとの並び）
// 部品: { n: 名前, z: 大きさ, h: SHA-256, m?: 圧縮の方式, d?: データの位置, c?: 圧縮した大きさ,
//         l?: 層の番号（チャンクが 1 つで、部品そのものの時）, k?: チャンク }
// チャンク: [ハッシュ, 層の番号, 長さ]、または [i, n]（元の目録の同じ名前の部品のチャンクの i 番目から n 個）
// 「そのまま」は時刻を除いて同じこと（LibreOffice は保存のたびに全部の部品の時刻を変える。時刻は T と zipTime で別に持つ）。

type StoredChunk = [string, number, number] | [number, number];
interface StoredSegment { n: string; z: number; h: string; m?: number; d?: number; c?: number; l?: number; k?: StoredChunk[] }
interface StoredManifestV2 {
    format: 2; kind: 'zip' | 'whole'; chunker: string; size: number; sha256: string; zipTime?: number;
    L: string[]; base?: [string, number, number]; depth?: number;
    s: (StoredSegment | [number, number])[]; T?: [number, number][];
}

function sameButTime(a: SegmentRef, b: SegmentRef): boolean {
    if (a.name !== b.name || a.size !== b.size || a.sha256 !== b.sha256 || a.method !== b.method || a.dataStart !== b.dataStart
        || a.compressedSize !== b.compressedSize || a.chunks.length !== b.chunks.length) { return false; }
    return a.chunks.every((c, i) => c[0] === b.chunks[i][0] && c[1] === b.chunks[i][1] && c[2] === b.chunks[i][2]);
}

function storeManifest(m: Manifest, base?: ManifestBase): StoredManifestV2 {
    const L: string[] = [];
    const li = new Map<string, number>();
    const layerNo = (id: string) => { let n = li.get(id); if (n === undefined) { n = L.length; L.push(id); li.set(id, n); } return n; };
    const bsegs = base?.manifest.segments ?? [];
    // 元の目録の部品を、名前で引けるようにする（同じ名前が 2 つある ZIP は部品に分けないので、名前は一意）
    const byName = new Map<string, number>();
    bsegs.forEach((s, i) => byName.set(s.name, i));
    const s: StoredManifestV2['s'] = [];
    const pushCopy = (i: number) => {
        const last = s[s.length - 1];
        if (Array.isArray(last) && last[0] + last[1] === i) { last[1]++; } else { s.push([i, 1]); }
    };
    for (const seg of m.segments) {
        const bi = base ? byName.get(seg.name) : undefined;
        if (bi !== undefined && sameButTime(bsegs[bi], seg)) { pushCopy(bi); continue; }
        const o: StoredSegment = { n: seg.name, z: seg.size, h: seg.sha256, ...(seg.method !== undefined ? { m: seg.method, d: seg.dataStart, c: seg.compressedSize } : {}) };
        const one = seg.chunks.length === 1 ? seg.chunks[0] : undefined;
        if (one && one[0] === seg.sha256 && one[2] === seg.size) {
            o.l = layerNo(one[1]);
        } else {
            // 同じ名前の部品のチャンクと続けて同じところは [i, n] にする（大きな動画の一部だけを変えたとき、目録がチャンクの数だけ伸びない）
            const prev = bi !== undefined ? bsegs[bi].chunks : [];
            const at = new Map<string, number>();
            prev.forEach((c, i) => { if (!at.has(c[0])) { at.set(c[0], i); } });
            const k: StoredChunk[] = [];
            for (let i = 0; i < seg.chunks.length;) {
                const c = seg.chunks[i];
                const j = at.get(c[0]);
                if (j !== undefined && prev[j][1] === c[1] && prev[j][2] === c[2]) {
                    let n = 1;
                    while (i + n < seg.chunks.length && j + n < prev.length
                        && prev[j + n][0] === seg.chunks[i + n][0] && prev[j + n][1] === seg.chunks[i + n][1] && prev[j + n][2] === seg.chunks[i + n][2]) { n++; }
                    k.push([j, n]);
                    i += n;
                } else {
                    k.push([c[0], layerNo(c[1]), c[2]]);
                    i++;
                }
            }
            o.k = k;
        }
        s.push(o);
    }
    const T: [number, number][] = [];
    m.segments.forEach((seg, i) => { if (seg.method !== undefined && (seg.time ?? 0) !== (m.zipTime ?? 0)) { T.push([i, seg.time ?? 0]); } });
    return {
        format: 2, kind: m.kind, chunker: m.chunker, size: m.size, sha256: m.sha256,
        ...(m.zipTime !== undefined ? { zipTime: m.zipTime } : {}),
        L, s, ...(T.length ? { T } : {}),
        ...(base ? { base: [base.ref.hash, layerNo(base.ref.layer), base.ref.length] as [string, number, number], depth: (base.manifest.depth ?? 0) + 1 } : {}),
    };
}

/**
 * 目録を書き出す。base があれば重ねた形と丸ごとの形の両方を作り、小さいほうを使う（段が尽きたら丸ごと）。
 * m のチャンクの層は、本当の層の ID か「@self」。
 */
export function encodeManifest(m: Manifest, base?: ManifestBase): { bytes: Uint8Array; depth: number } {
    const whole = utf8.encode(canonicalJson(storeManifest(m)));
    if (!base || (base.manifest.depth ?? 0) + 1 > MAX_MANIFEST_DEPTH || base.ref.layer === SELF) { return { bytes: whole, depth: 0 }; }
    const stacked = utf8.encode(canonicalJson(storeManifest(m, base)));
    return stacked.length < whole.length ? { bytes: stacked, depth: (base.manifest.depth ?? 0) + 1 } : { bytes: whole, depth: 0 };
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

/** 重ねた目録の元を読む口（エンジンが、層から読んで展開した目録を返す。手元のキャッシュもここ） */
export type ManifestLoader = (ref: ManifestRef) => Promise<Manifest>;

const isU32 = (t: unknown): t is number => Number.isInteger(t) && (t as number) >= 0 && (t as number) <= 0xffffffff;
const isLen = (t: unknown): t is number => Number.isSafeInteger(t) && (t as number) >= 0;

/**
 * 目録を読む（JSON を解いて形を確かめ、重ねた目録なら元をたどって展開する）。
 * 目録は他の人が書いたものなので、欄の型・番号の範囲・段の数を全部確かめる（壊れた・わざと作った目録で落ちない・無限にたどらない）。
 * 中身が正しいかは、組み立てたときの SHA-256（materialize）とエンジンの版の欄との照合で確かめる。
 */
export async function parseManifest(bytes: Uint8Array, layerId: string, loadBase?: ManifestLoader, depthLeft = MAX_MANIFEST_DEPTH): Promise<Manifest> {
    const j = JSON.parse(utf8d.decode(bytes)) as { format?: unknown };
    if (j?.format === 1) { return parseManifestV1(j as unknown as Manifest, layerId); }
    if (j?.format !== 2) { throw new Error('知らない形の目録です'); }
    const m = j as unknown as StoredManifestV2;
    const bad = (why: string): never => { throw new Error(`目録が壊れています（${why}）`); };
    if ((m.kind !== 'zip' && m.kind !== 'whole') || typeof m.chunker !== 'string' || !isLen(m.size) || typeof m.sha256 !== 'string' || !HEX64.test(m.sha256)) { bad('頭'); }
    if (m.zipTime !== undefined && !isU32(m.zipTime)) { bad('時刻'); }
    if (!Array.isArray(m.L) || m.L.some((x) => typeof x !== 'string' || (x !== SELF && !HEX64.test(x))) || !Array.isArray(m.s)) { bad('層の表'); }
    const L = m.L.map((x) => (x === SELF ? layerId : x));
    const layerAt = (n: unknown): string => (Number.isInteger(n) && (n as number) >= 0 && (n as number) < L.length ? L[n as number] : bad('層の番号'));
    let base: Manifest | undefined;
    if (m.base !== undefined) {
        if (!Array.isArray(m.base) || m.base.length !== 3 || typeof m.base[0] !== 'string' || !HEX64.test(m.base[0]) || !isLen(m.base[2])) { bad('重ねる元'); }
        if (!Number.isInteger(m.depth) || (m.depth as number) < 1 || (m.depth as number) > MAX_MANIFEST_DEPTH) { bad('段の数'); }
        if (depthLeft <= 0) { bad('重ねた段が多すぎる'); }
        if (!loadBase) { throw new Error('重ねた目録の元を読む口がありません'); }
        base = await loadBase({ hash: m.base[0], layer: layerAt(m.base[1]), length: m.base[2] });
        // 元の段の数と合わなければ信じない（段の数で、たどる回数の上限を守る）
        if ((base.depth ?? 0) + 1 !== m.depth) { bad('段の数が元と合わない'); }
    } else if (m.depth !== undefined) { bad('段の数'); }
    const bsegs = base?.segments ?? [];
    const byName = new Map<string, SegmentRef>();
    for (const b of bsegs) { byName.set(b.name, b); }
    const segments: SegmentRef[] = [];
    for (const e of m.s) {
        if (Array.isArray(e)) {
            const [i, n] = e;
            if (e.length !== 2 || !Number.isInteger(i) || !Number.isInteger(n) || i < 0 || n < 1 || i + n > bsegs.length) { bad('部品の写し'); }
            for (let k = i; k < i + n; k++) { segments.push({ ...bsegs[k], chunks: bsegs[k].chunks.map((c) => [...c] as ChunkRef) }); }
            continue;
        }
        if (!e || typeof e !== 'object' || typeof e.n !== 'string' || !isLen(e.z) || typeof e.h !== 'string' || !HEX64.test(e.h)) { bad('部品'); }
        const zipPart = e.m !== undefined;
        if (zipPart && (!isU32(e.m) || !isLen(e.d) || !isLen(e.c))) { bad('ZIP の部品'); }
        let chunks: ChunkRef[];
        if (e.l !== undefined) {
            if (e.k !== undefined) { bad('チャンク'); }
            chunks = [[e.h, layerAt(e.l), e.z]];
        } else {
            if (!Array.isArray(e.k)) { bad('チャンク'); }
            const prev = byName.get(e.n)?.chunks ?? [];
            chunks = [];
            for (const c of e.k!) {
                if (Array.isArray(c) && c.length === 2) {
                    const [i, n] = c as [number, number];
                    if (!Number.isInteger(i) || !Number.isInteger(n) || i < 0 || n < 1 || i + n > prev.length) { bad('チャンクの写し'); }
                    for (let k = i; k < i + n; k++) { chunks.push([...prev[k]] as ChunkRef); }
                } else if (Array.isArray(c) && c.length === 3 && typeof c[0] === 'string' && HEX64.test(c[0]) && isLen(c[2])) {
                    chunks.push([c[0], layerAt(c[1]), c[2] as number]);
                } else { bad('チャンク'); }
            }
        }
        segments.push({ name: e.n, size: e.z, sha256: e.h, ...(zipPart ? { method: e.m, dataStart: e.d, compressedSize: e.c } : {}), chunks });
    }
    // 時刻: 既定は zipTime、T で上書き（写した部品も、元の時刻ではなくこの版の時刻）
    for (const seg of segments) { if (seg.method !== undefined) { seg.time = m.zipTime ?? 0; } else { delete seg.time; } }
    if (m.T !== undefined) {
        if (!Array.isArray(m.T)) { bad('時刻'); }
        for (const t of m.T) {
            if (!Array.isArray(t) || t.length !== 2 || !Number.isInteger(t[0]) || t[0] < 0 || t[0] >= segments.length || !isU32(t[1]) || segments[t[0]].method === undefined) { bad('時刻'); }
            segments[t[0]].time = t[1];
        }
    }
    return { format: 2, kind: m.kind, chunker: m.chunker, size: m.size, sha256: m.sha256, ...(m.zipTime !== undefined ? { zipTime: m.zipTime } : {}), segments, depth: m.depth ?? 0 };
}

/** 0.1.0 の目録（format 1。部品をそのまま並べた形）。読むだけ */
function parseManifestV1(m: Manifest, layerId: string): Manifest {
    if ((m.kind !== 'zip' && m.kind !== 'whole') || !Array.isArray(m.segments)) { throw new Error('知らない形の目録です'); }
    const u32ok = (t: unknown) => t === undefined || isU32(t);
    if (!u32ok(m.zipTime) || m.segments.some((s) => !u32ok(s.time) || (s.time !== undefined && s.method === undefined))) { throw new Error('目録の時刻の欄が壊れています'); }
    return { ...resolveSelf(m, layerId), depth: 0 };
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
