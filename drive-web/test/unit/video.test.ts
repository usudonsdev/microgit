import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockAverage, diffVideo, FRAME_DIM, frameDist, hopFor, isVideoFile, MAX_FRAMES, sampleFrames, THUMB_H, THUMB_W, videoRegions,
    type OpenedVideo, type VideoOpener } from '../../src/core/video.ts';
import { audioRegions, type Pcm } from '../../src/core/audio.ts';
import { MemoryCache, Session } from '../../src/core/engine.ts';
import { seedVideoDemo, videoDemoEdit } from '../../src/demo/video.ts';
import { alignSeqs, timeRegions } from '../../src/core/timealign.ts';

const near = (x: number, want: number, tol = 0.3) => assert.ok(Math.abs(x - want) <= tol, `${x} は ${want} に近くない`);

/**
 * 作り物の動画: 場面（k = 絵の種類、from = 場面の中のどこから使うか）を並べたもの。
 * 絵は場面ごとに色と模様が違い、場面の中ではゆっくり動く。noise は書き出し直しの揺れ（画素ごと ±noise）。
 */
interface Fake { scenes: { k: number; from: number; len: number }[]; noise?: number; seed?: number; audio?: boolean }
const enc = (f: Fake) => new TextEncoder().encode(JSON.stringify(f));
const dec = (b: Uint8Array): Fake => JSON.parse(new TextDecoder().decode(b));

function picture(k: number, t: number, noise: number, rnd: () => number): Uint8Array {
    const out = new Uint8Array(FRAME_DIM);
    for (let y = 0; y < THUMB_H; y++) {
        for (let x = 0; x < THUMB_W; x++) {
            for (let c = 0; c < 3; c++) {
                const base = 128 + 100 * Math.sin(k * 1.7 + c * 2.1 + x * (0.3 + 0.1 * k) + y * (0.5 - 0.07 * k) + t * 0.4);
                out[(y * THUMB_W + x) * 3 + c] = Math.max(0, Math.min(255, Math.round(base + (rnd() * 2 - 1) * noise)));
            }
        }
    }
    return out;
}

const fakeOpener: VideoOpener = async (bytes) => {
    const f = dec(bytes);
    let s = f.seed ?? 1;
    const rnd = () => { s = (s * 1103515245 + 12345) >>> 0; return s / 2 ** 32; };
    const duration = f.scenes.reduce((n, x) => n + x.len, 0);
    const at = (t: number) => {
        let o = 0;
        for (const sc of f.scenes) { if (t < o + sc.len || sc === f.scenes[f.scenes.length - 1]) { return { sc, local: t - o }; } o += sc.len; }
        throw new Error('no scene');
    };
    const v: OpenedVideo = {
        duration, width: 1280, height: 720,
        async frame(t) { const { sc, local } = at(t); return picture(sc.k, sc.from + local, f.noise ?? 0, rnd); },
        async thumb(t) { const { sc } = at(t); return `data:thumb/${sc.k}@${t.toFixed(2)}`; },
        close() { /* 何も持たない */ },
    };
    return v;
};

/** 作り物の音: 場面ごとに高さの違う音（440 Hz × (1 + k/4)） */
const fakeAudio = async (bytes: Uint8Array): Promise<Pcm> => {
    const f = dec(bytes);
    if (!f.audio) { throw new Error('音の無い動画'); }
    const rate = 11025;
    const parts = f.scenes.map((sc) => {
        const n = Math.round(sc.len * rate);
        const hz = 440 * (1 + sc.k / 4);
        return Float32Array.from({ length: n }, (_, i) => 0.4 * Math.sin((2 * Math.PI * hz * (i + sc.from * rate)) / rate));
    });
    const samples = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { samples.set(p, o); o += p.length; }
    return { samples, channels: 1, duration: samples.length / rate };
};

const A = { k: 0, from: 0, len: 3 };
const B = { k: 1, from: 0, len: 3 };
const C = { k: 2, from: 0, len: 3 };
const D = { k: 3, from: 0, len: 3 };
const E = { k: 4, from: 0, len: 3 };

async function regions(a: Fake, b: Fake) {
    return (await diffVideo(enc(a), enc(b), 'video/mp4', fakeOpener)).regions;
}

test('動画のファイルを名前と型で見分ける', () => {
    assert.ok(isVideoFile('a.MP4', ''));
    assert.ok(isVideoFile('clip', 'video/quicktime'));
    assert.ok(isVideoFile('x.webm', 'application/octet-stream'));
    assert.ok(!isVideoFile('song.mp3', 'audio/mpeg'));
});

test('コマの間隔: 短い動画は 0.25 秒、長い動画はコマの数が上限に収まるよう広げる', () => {
    assert.equal(hopFor(10, 12), 0.25);
    near(hopFor(600, 300), 1, 1e-9);
    assert.ok(3600 / hopFor(3600, 10) <= MAX_FRAMES);
});

