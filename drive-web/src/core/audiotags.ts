/**
 * 音声のファイルのタグ（曲名・アーティストなど）を読む（設計 §5.5「タグの差分も出す」）。
 * 読むのは: mp3 の ID3v2（2.2・2.3・2.4）と ID3v1、WAV の LIST/INFO、FLAC の Vorbis コメント。
 * m4a（MP4 の ilst）・Ogg の中のコメントは読まない（0.3.0。読めないときはタグの差分を出さないだけ）。
 *
 * 他の人が作ったファイルなので、長さの欄を信じない（ファイルの外を読まない・読む量に上限を付ける）。
 */

export interface AudioTag { key: string; label: string; value: string }

const LABEL: Record<string, string> = {
    title: '曲名', artist: 'アーティスト', album: 'アルバム', year: '年', track: 'トラック', genre: 'ジャンル', comment: 'コメント',
};
const ORDER = Object.keys(LABEL);

const ID3_FRAMES: Record<string, string> = {
    TIT2: 'title', TPE1: 'artist', TALB: 'album', TYER: 'year', TDRC: 'year', TRCK: 'track', TCON: 'genre', COMM: 'comment',
    TT2: 'title', TP1: 'artist', TAL: 'album', TYE: 'year', TRK: 'track', TCO: 'genre', COM: 'comment',
};
const INFO: Record<string, string> = { INAM: 'title', IART: 'artist', IPRD: 'album', ICRD: 'year', ITRK: 'track', IPRT: 'track', IGNR: 'genre', ICMT: 'comment' };
const VORBIS: Record<string, string> = { TITLE: 'title', ARTIST: 'artist', ALBUM: 'album', DATE: 'year', TRACKNUMBER: 'track', GENRE: 'genre', COMMENT: 'comment', DESCRIPTION: 'comment' };

/** 1 つの値の長さの上限（文字） */
const MAX_VALUE = 500;

function latin1(b: Uint8Array): string { let s = ''; for (const c of b) { s += String.fromCharCode(c); } return s; }
const utf8 = new TextDecoder('utf-8');

