/**
 * 音声の差分（設計 §5.5。0.3.0）。2 つの版の音を時間で対応付け、足した・消した・変えた区間を秒で返す。
 *
 * 流れ:
 *   1. 音を 1 チャンネル・AUDIO_RATE（11,025 Hz）にそろえる（デコードは画面の側。Web Audio。platform/audiodecode.ts）
 *   2. 短い間隔（HOP 秒）ごとに、帯域ごとの強さ（dB）を取る（features）。バイトではなく「聞こえ方」で比べるため。
 *      mp3 を書き出し直すとバイトは全部変わるが、帯域ごとの強さはほとんど変わらない。
 *   3. 2 つの列を、Needleman–Wunsch（ずれを許す対応付け）で並べる（align）。先頭と末尾の同じところは先に外す。
 *      残りが大きすぎるときは、間隔を粗くしてから並べる（MAX_CELLS。対応付けの表の大きさの上限）。
 *   4. 対応の列を区間にまとめる（regions）。短い揺れは同じとみなし、近い区間はつなぐ。
 *
 * ここは DOM にも Web Audio にも依存しない（Node で単体試験する。WAV だけはここで読める: parseWav）。
 */

import { diffAudioTags, readAudioTags, type TagChange } from './audiotags.ts';

/** 比べるときの音の速さ（Hz）。人の声・楽器の音の高さが分かる 5 kHz までを見る */
export const AUDIO_RATE = 11025;
/** 特徴を取る間隔（秒）。区間の境目の細かさ */
export const HOP = 0.05;
/** 対応付けの表の大きさの上限（前の版の列の長さ × 後の版の列の長さ）。超えたら間隔を粗くする */
export const MAX_CELLS = 16_000_000;

const WIN = 1024;
const BANDS = 16;
const FLOOR_DB = -70;
/** これ以下の違い（帯域ごとの dB の差の平均）なら「同じ音」。mp3 の書き出し直しで 1〜2 dB ほど揺れる（dev-log の測定） */
export const SAME_DB = 4;
/** 対応付けで、片方にしか無いとみなす重み（1 コマあたり）。違いがこの 2 倍を超えるなら、置き換えより「消して足した」 */
const GAP = 9;
/** これより短い「変えた」は揺れとみなす（秒） */
const MIN_CHANGE = 0.25;
/** これより短い「同じ」をはさんだ区間はつなぐ（秒） */
const JOIN = 0.5;

/** 1 チャンネル・AUDIO_RATE にそろえた音 */
export interface Pcm {
    samples: Float32Array;
    /** 元のチャンネルの数・長さ（秒） */
    channels: number;
    duration: number;
}

export type AudioDecoder = (bytes: Uint8Array) => Promise<Pcm>;

const AUDIO_EXT = /\.(mp3|m4a|aac|wav|wave|flac|ogg|oga|opus|weba)$/i;

/** 音声のファイルか（名前の拡張子か MIME の型で見る） */
export function isAudioFile(name: string, mimeType: string): boolean {
    return mimeType.startsWith('audio/') || AUDIO_EXT.test(name);
}

// ---- WAV（試験と見本。ブラウザでは Web Audio が読む） ----

