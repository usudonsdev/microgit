import { test } from 'node:test';
import assert from 'node:assert/strict';
import { audioRegions, isAudioFile, parseWav, peaks, resample, wavDecoder, AUDIO_RATE } from '../../src/core/audio.ts';
import { diffAudioTags, readAudioTags } from '../../src/core/audiotags.ts';
import { makeSong, makeWav, seedSongDemo } from '../../src/demo/audio.ts';
import { MemoryCache, Session } from '../../src/core/engine.ts';

const near = (x: number, want: number, tol = 0.15) => assert.ok(Math.abs(x - want) <= tol, `${x} は ${want} に近くない`);
const song = (i: number) => parseWav(makeSong(i))!.samples;

test('音声のファイルを名前と型で見分ける', () => {
    assert.ok(isAudioFile('a.MP3', ''));
    assert.ok(isAudioFile('rec', 'audio/x-m4a'));
    assert.ok(isAudioFile('x.flac', 'application/octet-stream'));
    assert.ok(!isAudioFile('movie.mp4', 'video/mp4'));
});

test('WAV を読み、1 チャンネル・11,025 Hz にそろえる', () => {
    const tone = new Float32Array(22050).map((_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / 22050));
    const p = parseWav(makeWav(tone, 22050))!;
    assert.equal(p.channels, 1);
    near(p.duration, 1, 0.001);
    assert.equal(p.samples.length, AUDIO_RATE);
    assert.ok(Math.max(...p.samples) > 0.45);
    assert.equal(parseWav(new Uint8Array(40)), null);
    assert.equal(resample(new Float32Array([1, 2, 3]), 100, 100).length, 3);
});

test('音の区間: 足した・消した・音量だけ変えた、を秒で出す', () => {
    const [v0, v1, v2, v3] = [0, 1, 2, 3].map(song);
    const add = audioRegions(v0, v1);
    assert.equal(add.length, 1);
    assert.equal(add[0].state, 'added');
    near(add[0].after[0], 4); near(add[0].after[1], 6);
    near(add[0].before[0], 4); assert.equal(add[0].before[0], add[0].before[1]);

    const rm = audioRegions(v1, v2);
    assert.equal(rm.length, 1);
    assert.equal(rm[0].state, 'removed');
    near(rm[0].before[0], 10); near(rm[0].before[1], 12);

    const gain = audioRegions(v2, v3);
    assert.equal(gain.length, 1);
    assert.equal(gain[0].state, 'changed');
    near(gain[0].after[0], 9);
    near(gain[0].gainDb!, 6, 0.5);
});

test('音の区間: 同じ音・小さな雑音（書き出し直しの揺れ）では区間を出さない', () => {
    const v0 = song(0);
    assert.deepEqual(audioRegions(v0, v0), []);
    let seed = 1;
    const noisy = v0.map((x) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return x + ((seed / 0x7fffffff) - 0.5) * 0.004; });
    assert.deepEqual(audioRegions(v0, noisy), []);
});

test('音の区間: 違う音に差し替えた区間は「変えた」', () => {
    const v0 = song(0);
    const other = v0.slice();
    // 6〜8 秒を、別の高さの音（1 オクターブ上の和音）にする
    for (let i = 6 * AUDIO_RATE; i < 8 * AUDIO_RATE; i++) { other[i] = 0.2 * Math.sin((2 * Math.PI * 1760 * i) / AUDIO_RATE) + 0.1 * Math.sin((2 * Math.PI * 2217 * i) / AUDIO_RATE); }
    const r = audioRegions(v0, other);
    assert.equal(r.length, 1);
    assert.equal(r[0].state, 'changed');
    assert.equal(r[0].gainDb, undefined);
    near(r[0].before[0], 6); near(r[0].after[1], 8);
});

test('音の区間: 長い音で対応付けの表が大きすぎるときは粗くして並べる（位置は粗さの分だけずれてよい）', () => {
    const r = audioRegions(song(0), song(1), 1000);
    assert.equal(r.length, 1);
    assert.equal(r[0].state, 'added');
    near(r[0].after[0], 4, 0.6);
    near(r[0].after[1] - r[0].after[0], 2, 0.6);
});

test('波形: 列ごとの最小・最大', () => {
    const p = peaks(new Float32Array([0, 1, -1, 0.5]), 2);
    assert.deepEqual([...p], [0, 1, -1, 0.5]);
});