test('場面の区間: 挟んだ・差し替えた・頭を切った、を秒で出す', async () => {
    const add = await regions({ scenes: [A, B, C] }, { scenes: [A, D, B, C] });
    assert.deepEqual(add.map((r) => r.state), ['added']);
    near(add[0].after[0], 3); near(add[0].after[1], 6);
    assert.equal(add[0].before[0], add[0].before[1]);

    const rep = await regions({ scenes: [A, D, B, C] }, { scenes: [A, D, E, C] });
    assert.deepEqual(rep.map((r) => r.state), ['changed']);
    near(rep[0].before[0], 6); near(rep[0].before[1], 9);
    near(rep[0].after[0], 6); near(rep[0].after[1], 9);

    const cut = await regions({ scenes: [A, D, E, C] }, { scenes: [{ k: 0, from: 1, len: 2 }, D, E, C] });
    assert.deepEqual(cut.map((r) => r.state), ['removed']);
    near(cut[0].before[0], 0); near(cut[0].before[1], 1);

    const rm = await regions({ scenes: [A, B, C] }, { scenes: [A, C] });
    assert.deepEqual(rm.map((r) => r.state), ['removed']);
    near(rm[0].before[0], 3); near(rm[0].before[1], 6);
});

test('書き出し直しの揺れ（画素ごと ±8）は同じとみなす', async () => {
    assert.deepEqual(await regions({ scenes: [A, B, C] }, { scenes: [A, B, C], noise: 8, seed: 99 }), []);
});

test('見本の絵は、区間の真ん中のコマで作る（長さ 0 の側は作らない）', async () => {
    const d = await diffVideo(enc({ scenes: [A, B, C] }), enc({ scenes: [A, D, B, C] }), 'video/mp4', fakeOpener);
    assert.equal(d.regions[0].beforeThumb, undefined);
    assert.match(d.regions[0].afterThumb!, /^data:thumb\/3@4\.5/);
    assert.equal(d.before.width, 1280);
    assert.equal(d.hop, 0.25);
});

test('再生しながら拾ったコマは、前後のコマを時刻の比で混ぜて使い、間が開いた所だけシークする', async () => {
    const v = await fakeOpener(enc({ scenes: [A, B] }), '');
    let seeks = 0;
    const frame = v.frame.bind(v);
    v.frame = async (t) => { seeks++; return frame(t); };
    // 0.1 秒おきにコマが来るが、2〜3 秒の間は来ない（再生が詰まった）
    let scanned = 0;
    v.scan = async (onFrame) => {
        scanned++;
        for (let t = 0; t <= 6; t += 0.1) { if (t < 2 || t > 3) { onFrame(t, await frame(t)); } }
        return true;
    };
    v.scanSeconds = -1; // 作り物のシークは一瞬なので、再生しながら拾う道を通すため
    const exact = await sampleFrames(await fakeOpener(enc({ scenes: [A, B] }), ''), 0.25);
    const got = await sampleFrames(v, 0.25);
    assert.equal(got.n, exact.n);
    assert.equal(scanned, 1);
    assert.ok(seeks >= 7 && seeks <= 10, `シークは重さを測る 4 回と、間の開いた所だけ（${seeks} 回）`);
    let worst = 0;
    for (let i = 0; i < got.n; i++) { if (Math.abs((i + 0.5) * 0.25 - 3) > 0.2) { worst = Math.max(worst, frameDist(got, i, exact, i)); } }
    assert.ok(worst < 3, `混ぜたコマは狙った時刻のコマに近い（最大 ${worst.toFixed(2)}）`);
    // シークが軽い（見込みの再生の時間より速い）なら、再生しない
    v.scanSeconds = 60;
    await sampleFrames(v, 0.25);
    assert.equal(scanned, 1, 'シークだけで取る');
});

test('長い動画は粗くしてから並べても、同じ区間を出す', async () => {
    const vs = await Promise.all([{ scenes: [A, B, C, B, A] }, { scenes: [A, B, D, C, B, A] }].map((f) => fakeOpener(enc(f), '')));
    const hop = hopFor(vs[0].duration, vs[1].duration);
    const [fa, fb] = await Promise.all(vs.map((v) => sampleFrames(v, hop)));
    const fine = videoRegions(fa, fb);
    const coarse = videoRegions(fa, fb, 50); // 表の大きさの上限を小さくして、粗くする道を通す
    assert.deepEqual(fine.map((r) => r.state), ['added']);
    assert.deepEqual(coarse.map((r) => r.state), ['added']);
    near(coarse[0].after[0], fine[0].after[0], 1);
});