/** WAV（PCM 8/16/24/32 ビット・浮動小数 32 ビット）を読み、1 チャンネル・AUDIO_RATE にする。読めなければ null */
export function parseWav(b: Uint8Array): Pcm | null {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const tag = (o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
    if (b.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') { return null; }
    let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
    let data: [number, number] | null = null;
    for (let o = 12; o + 8 <= b.length;) {
        const id = tag(o);
        const n = dv.getUint32(o + 4, true);
        const body = o + 8;
        if (id === 'fmt ' && n >= 16 && body + 16 <= b.length) {
            let format = dv.getUint16(body, true);
            if (format === 0xfffe && n >= 26) { format = dv.getUint16(body + 24, true); } // WAVE_FORMAT_EXTENSIBLE の中の型
            fmt = { format, channels: dv.getUint16(body + 2, true), rate: dv.getUint32(body + 4, true), bits: dv.getUint16(body + 14, true) };
        } else if (id === 'data') {
            data = [body, Math.min(n, b.length - body)];
        }
        o = body + n + (n & 1);
    }
    if (!fmt || !data || fmt.channels < 1 || fmt.rate < 1000 || fmt.rate > 768000) { return null; }
    const { format, channels, rate, bits } = fmt;
    const bytesPer = bits / 8;
    if (!((format === 1 && [8, 16, 24, 32].includes(bits)) || (format === 3 && bits === 32))) { return null; }
    const frames = Math.floor(data[1] / (bytesPer * channels));
    const mono = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
        let sum = 0;
        for (let c = 0; c < channels; c++) {
            const o = data[0] + (i * channels + c) * bytesPer;
            let v: number;
            if (format === 3) { v = dv.getFloat32(o, true); }
            else if (bits === 8) { v = (b[o] - 128) / 128; }
            else if (bits === 16) { v = dv.getInt16(o, true) / 32768; }
            else if (bits === 24) { v = ((b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) << 8 >> 8) / 8388608; }
            else { v = dv.getInt32(o, true) / 2147483648; }
            sum += v;
        }
        mono[i] = sum / channels;
    }
    return { samples: resample(mono, rate, AUDIO_RATE), channels, duration: frames / rate };
}

/** 速さを変える。下げるときは、出力の 1 つ分の幅の平均を取る（折り返しの雑音を抑える。比べるためなので音質は問わない） */
export function resample(x: Float32Array, from: number, to: number): Float32Array {
    if (from === to) { return x; }
    const n = Math.max(0, Math.floor((x.length * to) / from));
    const out = new Float32Array(n);
    const r = from / to;
    if (r > 1) {
        for (let i = 0; i < n; i++) {
            const a = Math.floor(i * r);
            const e = Math.min(x.length, Math.max(a + 1, Math.floor((i + 1) * r)));
            let s = 0;
            for (let k = a; k < e; k++) { s += x[k]; }
            out[i] = s / (e - a);
        }
    } else {
        for (let i = 0; i < n; i++) {
            const p = i * r;
            const a = Math.floor(p);
            const f = p - a;
            out[i] = x[a] * (1 - f) + (x[Math.min(a + 1, x.length - 1)] ?? 0) * f;
        }
    }
    return out;
}

export const wavDecoder: AudioDecoder = async (bytes) => {
    const p = parseWav(bytes);
    if (!p) { throw new Error('WAV として読めません'); }
    return p;
};

// ---- 特徴（帯域ごとの強さ） ----

export interface Features {
    /** コマの数・間隔（秒） */
    n: number;
    hop: number;
    /** n × BANDS の dB（FLOOR_DB で下を切る） */
    bands: Float32Array;
    /** コマごとの音の大きさ（dB） */
    level: Float32Array;
}

/** 帯域の境（FFT の番号）。80 Hz〜5 kHz を対数で 16 に分ける */
const EDGES = (() => {
    const out: number[] = [];
    for (let k = 0; k <= BANDS; k++) {
        const hz = 80 * Math.pow(5000 / 80, k / BANDS);
        out.push(Math.max(1, Math.round((hz / AUDIO_RATE) * WIN)));
    }
    for (let k = 1; k <= BANDS; k++) { if (out[k] <= out[k - 1]) { out[k] = out[k - 1] + 1; } }
    return out;
})();

const HANN = (() => { const w = new Float32Array(WIN); for (let i = 0; i < WIN; i++) { w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WIN - 1)); } return w; })();

/** 基数 2 の FFT（その場で書き換える） */
function fft(re: Float64Array, im: Float64Array): void {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) { j ^= bit; }
        j ^= bit;
        if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let len = 2; len <= n; len <<= 1) {
        const ang = (-2 * Math.PI) / len;
        const wr = Math.cos(ang);
        const wi = Math.sin(ang);
        for (let i = 0; i < n; i += len) {
            let cr = 1;
            let ci = 0;
            for (let k = 0; k < len / 2; k++) {
                const a = i + k;
                const b = a + len / 2;
                const tr = re[b] * cr - im[b] * ci;
                const ti = re[b] * ci + im[b] * cr;
                re[b] = re[a] - tr; im[b] = im[a] - ti;
                re[a] += tr; im[a] += ti;
                const ncr = cr * wr - ci * wi;
                ci = cr * wi + ci * wr;
                cr = ncr;
            }
        }
    }
}

const db = (power: number) => Math.max(FLOOR_DB, 10 * Math.log10(power + 1e-12));