/** ID3v2 の枠を作る（試験用） */
function id3(ver: 3 | 4, frames: [string, Uint8Array][]): Uint8Array {
    const body: number[] = [];
    for (const [id, data] of frames) {
        const n = data.length;
        const size = ver === 4 ? [(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f] : [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
        body.push(...new TextEncoder().encode(id), ...size, 0, 0, ...data);
    }
    body.push(...new Array(20).fill(0)); // 余白
    const n = body.length;
    return Uint8Array.from([0x49, 0x44, 0x33, ver, 0, 0, (n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f, ...body]);
}
const utf16 = (s: string) => { const out = [0xff, 0xfe]; for (const c of s) { const k = c.charCodeAt(0); out.push(k & 0xff, k >> 8); } return out; };

test('タグ: ID3v2.3（UTF-16）・2.4（UTF-8）・ID3v1・WAV の INFO を読み、違いを出す', () => {
    const v3 = id3(3, [['TIT2', Uint8Array.from([1, ...utf16('よりみち')])], ['TPE1', Uint8Array.from([0, ...new TextEncoder().encode('Band')])],
        ['COMM', Uint8Array.from([0, 0x6a, 0x70, 0x6e, 0, ...new TextEncoder().encode('memo')])]]);
    assert.deepEqual(readAudioTags(v3).map((t) => [t.key, t.value]), [['title', 'よりみち'], ['artist', 'Band'], ['comment', 'memo']]);
    const v4 = id3(4, [['TIT2', Uint8Array.from([3, ...new TextEncoder().encode('寄り道 2')])], ['TDRC', Uint8Array.from([3, ...new TextEncoder().encode('2026')])]]);
    assert.deepEqual(readAudioTags(v4).map((t) => [t.key, t.value]), [['title', '寄り道 2'], ['year', '2026']]);
    const v1 = new Uint8Array(300);
    v1.set(new TextEncoder().encode('TAGOld title'), 300 - 128);
    assert.deepEqual(readAudioTags(v1).map((t) => t.value), ['Old title']);
    const wav = makeSong(2);
    assert.deepEqual(readAudioTags(wav).map((t) => [t.label, t.value]), [['曲名', 'よりみちのうた（短く）'], ['アーティスト', 'verEve の見本']]);
    assert.deepEqual(diffAudioTags(readAudioTags(makeSong(1)), readAudioTags(wav)), [{ key: 'title', label: '曲名', before: 'よりみちのうた', after: 'よりみちのうた（短く）' }]);
});

test('タグ: FLAC の Vorbis コメントを読む。長さの欄が壊れていても落ちない', () => {
    const enc = new TextEncoder();
    const vendor = enc.encode('x');
    const entries = ['TITLE=Song', 'ARTIST=Me'].map((s) => enc.encode(s));
    const body: number[] = [];
    const u32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
    body.push(...u32(vendor.length), ...vendor, ...u32(entries.length));
    for (const e of entries) { body.push(...u32(e.length), ...e); }
    const flac = Uint8Array.from([...enc.encode('fLaC'), 0x84, (body.length >> 16) & 0xff, (body.length >> 8) & 0xff, body.length & 0xff, ...body]);
    assert.deepEqual(readAudioTags(flac).map((t) => t.value), ['Song', 'Me']);
    // 大きすぎる長さ・途中で切れたファイル
    const broken = flac.slice(0, 20);
    broken[5] = 0xff;
    assert.deepEqual(readAudioTags(broken), []);
    const badId3 = id3(3, [['TIT2', Uint8Array.from([1, 0xff])]]);
    badId3[13] = 0x7f; // 枠の長さを大きくする
    assert.doesNotThrow(() => readAudioTags(badId3));
});

test('エンジン: 音声の見本の履歴で、版ごとの音の区間とタグの違いを出す', async () => {
    const d = seedSongDemo();
    const s = await Session.open(d.drive, new MemoryCache(), d.fileId);
    assert.ok(s.isAudio());
    await s.importRevisions();
    const order = Object.values(s.repo.commits).sort((a, b) => a.time.localeCompare(b.time)).map((c) => c.id);
    assert.equal(await s.audioDiff(order[0], undefined, wavDecoder), null, '最初の版は比べる相手が無い');
    const second = (await s.audioDiff(order[1], undefined, wavDecoder))!;
    assert.deepEqual(second.regions.map((r) => r.state), ['added']);
    assert.equal(second.tags.length, 0);
    const third = (await s.audioDiff(order[2], undefined, wavDecoder))!;
    assert.deepEqual(third.regions.map((r) => r.state), ['removed']);
    assert.deepEqual(third.tags.map((t) => t.label), ['曲名']);
    near(third.before.duration, 14, 0.01);
    near(third.after.duration, 12, 0.01);
    // 離れた 2 つの版も比べられる（最初と最後: 足して、消して、音量）
    const far = (await s.audioDiff(order[3], order[0], wavDecoder))!;
    assert.ok(far.regions.length >= 2);
});
