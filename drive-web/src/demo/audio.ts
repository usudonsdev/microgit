/**
 * 音声の見本（?demo=audio）。WAV をその場で作る（録音した音を同梱しない。著作物を入れない・拡張を小さく保つ）。
 * 4 回直した履歴: 0 最初 → 1 途中に 2 秒の間奏を足す → 2 後半の 2 秒を消し、曲名を直す → 3 終わりの 3 秒を大きくする（+6 dB）。
 */
import { FakeDrive } from '../core/fakeDrive.ts';
import type { Demo } from './seed.ts';

export const WAV_MIME = 'audio/wav';
const RATE = 22050;
const NOTE = 0.5;

/** 16 ビット・1 チャンネルの WAV。tags は LIST/INFO に入れる（INAM 曲名・IART アーティスト） */
export function makeWav(samples: Float32Array, rate = RATE, tags: Record<string, string> = {}): Uint8Array {
    const enc = new TextEncoder();
    const info: Uint8Array[] = [];
    for (const [k, v] of Object.entries(tags)) {
        const body = enc.encode(`${v}\0`);
        const pad = body.length & 1;
        const chunk = new Uint8Array(8 + body.length + pad);
        chunk.set(enc.encode(k), 0);
        new DataView(chunk.buffer).setUint32(4, body.length, true);
        chunk.set(body, 8);
        info.push(chunk);
    }
    const infoLen = info.reduce((n, c) => n + c.length, 0);
    const list = infoLen ? 12 + infoLen : 0;
    const data = samples.length * 2;
    const out = new Uint8Array(12 + 24 + list + 8 + data);
    const dv = new DataView(out.buffer);
    let o = 0;
    const tag = (s: string) => { out.set(enc.encode(s), o); o += 4; };
    const u32 = (v: number) => { dv.setUint32(o, v, true); o += 4; };
    const u16 = (v: number) => { dv.setUint16(o, v, true); o += 2; };
    tag('RIFF'); u32(out.length - 8); tag('WAVE');
    tag('fmt '); u32(16); u16(1); u16(1); u32(rate); u32(rate * 2); u16(2); u16(16);
    if (list) { tag('LIST'); u32(4 + infoLen); tag('INFO'); for (const c of info) { out.set(c, o); o += c.length; } }
    tag('data'); u32(data);
    for (let i = 0; i < samples.length; i++) { dv.setInt16(o, Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), true); o += 2; }
    return out;
}

/** 音の高さ（半音の番号。0 が A4 = 440 Hz） */
type Note = number;
const MELODY: Note[] = [-9, -5, -2, 3, 0, -2, -5, -2, -9, -7, -5, -4, -2, 0, -2, -5, 3, 5, 7, 3, 0, -2, -5, -9];
const INTERLUDE: Note[] = [10, 12, 14, 15];

/** 1 音（倍音つきの音と、立ち上がり・減衰） */
function voice(n: Note, seconds: number, gain: number): Float32Array {
    const f = 440 * Math.pow(2, n / 12);
    const len = Math.round(seconds * RATE);
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
        const t = i / RATE;
        const env = Math.min(1, t / 0.02) * Math.exp(-3 * t);
        out[i] = gain * env * (0.6 * Math.sin(2 * Math.PI * f * t) + 0.25 * Math.sin(4 * Math.PI * f * t) + 0.1 * Math.sin(6 * Math.PI * f * t));
    }
    return out;
}

function render(notes: Note[], gainFrom = Infinity, gainDb = 0): Float32Array {
    const parts = notes.map((n, i) => voice(n, NOTE, 0.3 * (i * NOTE >= gainFrom ? Math.pow(10, gainDb / 20) : 1)));
    const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
}

/** 見本の n 回目の版の音と曲名 */
export function songNotes(step: number): Note[] {
    const notes = [...MELODY];
    if (step >= 1) { notes.splice(8, 0, ...INTERLUDE); }         // 4 秒の所に 2 秒の間奏
    if (step >= 2) { notes.splice(20, 4); }                         // 10〜12 秒を消す
    return notes;
}

export function makeSong(step: number, extra?: Note[]): Uint8Array {
    const notes = extra ? [...songNotes(3), ...extra] : songNotes(step);
    const samples = step >= 3 ? render(notes, (songNotes(3).length - 6) * NOTE, 6) : render(notes);
    return makeWav(samples, RATE, { INAM: step >= 2 ? 'よりみちのうた（短く）' : 'よりみちのうた', IART: 'verEve の見本' });
}

/** 「見本の編集」: 終わりに 1 音ずつ足す */
export function songDemoEdit(n: number): Uint8Array {
    return makeSong(3, [-9 + n]);
}

export function seedSongDemo(): Demo {
    const drive = new FakeDrive('あなた');
    const shared = drive.addFolder('チームの共有ドライブ');
    const folder = drive.addFolder('よりみち', shared.id);
    const times = ['2026-12-01T10:00:00+09:00', '2026-12-03T15:20:00+09:00', '2026-12-08T09:45:00+09:00', '2026-12-12T18:05:00+09:00'];
    const who = ['佐藤', '鈴木', '佐藤', '鈴木'];
    let t = Date.parse(times[0]);
    drive.clock = () => new Date(t);
    const f = drive.putAs(who[0], { name: 'よりみちのうた.wav', parent: folder.id, mimeType: WAV_MIME }, makeSong(0));
    for (let i = 1; i < 4; i++) {
        t = Date.parse(times[i]);
        drive.putAs(who[i], f.id, makeSong(i));
    }
    drive.clock = null;
    return { drive, fileId: f.id };
}