export function features(x: Float32Array, hop = HOP): Features {
    const step = Math.max(1, Math.round(hop * AUDIO_RATE));
    const n = Math.max(1, Math.ceil(x.length / step));
    const bands = new Float32Array(n * BANDS);
    const level = new Float32Array(n);
    const re = new Float64Array(WIN);
    const im = new Float64Array(WIN);
    for (let f = 0; f < n; f++) {
        const start = f * step - (WIN - step) / 2;
        let energy = 0;
        for (let i = 0; i < WIN; i++) {
            const k = Math.round(start + i);
            const v = k >= 0 && k < x.length ? x[k] : 0;
            energy += v * v;
            re[i] = v * HANN[i];
            im[i] = 0;
        }
        level[f] = db(energy / WIN);
        fft(re, im);
        for (let b = 0; b < BANDS; b++) {
            let p = 0;
            for (let k = EDGES[b]; k < EDGES[b + 1]; k++) { p += re[k] * re[k] + im[k] * im[k]; }
            // 帯域の幅で割り、窓の大きさでそろえる（音の大きさが同じなら、帯域の数・窓の大きさによらず同じ値）
            bands[f * BANDS + b] = db(p / (EDGES[b + 1] - EDGES[b]) / (WIN * WIN / 4));
        }
    }
    return { n, hop: step / AUDIO_RATE, bands, level };
}

/** k コマずつ平均して粗くする（対応付けの表が大きすぎるとき） */
function coarsen(f: Features, k: number): Features {
    if (k <= 1) { return f; }
    const n = Math.ceil(f.n / k);
    const bands = new Float32Array(n * BANDS);
    const level = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const a = i * k;
        const e = Math.min(f.n, a + k);
        for (let j = a; j < e; j++) {
            level[i] += f.level[j] / (e - a);
            for (let b = 0; b < BANDS; b++) { bands[i * BANDS + b] += f.bands[j * BANDS + b] / (e - a); }
        }
    }
    return { n, hop: f.hop * k, bands, level };
}

/** 音のある帯域とみなす強さ（dB）。これより弱い帯域どうしは比べない（静かな帯域で平均が薄まり、音量の変化を見落とすため） */
const ACTIVE_DB = -55;

/**
 * 2 つのコマの違い: 音のある帯域（どちらかが ACTIVE_DB を超える）だけの、帯域ごとの dB の差の平均。
 * 両方とも静かなら 0。shift はそろえる音量の差（後 − 前）。
 * 全部の帯域で割ると、音が 2〜3 の帯域にしか無い楽器の +6 dB が 1 dB ほどに薄まった（見本の 3 版目で見落とした）。
 */
function dist(a: Features, i: number, b: Features, j: number, shift = 0): number {
    let s = 0;
    let n = 0;
    for (let k = 0; k < BANDS; k++) {
        const x = a.bands[i * BANDS + k];
        const y = Math.max(FLOOR_DB, b.bands[j * BANDS + k] - shift);
        if (x <= ACTIVE_DB && y <= ACTIVE_DB) { continue; }
        s += Math.abs(x - y);
        n++;
    }
    return n ? s / n : 0;
}

// ---- 対応付け ----

/** 対応の 1 歩: '=' は対応（同じ音）、'~' は対応（違う音）、'-' は前にだけある、'+' は後にだけある */
type Op = '=' | '~' | '-' | '+';
interface Step { op: Op; i: number; j: number }

function align(a: Features, b: Features, maxCells: number): Step[] {
    const steps: Step[] = [];
    let pre = 0;
    while (pre < a.n && pre < b.n && dist(a, pre, b, pre) <= SAME_DB) { pre++; }
    let suf = 0;
    while (suf < a.n - pre && suf < b.n - pre && dist(a, a.n - 1 - suf, b, b.n - 1 - suf) <= SAME_DB) { suf++; }
    for (let k = 0; k < pre; k++) { steps.push({ op: '=', i: k, j: k }); }
    const n = a.n - pre - suf;
    const m = b.n - pre - suf;
    if (n === 0 || m === 0) {
        for (let i = 0; i < n; i++) { steps.push({ op: '-', i: pre + i, j: pre }); }
        for (let j = 0; j < m; j++) { steps.push({ op: '+', i: pre, j: pre + j }); }
    } else {
        // 真ん中が大きすぎれば、k コマずつまとめて並べ、結果を元の細かさに戻す
        const k = n * m > maxCells ? Math.ceil(Math.sqrt((n * m) / maxCells)) : 1;
        const A = coarsen(slice(a, pre, a.n - suf), k);
        const B = coarsen(slice(b, pre, b.n - suf), k);
        for (const s of needleman(A, B)) {
            for (let t = 0; t < k; t++) {
                const i = pre + s.i * k + t;
                const j = pre + s.j * k + t;
                if (s.op === '-' ) { if (i < a.n - suf) { steps.push({ op: '-', i, j: pre + s.j * k }); } }
                else if (s.op === '+') { if (j < b.n - suf) { steps.push({ op: '+', i: pre + s.i * k, j }); } }
                else if (i < a.n - suf && j < b.n - suf) { steps.push({ op: dist(a, i, b, j) <= SAME_DB ? '=' : '~', i, j }); }
            }
        }
    }
    for (let k = suf; k > 0; k--) { steps.push({ op: '=', i: a.n - k, j: b.n - k }); }
    return steps;
}

