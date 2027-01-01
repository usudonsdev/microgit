/**
 * 動画の差分（設計 §5.4。0.4.0）。2 つの版のコマを時間で対応付け、足した・消した・変えた場面を秒で返す。
 *
 * 流れ:
 *   1. 一定の間隔（hop 秒）ごとにコマを取り出し、16 × 9 の小さな絵（RGB）にする（取り出しは画面の側。
 *      <video> と canvas。platform/videoframes.ts）。バイトではなく「見え方」で比べるため。
 *      書き出し直しでバイトは全部変わるが、16 × 9 まで縮めた絵はほとんど変わらない。
 *   2. 音声と同じ対応付け（timealign.ts）で 2 つの列を並べ、区間にまとめる。
 *   3. 区間ごとに、前と後の版の真ん中のコマの見本の絵（小さな JPEG）を作る。
 *   4. 音の入った動画なら、音の差分（audio.ts）も作る（読めなければ出さない）。
 *
 * ここは DOM に依存しない（Node で単体試験する。コマを取り出す口は VideoOpener で渡す）。
 */

import { audioRegions, type AudioDecoder, type AudioRegion } from './audio.ts';
import { alignSeqs, timeRegions, type Measure, type RegionState } from './timealign.ts';

/** 小さな絵の大きさ（横 × 縦。16:9 の動画で 1 画素がほぼ正方形） */
export const THUMB_W = 16;
export const THUMB_H = 9;
/** 1 コマの数の数（RGB） */
export const FRAME_DIM = THUMB_W * THUMB_H * 3;
/** 取り出すコマの数の上限。超える長さの動画は間隔を広げる（取り出しは 1 コマ 5〜10 ms。dev-log 2026-12-19-video） */
export const MAX_FRAMES = 600;
/** コマの間隔の下限（秒） */
export const MIN_HOP = 0.25;
/**
 * これ以下の違い（画素の値 0〜255 の差の平均）なら「同じ場面」。書き出し直しで、ふつうは 1〜4、
 * 画質を落として大きさを変えた（640×360 → 1280×720・crf 30）動きの速い場面で最大 9 ほど揺れた。
 * 明るさを +0.12 変えた場面は 29 ほど、別の場面どうしは 100 を超えた（dev-log 2026-12-19-video）
 */
export const SAME_PX = 14;
/** 片方にしか無いとみなす重み（1 コマあたり）。違いがこの 2 倍（64）を超えるなら、差し替えより「消して足した」 */
const GAP = 32;
/** これより短い「変えた」は揺れとみなす（秒）。キーフレームの境目のにじみ */
const MIN_CHANGE = 0.5;
/** これより短い「同じ」をはさんだ区間はつなぐ（秒） */
const JOIN = 1;
/** 見本の絵を作る区間の数の上限（それより後の区間は絵なしで出す） */
export const MAX_THUMBS = 24;

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|ogv|mkv)$/i;

/** 動画のファイルか（名前の拡張子か MIME の型で見る） */
export function isVideoFile(name: string, mimeType: string): boolean {
    return mimeType.startsWith('video/') || VIDEO_EXT.test(name);
}

/** コマの列（n コマ × FRAME_DIM の値。0〜255） */
export interface Frames {
    n: number;
    hop: number;
    data: Uint8Array | Float32Array;
}

/** 開いた動画（画面の側で <video> から作る。試験は作り物） */
export interface OpenedVideo {
    duration: number;
    width: number;
    height: number;
    /** t 秒のコマの小さな絵（16 × 9 の RGB。FRAME_DIM の数）。シークして取る（確かだが、キーフレームの間が長い動画では遅い） */
    frame(t: number): Promise<Uint8Array>;
    /**
     * 速く再生しながら、出てきたコマを順に渡す（シークのたびにキーフレームからデコードし直さずに済む）。
     * 最後まで見られたら true。途中で止まった（タブが隠れて再生が止まった など）・できない環境なら false。
     * 取りこぼした時刻は frame でシークして埋める（sampleFrames）。無ければシークだけで取る。
     */
    scan?(onFrame: (t: number, frame: Uint8Array) => void): Promise<boolean>;
    /** scan にかかる見込み（秒。長さ ÷ 再生の速さ）。シークで全部取るほうが速そうなら scan を使わない */
    scanSeconds?: number;
    /** t 秒のコマの見本の絵（data: の URL。小さな JPEG） */
    thumb(t: number): Promise<string>;
    close(): void;
}

/** 動画を開く口。読めない形（その Chrome が持たないコーデック）なら投げる */
export type VideoOpener = (bytes: Uint8Array, mimeType: string) => Promise<OpenedVideo>;

/** 2 つの版で共通の間隔（長い方に合わせる。同じ間隔でないと対応付けられない） */
export function hopFor(durationA: number, durationB: number): number {
    return Math.max(MIN_HOP, Math.max(durationA, durationB) / MAX_FRAMES);
}

