import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collapse, diffLines, splitLines } from '../../src/core/diff.js';
import { decodeText } from '../../src/core/text.js';

function apply(ops: { t: string; line: string }[]) {
    return { a: ops.filter((o) => o.t !== '+').map((o) => o.line), b: ops.filter((o) => o.t !== '-').map((o) => o.line) };
}

test('行の違い: 元と新しい方が再現でき、変わった行が最小になる', () => {
    const cases: [string[], string[]][] = [
        [[], []], [['a'], []], [[], ['a']], [['a', 'b', 'c'], ['a', 'x', 'c']],
        [['a', 'b', 'c', 'd'], ['b', 'c', 'd', 'e']], ['abcabba'.split(''), 'cbabac'.split('')],
    ];
    for (const [a, b] of cases) {
        const ops = diffLines(a, b)!;
        assert.deepEqual(apply(ops), { a, b });
    }
    const ops = diffLines('abcabba'.split(''), 'cbabac'.split(''))!;
    assert.equal(ops.filter((o) => o.t !== '=').length, 5, 'Myers の例の最小の編集数');
});

test('乱数の列でも元に戻る', () => {
    let s = 1;
    const r = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s % 5; };
    for (let i = 0; i < 50; i++) {
        const a = Array.from({ length: r() * 7 }, () => String(r()));
        const b = Array.from({ length: r() * 7 }, () => String(r()));
        assert.deepEqual(apply(diffLines(a, b)!), { a, b });
    }
});

test('違いが上限を超えたら null', () => {
    const a = Array.from({ length: 100 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 100 }, (_, i) => `b${i}`);
    assert.equal(diffLines(a, b, { maxEdits: 50 }), null);
});

test('まとめ: 変わった行の前後だけ残す', () => {
    const a = Array.from({ length: 20 }, (_, i) => `l${i}`);
    const b = a.slice(); b[10] = 'X';
    const h = collapse(diffLines(a, b)!, 2);
    assert.deepEqual(h.map((x) => x.t), ['skip', '=', '=', '-', '+', '=', '=', 'skip']);
});

test('改行コードと文字コードの見分け', () => {
    assert.deepEqual(splitLines('a\r\nb\nc\rd\n'), ['a', 'b', 'c', 'd']);
    assert.equal(decodeText(new TextEncoder().encode('日本語'))?.encoding, 'utf-8');
    const sjis = new Uint8Array([0x93, 0xfa, 0x96, 0x7b]); // 「日本」
    assert.deepEqual(decodeText(sjis), { text: '日本', encoding: 'shift_jis' });
    assert.equal(decodeText(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00])), null);
});