function slice(f: Features, from: number, to: number): Features {
    return { n: to - from, hop: f.hop, bands: f.bands.subarray(from * BANDS, to * BANDS), level: f.level.subarray(from, to) };
}

/** Needleman–Wunsch（違いの和が最も小さい対応）。表は 1 バイト × n × m */
function needleman(a: Features, b: Features): Step[] {
    const n = a.n;
    const m = b.n;
    const dir = new Uint8Array(n * m); // 0: 斜め 1: 上（前にだけ） 2: 左（後にだけ）
    let prev = new Float64Array(m + 1);
    let cur = new Float64Array(m + 1);
    for (let j = 0; j <= m; j++) { prev[j] = j * GAP; }
    for (let i = 1; i <= n; i++) {
        cur[0] = i * GAP;
        for (let j = 1; j <= m; j++) {
            const d = prev[j - 1] + dist(a, i - 1, b, j - 1);
            const u = prev[j] + GAP;
            const l = cur[j - 1] + GAP;
            let best = d;
            let w = 0;
            if (u < best) { best = u; w = 1; }
            if (l < best) { best = l; w = 2; }
            cur[j] = best;
            dir[(i - 1) * m + (j - 1)] = w;
        }
        [prev, cur] = [cur, prev];
    }
    const out: Step[] = [];
    let i = n;
    let j = m;
    while (i > 0 || j > 0) {
        const w = i > 0 && j > 0 ? dir[(i - 1) * m + (j - 1)] : i > 0 ? 1 : 2;
        if (w === 0) { i--; j--; out.push({ op: dist(a, i, b, j) <= SAME_DB ? '=' : '~', i, j }); }
        else if (w === 1) { i--; out.push({ op: '-', i, j }); }
        else { j--; out.push({ op: '+', i, j }); }
    }
    return out.reverse();
}

// ---- 区間 ----

export type AudioRegionState = 'changed' | 'added' | 'removed';

export interface AudioRegion {
    state: AudioRegionState;
    /** 前の版・後の版の中の時刻（秒）。足した区間の before と、消した区間の after は長さ 0（その位置） */
    before: [number, number];
    after: [number, number];
    /** 音の形は同じで、大きさだけが変わったとき、その差（dB。後 − 前） */
    gainDb?: number;
}

