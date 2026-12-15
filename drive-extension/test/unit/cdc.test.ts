import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Chunker, chunkAll, DEFAULT_CHUNKER } from '../../src/core/cdc.js';
import { pseudoRandom } from './helpers.js';

const P = DEFAULT_CHUNKER;
const concat = (parts: Uint8Array[]) => { const n = parts.reduce((a, p) => a + p.length, 0); const o = new Uint8Array(n); let off = 0; for (const p of parts) { o.set(p, off); off += p.length; } return o; };

test('切れ目は渡し方（一度か少しずつか）に左右されない', () => {
    const data = pseudoRandom(3 * 1024 * 1024 + 123, 7);
    const whole = chunkAll(data).map((c) => c.length);
    for (const step of [1000, 65536, 777_777]) {
        const c = new Chunker();
        const parts: Uint8Array[] = [];
        for (let i = 0; i < data.length; i += step) { parts.push(...c.push(data.subarray(i, i + step))); }
        parts.push(...c.flush());
        assert.deepEqual(parts.map((p) => p.length), whole, `step=${step}`);
        assert.deepEqual(concat(parts), data);
    }
});

test('チャンクの大きさは最小〜最大に収まる（最後の 1 つだけ最小より小さくてよい）', () => {
    const data = pseudoRandom(8 * 1024 * 1024, 3);
    const parts = chunkAll(data);
    parts.forEach((p, i) => {
        assert.ok(p.length <= P.max, `max ${p.length}`);
        if (i < parts.length - 1) { assert.ok(p.length >= P.min, `min ${p.length}`); }
    });
    const avg = data.length / parts.length;
    assert.ok(avg > P.min && avg < P.max, `avg ${avg}`);
});

test('途中に 1 バイト足しても、ほとんどのチャンクは同じまま（内容で切る意味）', async () => {
    const a = pseudoRandom(4 * 1024 * 1024, 11);
    const b = new Uint8Array(a.length + 1);
    b.set(a.subarray(0, 2_000_000)); b[2_000_000] = 42; b.set(a.subarray(2_000_000), 2_000_001);
    const key = (u: Uint8Array) => Buffer.from(u).toString('base64');
    const sa = new Set(chunkAll(a).map(key));
    const cb = chunkAll(b);
    const same = cb.filter((c) => sa.has(key(c))).length;
    assert.ok(same >= cb.length - 3, `same ${same}/${cb.length}`);
});

test('空・最小以下・同じバイトの連続（切れ目が見つからない）', () => {
    assert.deepEqual(chunkAll(new Uint8Array(0)), []);
    assert.deepEqual(chunkAll(new Uint8Array(10)).map((c) => c.length), [10]);
    const zeros = chunkAll(new Uint8Array(P.max * 2 + 5));
    assert.deepEqual(zeros.map((c) => c.length), [P.max, P.max, 5]);
});

test('大きさの指定が正しくなければ例外', () => {
    assert.throws(() => new Chunker({ min: 10, avg: 5, max: 20 }));
});