/**
 * 再生しながら拾うとき、狙った時刻の前後のコマの間がこれ以下なら、2 つを時刻の比で混ぜてその時刻のコマとする（秒）。
 * それより開いた所はシークで取り直す。いちばん近いコマをそのまま使うと、8 倍速ではずれが平均 0.03・最大 0.07 秒ほどあり、
 * 動きの速い場面で、書き出し直しただけの 2 つの版が「違う」に見えた（dev-log 2026-12-19-video）。
 */
export const SCAN_SPAN = 0.3;
/**
 * 前後のコマの違いがこれを超えたら、間で場面が切り替わった（カット）とみなし、混ぜずにシークで取る。
 * カットをまたいで混ぜると、混ぜ具合が版ごとに変わり、書き出し直しただけの版でカットの前後 2 コマが「違う」に見えた。
 */
const CUT_PX = 20;

function rawDist(a: Uint8Array, b: Uint8Array): number {
    let s = 0;
    for (let k = 0; k < FRAME_DIM; k++) { s += Math.abs(a[k] - b[k]); }
    return s / FRAME_DIM;
}

/** hop 秒ごとのコマを取り出す。コマの真ん中の時刻を取る（0 秒ちょうどは黒いことがある） */
export async function sampleFrames(v: OpenedVideo, hop: number, onProgress?: (done: number, total: number) => void): Promise<Frames> {
    // 端の半コマに満たない分は数えない（書き出し直しで長さが 60.00 → 60.01 秒になり、1 コマ「足した」と出たため）
    const n = Math.max(1, Math.round(v.duration / hop));
    const data = new Uint8Array(n * FRAME_DIM);
    const at = (i: number) => Math.min((i + 0.5) * hop, Math.max(0, v.duration - 0.01));
    const filled = new Uint8Array(n);
    let done = 0;
    // 先にいくつかの時刻をシークで取り、1 回の重さを測る。キーフレームの間が短い動画（スマホ・見本の webm）は
    // シークのほうが速く、間が長い動画（x264 の既定は 250 コマおき）は再生しながら拾うほうが速い。
    // 0 秒はキーフレームの上で軽く、見込みが甘くなった（60 秒の H.264 でシークを選び、再生の倍の 20 秒かかった）ので避ける。
    // 見込みは揺れるので、シークが再生の 6 割より速そうなときだけシークにする（どちらでも結果は同じ。速さだけの話）
    let perSeek = 0;
    const probe = [...new Set([0.13, 0.37, 0.61, 0.87].map((f) => Math.min(n - 1, Math.floor(n * f))))];
    for (const i of probe) {
        const t0 = Date.now();
        data.set((await v.frame(at(i))).subarray(0, FRAME_DIM), i * FRAME_DIM);
        perSeek += (Date.now() - t0) / 1000 / probe.length;
        filled[i] = 1;
        onProgress?.(++done, n);
    }
    if (v.scan && perSeek * (n - done) > 0.6 * (v.scanSeconds ?? 0)) {
        let lastT = -Infinity;
        let last: Uint8Array | null = null;
        await v.scan((t, frame) => {
            if (last && t > lastT && t - lastT <= SCAN_SPAN && rawDist(last, frame) <= CUT_PX) {
                for (let i = Math.max(0, Math.floor(lastT / hop - 0.5)); i < n && at(i) <= t; i++) {
                    if (filled[i] || at(i) < lastT) { continue; }
                    const w = (at(i) - lastT) / (t - lastT);
                    for (let k = 0; k < FRAME_DIM; k++) { data[i * FRAME_DIM + k] = Math.round(last[k] * (1 - w) + frame[k] * w); }
                    filled[i] = 1;
                    done++;
                }
            }
            if (t >= lastT || !last) { lastT = t; last = frame; }
            onProgress?.(done, n);
        });
    }
    for (let i = 0; i < n; i++) {
        if (filled[i]) { continue; }
        data.set((await v.frame(at(i))).subarray(0, FRAME_DIM), i * FRAME_DIM);
        onProgress?.(++done, n);
    }
    return { n, hop, data };
}

/** 画素の値の差の平均（0〜255） */
export function frameDist(a: Frames, i: number, b: Frames, j: number): number {
    let s = 0;
    const x = i * FRAME_DIM;
    const y = j * FRAME_DIM;
    for (let k = 0; k < FRAME_DIM; k++) { s += Math.abs(a.data[x + k] - b.data[y + k]); }
    return s / FRAME_DIM;
}

const MEASURE: Measure<Frames> = {
    dist: frameDist, same: SAME_PX, gap: GAP,
    slice: (f, from, to) => ({ n: to - from, hop: f.hop, data: f.data.subarray(from * FRAME_DIM, to * FRAME_DIM) }),
    coarsen: (f, k) => {
        if (k <= 1) { return f; }
        const n = Math.ceil(f.n / k);
        const data = new Float32Array(n * FRAME_DIM);
        for (let i = 0; i < n; i++) {
            const a = i * k;
            const e = Math.min(f.n, a + k);
            for (let j = a; j < e; j++) {
                for (let d = 0; d < FRAME_DIM; d++) { data[i * FRAME_DIM + d] += f.data[j * FRAME_DIM + d] / (e - a); }
            }
        }
        return { n, hop: f.hop * k, data };
    },
};