/** 対応の列を区間にまとめる */
function toRegions(steps: Step[], a: Features, b: Features): AudioRegion[] {
    const hop = a.hop;
    const ops = steps.map((s) => s.op);
    // 短い「違う音」だけの塊は揺れとみなして「同じ」に戻す
    const minC = Math.max(1, Math.round(MIN_CHANGE / hop));
    for (let k = 0; k < ops.length;) {
        if (ops[k] === '=') { k++; continue; }
        let e = k;
        while (e < ops.length && ops[e] !== '=') { e++; }
        if (e - k < minC && ops.slice(k, e).every((o) => o === '~')) { for (let t = k; t < e; t++) { ops[t] = '='; } }
        k = e;
    }
    // 違うところの塊を作り、短い「同じ」をはさむ塊はつなぐ
    const runs: [number, number][] = [];
    const joinN = Math.round(JOIN / hop);
    for (let k = 0; k < ops.length;) {
        if (ops[k] === '=') { k++; continue; }
        let e = k;
        while (e < ops.length && ops[e] !== '=') { e++; }
        const last = runs[runs.length - 1];
        if (last && k - last[1] <= joinN) { last[1] = e; } else { runs.push([k, e]); }
        k = e;
    }
    const out: AudioRegion[] = [];
    for (const [k, e] of runs) {
        const part = steps.slice(k, e).map((s, t) => ({ ...s, op: ops[k + t] }));
        const has = (o: Op) => part.some((s) => s.op === o);
        const is = part.filter((s) => s.op !== '+').map((s) => s.i);
        const js = part.filter((s) => s.op !== '-').map((s) => s.j);
        const at = steps[k];
        const before: [number, number] = is.length ? [Math.min(...is) * hop, (Math.max(...is) + 1) * hop] : [at.i * hop, at.i * hop];
        const after: [number, number] = js.length ? [Math.min(...js) * hop, (Math.max(...js) + 1) * hop] : [at.j * hop, at.j * hop];
        let state: AudioRegionState = !has('+') && !has('~') ? 'removed' : !has('-') && !has('~') ? 'added' : 'changed';
        // 境目の 1〜2 コマの揺れで「変えた」になったものを、足した・消したに戻す
        // （3 分の曲の 80 秒に 5 秒を挟むと、前の版の 0.05 秒が巻き込まれて「変えた」になった。dev-log）
        const lb = before[1] - before[0];
        const la = after[1] - after[0];
        if (state === 'changed' && lb < MIN_CHANGE && la >= 4 * Math.max(lb, hop)) { state = 'added'; before[1] = before[0]; }
        else if (state === 'changed' && la < MIN_CHANGE && lb >= 4 * Math.max(la, hop)) { state = 'removed'; after[1] = after[0]; }
        const r: AudioRegion = { state, before, after };
        if (state === 'changed' && !has('+') && !has('-')) {
            // 対応したまま違う音: 音量をそろえると同じなら「音量だけ」
            let g = 0;
            for (const s of part) { g += b.level[s.j] - a.level[s.i]; }
            g /= part.length;
            let d = 0;
            for (const s of part) { d += dist(a, s.i, b, s.j, g); }
            if (d / part.length <= SAME_DB && Math.abs(g) >= 1) { r.gainDb = Math.round(g * 10) / 10; }
        }
        out.push(r);
    }
    return out;
}

/** 2 つの音の、変わった区間（秒）。同じなら空。maxCells は試験で粗くする道を通すため */
export function audioRegions(before: Float32Array, after: Float32Array, maxCells = MAX_CELLS): AudioRegion[] {
    const a = features(before);
    const b = features(after);
    return toRegions(align(a, b, maxCells), a, b);
}

/** 波形の絵の列の数（画面の幅に足りる数。版ごとに 2 × この数の数を持つ） */
export const PEAK_COLUMNS = 800;

export interface AudioSide {
    duration: number;
    channels: number;
    /** 波形（peaks の形） */
    peaks: Float32Array;
}

/** 音声の差分（画面に出すもの一式） */
export interface AudioDiff {
    kind: 'audio';
    before: AudioSide;
    after: AudioSide;
    regions: AudioRegion[];
    tags: TagChange[];
}

/** 2 つの版のファイルから、音の区間とタグの差分を作る。デコードできなければ投げる */
export async function diffAudio(beforeBytes: Uint8Array, afterBytes: Uint8Array, decode: AudioDecoder): Promise<AudioDiff> {
    const [a, b] = await Promise.all([decode(beforeBytes), decode(afterBytes)]);
    const side = (p: Pcm): AudioSide => ({ duration: p.duration, channels: p.channels, peaks: peaks(p.samples, PEAK_COLUMNS) });
    return {
        kind: 'audio', before: side(a), after: side(b),
        regions: audioRegions(a.samples, b.samples),
        tags: diffAudioTags(readAudioTags(beforeBytes), readAudioTags(afterBytes)),
    };
}

/** 波形の絵のための、列ごとの最小・最大（[min0, max0, min1, max1, ...]） */
export function peaks(x: Float32Array, columns: number): Float32Array {
    const out = new Float32Array(columns * 2);
    const per = x.length / columns;
    for (let c = 0; c < columns; c++) {
        const a = Math.floor(c * per);
        const e = Math.max(a + 1, Math.floor((c + 1) * per));
        let lo = 0;
        let hi = 0;
        for (let k = a; k < e && k < x.length; k++) { if (x[k] < lo) { lo = x[k]; } if (x[k] > hi) { hi = x[k]; } }
        out[c * 2] = lo;
        out[c * 2 + 1] = hi;
    }
    return out;
}
