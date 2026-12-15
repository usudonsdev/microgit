import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalJson, isPortablePath, isSafeRelPath, recordFileName, RECORD_DUP_RE, RECORD_NAME_RE, validateManifest, validateRecord } from '../../src/core/model.js';

const H = 'a'.repeat(64);
const D = 'b'.repeat(32);
const good = () => ({ format: 1, type: 'vereve.snapshot', device: D, author: 'A', seq: 1, parent: null, time: '2026-12-15T00:00:00.000Z', reason: 'save', changes: [{ op: 'put', path: 'a/b.txt', file: H, size: 1, mtime: 2 }] });

test('正規の JSON はキーの順に依らない', () => {
    assert.equal(canonicalJson({ b: 1, a: [1, { d: 'x', c: null }] }), '{"a":[1,{"c":null,"d":"x"}],"b":1}');
    assert.equal(canonicalJson({ a: 1, b: undefined }), '{"a":1}');
    assert.throws(() => canonicalJson({ a: NaN }));
});

test('記録の検査: 正しい形は通り、危ないパスや知らない形式は落ちる', () => {
    assert.equal(validateRecord(good()), null);
    for (const bad of ['../x', '/abs', 'a//b', 'a\\b', 'a/./b', '', 'a\u0001b']) {
        const r = good(); r.changes[0].path = bad;
        assert.notEqual(validateRecord(r), null, bad);
    }
    const f = good(); f.format = 2; assert.match(validateRecord(f) ?? '', /対応していない/);
    const p = good() as Record<string, unknown>; p.parent = 'xyz'; assert.notEqual(validateRecord(p), null);
    const s = good(); s.seq = 0; assert.notEqual(validateRecord(s), null);
    assert.ok(isSafeRelPath('日本語/ファイル (1).docx'));
});

test('目録の検査: 大きさの合計が合わなければ落ちる', () => {
    assert.equal(validateManifest({ format: 1, type: 'vereve.file', size: 3, chunker: 'x', chunks: [[H, 1], [H, 2]] }), null);
    assert.notEqual(validateManifest({ format: 1, type: 'vereve.file', size: 4, chunker: 'x', chunks: [[H, 1], [H, 2]] }), null);
});

test('記録のファイル名と、Drive の競合コピーの名前', () => {
    const n = recordFileName(12, H);
    assert.equal(n, `00000012-${H}.json`);
    assert.ok(RECORD_NAME_RE.test(n));
    assert.ok(RECORD_DUP_RE.test(`00000012-${H} (1).json`));
    assert.ok(!RECORD_NAME_RE.test(`00000012-${H} (1).json`));
    assert.ok(!RECORD_NAME_RE.test('.tmp-abc.part'));
});

test('記録のパス: 履歴のフォルダ・既定の除外に当たる名前は拒む。Windows で作れない名前は別の検査（復元のときだけ）', () => {
    for (const bad of ['.microgit-history/team.json', '.MICROGIT-HISTORY/log/x', 'a/.microgit-history/x', '~$報告書.docx', 'a/.~lock.x.odt#', 'a/x.crswap', 'Thumbs.db', 'a\u007fb']) {
        assert.equal(isSafeRelPath(bad), false, bad);
        const r = good(); r.changes[0].path = bad;
        assert.notEqual(validateRecord(r), null, bad);
    }
    // Windows で作れない名前でも、Mac や Linux の人は正しく作れるので、記録は取り込む（鎖を切らない）
    for (const ok of ['CON.txt', 'a?.txt', 'end.', 'x/aux']) {
        assert.equal(isSafeRelPath(ok), true, ok);
        assert.equal(isPortablePath(ok), false, ok);
    }
    for (const ok of ['console.txt', 'COM10.txt', '報告書 (1).docx', 'a/b.c/d']) { assert.equal(isPortablePath(ok), true, ok); }
});