function clean(s: string): string {
    // 終わりの NUL・空白と、見えない制御文字を除く（画面には文字として入れるが、改行などで表を崩さない）
    // eslint-disable-next-line no-control-regex
    return s.replace(/\u0000.*$/s, '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_VALUE);
}

function id3Text(b: Uint8Array): string {
    if (!b.length) { return ''; }
    const enc = b[0];
    const body = b.subarray(1);
    if (enc === 0) { return latin1(body); }
    if (enc === 3) { return utf8.decode(body); }
    if (enc === 1 || enc === 2) {
        // 1: BOM 付きの UTF-16、2: BOM 無しの UTF-16BE
        let le = false;
        let o = 0;
        if (enc === 1 && body.length >= 2) { le = body[0] === 0xff && body[1] === 0xfe; o = 2; }
        return new TextDecoder(le ? 'utf-16le' : 'utf-16be').decode(body.subarray(o, o + ((body.length - o) & ~1)));
    }
    return '';
}

/** COMM: 文字の型・言語（3 文字）・短い説明（NUL まで）・本文 */
function id3Comment(b: Uint8Array): string {
    if (b.length < 5) { return ''; }
    const enc = b[0];
    const rest = b.subarray(4);
    const wide = enc === 1 || enc === 2;
    let k = 0;
    if (wide) { while (k + 1 < rest.length && (rest[k] || rest[k + 1])) { k += 2; } k += 2; } else { while (k < rest.length && rest[k]) { k++; } k += 1; }
    return id3Text(Uint8Array.of(enc, ...rest.subarray(Math.min(k, rest.length))));
}

function readId3v2(b: Uint8Array, out: Map<string, string>): void {
    if (b.length < 10 || b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33) { return; }
    const ver = b[3];
    const flags = b[5];
    const size = ((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f);
    let tag = b.subarray(10, Math.min(b.length, 10 + size));
    // 同期のための 0xFF 0x00 を戻す（2.3 までは全体に掛かる。2.4 は枠ごとだが、まれなので全体と同じに扱う）
    if (flags & 0x80) {
        const u: number[] = [];
        for (let i = 0; i < tag.length; i++) { u.push(tag[i]); if (tag[i] === 0xff && tag[i + 1] === 0) { i++; } }
        tag = Uint8Array.from(u);
    }
    let o = 0;
    if (flags & 0x40 && ver >= 3) {
        const ext = ver === 4 ? ((tag[0] & 0x7f) << 21) | ((tag[1] & 0x7f) << 14) | ((tag[2] & 0x7f) << 7) | (tag[3] & 0x7f) : ((tag[0] << 24) | (tag[1] << 16) | (tag[2] << 8) | tag[3]) + 4;
        o = ext;
    }
    const idLen = ver === 2 ? 3 : 4;
    const headLen = ver === 2 ? 6 : 10;
    while (o + headLen <= tag.length) {
        const id = latin1(tag.subarray(o, o + idLen));
        if (!/^[A-Z0-9]+$/.test(id)) { break; } // 余白（0 で埋めた所）に来た
        let n: number;
        if (ver === 2) { n = (tag[o + 3] << 16) | (tag[o + 4] << 8) | tag[o + 5]; }
        else if (ver === 4) { n = ((tag[o + 4] & 0x7f) << 21) | ((tag[o + 5] & 0x7f) << 14) | ((tag[o + 6] & 0x7f) << 7) | (tag[o + 7] & 0x7f); }
        else { n = ((tag[o + 4] << 24) | (tag[o + 5] << 16) | (tag[o + 6] << 8) | tag[o + 7]) >>> 0; }
        const body = tag.subarray(o + headLen, Math.min(tag.length, o + headLen + n));
        const key = ID3_FRAMES[id];
        if (key && !out.has(key)) {
            const v = clean(id === 'COMM' || id === 'COM' ? id3Comment(body) : id3Text(body));
            if (v) { out.set(key, v); }
        }
        o += headLen + n;
    }
}

function readId3v1(b: Uint8Array, out: Map<string, string>): void {
    if (b.length < 128) { return; }
    const t = b.subarray(b.length - 128);
    if (t[0] !== 0x54 || t[1] !== 0x41 || t[2] !== 0x47) { return; }
    const f = (a: number, n: number) => clean(latin1(t.subarray(a, a + n)));
    const set = (k: string, v: string) => { if (v && !out.has(k)) { out.set(k, v); } };
    set('title', f(3, 30));
    set('artist', f(33, 30));
    set('album', f(63, 30));
    set('year', f(93, 4));
    set('comment', f(97, t[125] === 0 && t[126] ? 28 : 30));
    if (t[125] === 0 && t[126]) { set('track', String(t[126])); }
}

function readWavInfo(b: Uint8Array, out: Map<string, string>): void {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const tag = (o: number) => latin1(b.subarray(o, o + 4));
    for (let o = 12; o + 8 <= b.length;) {
        const n = dv.getUint32(o + 4, true);
        if (tag(o) === 'LIST' && o + 12 <= b.length && tag(o + 8) === 'INFO') {
            const end = Math.min(b.length, o + 8 + n);
            for (let p = o + 12; p + 8 <= end;) {
                const m = dv.getUint32(p + 4, true);
                const key = INFO[tag(p)];
                if (key && !out.has(key)) {
                    const v = clean(utf8.decode(b.subarray(p + 8, Math.min(end, p + 8 + m))));
                    if (v) { out.set(key, v); }
                }
                p += 8 + m + (m & 1);
            }
        }
        o += 8 + n + (n & 1);
    }
}

function readFlac(b: Uint8Array, out: Map<string, string>): void {
    if (latin1(b.subarray(0, 4)) !== 'fLaC') { return; }
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    for (let o = 4; o + 4 <= b.length;) {
        const last = (b[o] & 0x80) !== 0;
        const type = b[o] & 0x7f;
        const n = (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];
        const body = o + 4;
        if (type === 4 && body + 8 <= b.length) {
            // Vorbis コメント（長さはリトルエンディアン）: 作った道具の名前・数・「KEY=値」の並び
            let p = body + 4 + dv.getUint32(body, true);
            const end = Math.min(b.length, body + n);
            if (p + 4 > end) { return; }
            const count = dv.getUint32(p, true);
            p += 4;
            for (let k = 0; k < count && p + 4 <= end; k++) {
                const m = dv.getUint32(p, true);
                const s = utf8.decode(b.subarray(p + 4, Math.min(end, p + 4 + m)));
                const eq = s.indexOf('=');
                const key = eq > 0 ? VORBIS[s.slice(0, eq).toUpperCase()] : undefined;
                if (key && !out.has(key)) { const v = clean(s.slice(eq + 1)); if (v) { out.set(key, v); } }
                p += 4 + m;
            }
            return;
        }
        if (last) { return; }
        o = body + n;
    }
}

/** タグを読む（決まった順に並べる）。読めない形・タグの無いファイルは空 */
export function readAudioTags(b: Uint8Array): AudioTag[] {
    const out = new Map<string, string>();
    try {
        readId3v2(b, out);
        readId3v1(b, out);
        if (latin1(b.subarray(0, 4)) === 'RIFF') { readWavInfo(b, out); }
        readFlac(b, out);
    } catch { /* 壊れたタグは、読めたところまで */ }
    return ORDER.filter((k) => out.has(k)).map((k) => ({ key: k, label: LABEL[k], value: out.get(k)! }));
}

export interface TagChange { key: string; label: string; before?: string; after?: string }

/** タグの違い（変えた・足した・消した） */
export function diffAudioTags(before: AudioTag[], after: AudioTag[]): TagChange[] {
    const a = new Map(before.map((t) => [t.key, t]));
    const b = new Map(after.map((t) => [t.key, t]));
    const out: TagChange[] = [];
    for (const k of ORDER) {
        const x = a.get(k)?.value;
        const y = b.get(k)?.value;
        if (x !== y) { out.push({ key: k, label: LABEL[k], before: x, after: y }); }
    }
    return out;
}