test('音の入った動画は、音の区間も出す。片方だけに音があれば、その側を出す', async () => {
    const d = await diffVideo(enc({ scenes: [A, B, C], audio: true }), enc({ scenes: [A, D, B, C], audio: true }), 'video/mp4', fakeOpener, fakeAudio);
    assert.deepEqual(d.audio!.map((r) => r.state), ['added']);
    near(d.audio![0].after[0], 3);
    const only = await diffVideo(enc({ scenes: [A, B, C], audio: true }), enc({ scenes: [A, B, C] }), 'video/mp4', fakeOpener, fakeAudio);
    assert.equal(only.audio, undefined);
    assert.equal(only.audioOnly, 'before');
    const none = await diffVideo(enc({ scenes: [A] }), enc({ scenes: [B] }), 'video/mp4', fakeOpener, fakeAudio);
    assert.equal(none.audio, undefined);
    assert.equal(none.audioOnly, undefined);
});

test('ます目の平均で 16 × 9 に縮める', () => {
    const w = 64;
    const h = 36;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) { for (let x = 0; x < w; x++) { const o = (y * w + x) * 4; rgba[o] = x < w / 2 ? 255 : 0; rgba[o + 1] = (x + y) % 2 ? 200 : 100; rgba[o + 2] = 7; rgba[o + 3] = 255; } }
    const out = blockAverage(rgba, w, h);
    assert.equal(out.length, FRAME_DIM);
    assert.equal(out[0], 255);
    assert.equal(out[(THUMB_W - 1) * 3], 0);
    assert.equal(out[1], 150); // 市松は平均で真ん中に
    assert.equal(out[2], 7);
    // 縦横の比が違っても 16 × 9 になる
    assert.equal(blockAverage(new Uint8ClampedArray(10 * 10 * 4), 10, 10).length, FRAME_DIM);
});

test('時間の対応付け（共有部品）: 同じ列は区間なし、音声の区間と同じ形を返す', () => {
    const seq = { n: 8, hop: 0.5, v: [1, 2, 3, 4, 5, 6, 7, 8] };
    type S = typeof seq;
    const m = {
        dist: (a: S, i: number, b: S, j: number) => Math.abs(a.v[i] - b.v[j]) * 10, same: 1, gap: 9,
        slice: (f: S, from: number, to: number) => ({ n: to - from, hop: f.hop, v: f.v.slice(from, to) }),
        coarsen: (f: S) => f,
    };
    assert.deepEqual(timeRegions(alignSeqs(seq, seq, m, 1e6), 0.5, 0.25, 0.5), []);
    const ins = { n: 10, hop: 0.5, v: [1, 2, 3, 100, 101, 4, 5, 6, 7, 8] };
    const r = timeRegions(alignSeqs(seq, ins, m, 1e6), 0.5, 0.25, 0.5);
    assert.equal(r.length, 1);
    assert.equal(r[0].state, 'added');
    assert.deepEqual(r[0].after, [1.5, 2.5]);
    // 音声の区間は今も同じ答え（共有部品に移す前と同じ）
    assert.deepEqual(audioRegions(new Float32Array(11025), new Float32Array(11025)), []);
});

test('エンジン: 動画の見本の履歴で、版ごとの場面の区間を出す（作り物の開く口）', async () => {
    const clips = [
        enc({ scenes: [A, B, C] }), enc({ scenes: [A, D, B, C] }), enc({ scenes: [A, D, E, C] }), enc({ scenes: [{ k: 0, from: 1, len: 2 }, D, E, C] }),
    ];
    const d = seedVideoDemo(clips);
    const s = await Session.open(d.drive, new MemoryCache(), d.fileId);
    assert.ok(s.isVideo());
    assert.ok(!s.isAudio());
    await s.importRevisions();
    const order = Object.values(s.repo.commits).sort((a, b) => a.time.localeCompare(b.time)).map((c) => c.id);
    assert.equal(order.length, 4);
    assert.equal(await s.videoDiff(order[0], undefined, fakeOpener), null, '最初の版は比べる相手が無い');
    const states = [];
    for (let i = 1; i < 4; i++) { states.push((await s.videoDiff(order[i], undefined, fakeOpener))!.regions.map((r) => r.state)); }
    assert.deepEqual(states, [['added'], ['changed'], ['removed']]);
    let calls = 0;
    await s.videoDiff(order[3], order[0], fakeOpener, undefined, () => { calls++; });
    assert.ok(calls > 0, '進み具合を知らせる');
    calls = 0;
    await s.videoDiff(order[3], order[0], fakeOpener, undefined, () => { calls++; });
    assert.equal(calls, 0, '2 回目は覚えた結果を返す');
    assert.equal(videoDemoEdit(clips)(5), clips[1]);
});
