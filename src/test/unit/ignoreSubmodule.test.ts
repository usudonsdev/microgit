/**
 * 無視の対象の判定（ignorePolicy.ts）に、サブモジュールの中のパスが混ざっても、ほかのパスの判定が失われないことの単体テスト。
 * 読めないファイルがあっても、ほかのファイルの差の確認（workspaceDrift.ts）を続けることも確かめる。VS Code は使わない。
 */
import { strict as assert } from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, it } from 'node:test';
import { checkIgnoredPaths } from '../../ignorePolicy';
import { findWorkspaceDrift, WorkspaceHashCache } from '../../workspaceDrift';

const temp = (f: (dir: string) => void) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vereve-ign-')); try { f(d); } finally { fs.rmSync(d, { recursive: true, force: true }); } };

describe('サブモジュールと読めないファイル', () => {
    it('サブモジュールの中のパスが混ざっても、.env は無視の対象のまま。中の無視も判定する', () => temp((d) => {
        const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgSign=false', '-c', 'protocol.file.allow=always', ...a], { cwd, stdio: 'ignore' });
        const lib = path.join(d, 'lib');
        const main = path.join(d, 'main');
        for (const r of [lib, main]) { fs.mkdirSync(r); git(r, 'init', '-q'); }
        fs.writeFileSync(path.join(lib, '.gitignore'), 'node_modules/\n');
        git(lib, 'add', '-A'); git(lib, 'commit', '-qm', 'x');
        fs.writeFileSync(path.join(main, '.gitignore'), '.env\n');
        git(main, 'submodule', 'add', '-q', lib, 'sub');
        fs.mkdirSync(path.join(main, 'sub', 'node_modules'));
        const got = checkIgnoredPaths(main, ['.env', 'a.txt', 'sub/node_modules/q.js', 'sub/ok.js']);
        assert.deepEqual([...got!].sort(), ['.env', 'sub/node_modules/q.js']);
        assert.equal(checkIgnoredPaths(d, ['a']), undefined, 'Git のフォルダでなければ判定できない');
    }));
    it('1 つ読めなくても、ほかの差は見つける', () => temp((d) => {
        fs.writeFileSync(path.join(d, 'a.txt'), 'new');
        fs.writeFileSync(path.join(d, 'locked.bin'), 'x');
        class Cache extends WorkspaceHashCache {
            blobOf(abs: string): string | undefined { if (abs.endsWith('locked.bin')) { throw new Error('EBUSY'); } return super.blobOf(abs); }
        }
        const old = { mode: '100644', blob: '0'.repeat(40) };
        const bad: string[] = [];
        const drift = findWorkspaceDrift({ workspaceRoot: d, recorded: new Map([['a.txt', old], ['locked.bin', old]]), cache: new Cache(), onUnreadable: (r) => bad.push(r) });
        assert.deepEqual(drift, [{ rel: 'a.txt', kind: 'modified' }]);
        assert.deepEqual(bad, ['locked.bin']);
    }));
});