export interface VideoRegion {
    state: RegionState;
    /** 前の版・後の版の中の時刻（秒）。足した区間の before と、消した区間の after は長さ 0（その位置） */
    before: [number, number];
    after: [number, number];
    /** 区間の真ん中のコマの見本の絵（data: の URL）。長さ 0 の側・上限を超えた区間には無い */
    beforeThumb?: string;
    afterThumb?: string;
}

/** コマの列どうしの、変わった区間（秒）。同じなら空 */
export function videoRegions(a: Frames, b: Frames, maxCells = 16_000_000): VideoRegion[] {
    return timeRegions(alignSeqs(a, b, MEASURE, maxCells), a.hop, MIN_CHANGE, JOIN)
        .map(({ state, before, after }) => ({ state, before, after }));
}

export interface VideoSide { duration: number; width: number; height: number }

/** 動画の差分（画面に出すもの一式） */
export interface VideoDiff {
    kind: 'video';
    before: VideoSide;
    after: VideoSide;
    /** コマの間隔（秒。区間の境目の細かさ） */
    hop: number;
    regions: VideoRegion[];
    /** 音の差分。両方の版の音を読めたときだけ（音の無い動画・読めない音の形なら無い） */
    audio?: AudioRegion[];
    /** 音が片方の版にだけあるとき、その側 */
    audioOnly?: 'before' | 'after';
}

/**
 * 2 つの版のファイルから、場面の区間（と音の区間）を作る。動画を開けなければ投げる。
 * 2 つの版のコマは同時に取る（再生しながら拾うので、待ち時間の大半はデコード。60 秒の H.264 の 2 つで 18 秒 → 9 秒ほど。dev-log）。
 */
export async function diffVideo(beforeBytes: Uint8Array, afterBytes: Uint8Array, mimeType: string, open: VideoOpener,
    decodeAudio?: AudioDecoder, onProgress?: (done: number, total: number) => void): Promise<VideoDiff> {
    const va = await open(beforeBytes, mimeType);
    try {
        const vb = await open(afterBytes, mimeType);
        try {
            const hop = hopFor(va.duration, vb.duration);
            const na = Math.max(1, Math.round(va.duration / hop));
            const nb = Math.max(1, Math.round(vb.duration / hop));
            let da = 0;
            let db = 0;
            const [fa, fb] = await Promise.all([
                sampleFrames(va, hop, onProgress && ((d) => { da = d; onProgress(da + db, na + nb); })),
                sampleFrames(vb, hop, onProgress && ((d) => { db = d; onProgress(da + db, na + nb); })),
            ]);
            const regions = videoRegions(fa, fb);
            for (const r of regions.slice(0, MAX_THUMBS)) {
                const mid = (x: [number, number]) => Math.min((x[0] + x[1]) / 2, x[1] - hop / 2);
                if (r.before[1] > r.before[0]) { r.beforeThumb = await va.thumb(mid(r.before)); }
                if (r.after[1] > r.after[0]) { r.afterThumb = await vb.thumb(mid(r.after)); }
            }
            const side = (v: OpenedVideo): VideoSide => ({ duration: v.duration, width: v.width, height: v.height });
            const out: VideoDiff = { kind: 'video', before: side(va), after: side(vb), hop, regions };
            if (decodeAudio) {
                // 音の無い動画は、デコードが投げる（Chrome の decodeAudioData。dev-log の確かめ）
                const [pa, pb] = await Promise.all([decodeAudio(beforeBytes).catch(() => null), decodeAudio(afterBytes).catch(() => null)]);
                if (pa && pb) { out.audio = audioRegions(pa.samples, pb.samples); }
                else if (pa || pb) { out.audioOnly = pa ? 'before' : 'after'; }
            }
            return out;
        } finally { vb.close(); }
    } finally { va.close(); }
}

/**
 * RGBA の絵（w × h）を、ます目ごとの平均で 16 × 9 の RGB にする（縮めるときの折り返しの揺れを抑える）。
 * 動画の縦横の比が 16:9 でなくても、そのまま 16 × 9 に引き伸ばす（比べるだけなので形は問わない）。
 */
export function blockAverage(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number): Uint8Array {
    const out = new Uint8Array(FRAME_DIM);
    for (let y = 0; y < THUMB_H; y++) {
        const y0 = Math.floor((y * h) / THUMB_H);
        const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / THUMB_H));
        for (let x = 0; x < THUMB_W; x++) {
            const x0 = Math.floor((x * w) / THUMB_W);
            const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / THUMB_W));
            let r = 0;
            let g = 0;
            let b = 0;
            let n = 0;
            for (let yy = y0; yy < y1 && yy < h; yy++) {
                for (let xx = x0; xx < x1 && xx < w; xx++) {
                    const o = (yy * w + xx) * 4;
                    r += rgba[o]; g += rgba[o + 1]; b += rgba[o + 2]; n++;
                }
            }
            const o = (y * THUMB_W + x) * 3;
            out[o] = n ? Math.round(r / n) : 0;
            out[o + 1] = n ? Math.round(g / n) : 0;
            out[o + 2] = n ? Math.round(b / n) : 0;
        }
    }
    return out;
}
