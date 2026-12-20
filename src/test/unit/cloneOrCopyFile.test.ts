/**
 * cloneOrCopyFile（overlay.ts）が、クローンでも通常の複写でも「ふつうの複写」と同じ結果になることを確かめる単体テスト。VS Code を使わない。
 * 観点：中身が同じ／複写の後に片方を書き換えても、もう片方は変わらない（クローンは書き込み時コピーで独立する）／
 * 既存のファイルを上書きできる／実行権が残る。
 * クローンが使われるのは Linux の btrfs・XFS（reflink）などだけ。ext4・tmpfs・macOS・Windows では通常の複写になる。
 * どちらの経路でも、このテストの観点は同じに成り立たなければならない。CI（ubuntu、ext4）が通るのは通常の複写の経路だけで、
 * クローンの経路は 2026-12-15 にループデバイスの btrfs で手で確かめた（docs/translayfs-evaluation.md §6.1 の 4）。
 * 実行は node scripts/run-unit-tests.mjs（先に npm run compile が要る）。
 */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, test } from 'node:test';
import { cloneOrCopyFile } from '../../overlay';

function tmp(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'vereve-clone-'));
}

describe('cloneOrCopyFile は、ふつうの複写と同じ結果になる', () => {
    test('中身が同じになる（大きめのファイルも）', () => {
        const d = tmp();
        const src = path.join(d, 'a.bin');
        const buf = Buffer.alloc(3 * 1024 * 1024 + 123);
        for (let i = 0; i < buf.length; i++) { buf[i] = (i * 31 + 7) & 0xff; }
        fs.writeFileSync(src, buf);
        cloneOrCopyFile(src, path.join(d, 'b.bin'));
        assert.ok(fs.readFileSync(path.join(d, 'b.bin')).equals(buf));
    });

    test('複写の後に元を書き換えても、写しは変わらない（逆も同じ）', () => {
        const d = tmp();
        const src = path.join(d, 'src.txt');
        const dest = path.join(d, 'dest.txt');
        fs.writeFileSync(src, 'original');
        cloneOrCopyFile(src, dest);
        fs.writeFileSync(src, 'changed-src');
        assert.strictEqual(fs.readFileSync(dest, 'utf8'), 'original');
        fs.appendFileSync(dest, '+dest');
        assert.strictEqual(fs.readFileSync(src, 'utf8'), 'changed-src');
        assert.strictEqual(fs.readFileSync(dest, 'utf8'), 'original+dest');
    });

    test('既存のファイルを上書きする', () => {
        const d = tmp();
        fs.writeFileSync(path.join(d, 'src'), 'new');
        fs.writeFileSync(path.join(d, 'dest'), 'old-and-longer');
        cloneOrCopyFile(path.join(d, 'src'), path.join(d, 'dest'));
        assert.strictEqual(fs.readFileSync(path.join(d, 'dest'), 'utf8'), 'new');
    });

    test('実行権が残る（Windows 以外）', { skip: process.platform === 'win32' }, () => {
        const d = tmp();
        const src = path.join(d, 'run.sh');
        fs.writeFileSync(src, '#!/bin/sh\n');
        fs.chmodSync(src, 0o755);
        cloneOrCopyFile(src, path.join(d, 'run2.sh'));
        assert.strictEqual(fs.statSync(path.join(d, 'run2.sh')).mode & 0o777, 0o755);
    });

    test('空のファイルも写せる', () => {
        const d = tmp();
        fs.writeFileSync(path.join(d, 'empty'), '');
        cloneOrCopyFile(path.join(d, 'empty'), path.join(d, 'empty2'));
        assert.strictEqual(fs.statSync(path.join(d, 'empty2')).size, 0);
    });
});
