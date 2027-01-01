/**
 * 隠しリポジトリ（shadow）の実体の置き場（shadowStore.ts の parentGitCommonDir・bareGitDirPath）を確かめる単体テスト。
 * 観点：親の .git がファイル（gitfile）のとき、つまり git worktree の作業ツリーとサブモジュールでも、
 * `git rev-parse --git-common-dir` と同じ場所に bare を作り、記録・親への共有（refs/microgit/*）・取り込みまで動くこと。
 * 以前は <root>/.git/microgit/ と決め打ちしていて、.git がファイルだと mkdir が ENOTDIR で落ち、保存のたびに失敗していた
 * （docs/design-policy.md §2.6）。ふつうのリポジトリでは前と同じ <root>/.git/microgit/repos のままであることも確かめる。
 * 実行は node scripts/run-unit-tests.mjs（先に npm run compile が要る。git の実行ファイルが要る）。
 */
import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, test } from 'node:test';
import { GitRunner, recordMicroCommitViaGitCli } from '../../microCommit';
import {
    bareGitDirPath,
    ensureShadowRepoForBranch,
    importFromParentRefs,
    parentGitCommonDir,
    parentMicroRefPrefix,
    publishToParentRefs,
    shadowWorkTreePath,
} from '../../shadowStore';

/** 作者と日時を固定した環境（一時リポジトリでコミットできるように） */
const ENV = {
    ...process.env,
    GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b',
    GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
};

/** cwd で git を呼び、出力を trim して返す。失敗は例外のまま */
function git(cwd: string, args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }).trim();
}

/** 記録に使う Git の起動の組（拡張機能の Git の CLI による記録と同じ関数に渡す） */
const runner: GitRunner = {
    run: (cwd, args, o) => execFileSync('git', args, { cwd, encoding: 'utf8', env: o?.env ?? ENV, stdio: ['pipe', 'pipe', 'pipe'] }).toString(),
    tryRun: (cwd, args) => {
        try { return execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV, stdio: ['pipe', 'pipe', 'pipe'] }).toString(); } catch { return undefined; }
    },
};

/** 一時フォルダの中に、コミットが 1 つあるリポジトリを作って返す（作業ツリーのパス）。tmp の実パスにそろえる（macOS の /var → /private/var） */
function makeRepo(parent: string, name: string): string {
    const dir = path.join(parent, name);
    fs.mkdirSync(dir, { recursive: true });
    git(dir, ['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(dir, 'README'), name);
    git(dir, ['add', 'README']);
    git(dir, ['commit', '-qm', 'init']);
    return dir;
}

/** `git rev-parse --git-common-dir` の答え（絶対パス・実パス） */
function commonDirViaGit(root: string): string {
    return fs.realpathSync(path.resolve(root, git(root, ['rev-parse', '--git-common-dir'])));
}

/**
 * root（親の作業ツリー）の branch で、shadow を作り、1 回記録し、親へ共有し、取り込む。
 * bare が Git の共通のディレクトリの下にあること、共有した ref が親から見えることを確かめる。記録したコミットを返す
 */
async function recordAndPublish(root: string, branch: string): Promise<string> {
    const expectedCommon = commonDirViaGit(root);
    assert.strictEqual(fs.realpathSync(parentGitCommonDir(root)), expectedCommon, 'git rev-parse --git-common-dir と同じ場所');

    const shadow = ensureShadowRepoForBranch(root, branch);
    const bare = bareGitDirPath(root, branch);
    assert.ok(fs.statSync(bare).isDirectory(), 'bare ができている');
    assert.strictEqual(path.dirname(fs.realpathSync(bare)), path.join(expectedCommon, 'microgit', 'repos'), 'bare は共通のディレクトリの microgit/repos の下');
    assert.strictEqual(shadow, shadowWorkTreePath(root));

    // 保存 1 回の記録（拡張機能は保存したファイルを shadow の作業ツリーに写してから記録する）
    fs.writeFileSync(path.join(shadow, 'a.txt'), 'hello\n');
    const out = recordMicroCommitViaGitCli(runner, {
        shadowRepoPath: shadow,
        relativeFilePath: 'a.txt',
        currentTag: 'mb-1',
        message: () => 'micro: saved a.txt',
        commitEnv: ENV,
    });
    assert.strictEqual(out.kind, 'created', '記録できた');
    if (out.kind !== 'created') { throw new Error('記録できなかった'); }
    const tip = git(root, ['--git-dir', bare, 'rev-parse', 'refs/heads/micro-history']);
    assert.strictEqual(tip, out.commit);

    // 親へ共有する。refs/microgit/<ブランチ>/micro-history が、親の作業ツリーから見える
    const errors: string[] = [];
    await publishToParentRefs(root, branch, (m, l) => { if (l === 'ERROR') { errors.push(m); } });
    assert.deepStrictEqual(errors, []);
    const prefix = parentMicroRefPrefix(branch);
    assert.strictEqual(git(root, ['rev-parse', `${prefix}/micro-history`]), tip, '共有した ref が親から見える');

    // 取り込み（同じ先端なので up-to-date）
    assert.strictEqual(importFromParentRefs(root, branch).outcome, 'up-to-date');
    return tip;
}

describe('shadow の実体の置き場（.git がファイルでも動く）', () => {
    test('ふつうのリポジトリでは、前と同じ <root>/.git/microgit/repos', async () => {
        const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'microgit-loc-')));
        try {
            const root = makeRepo(tmp, 'plain');
            assert.strictEqual(bareGitDirPath(root, 'main'), path.join(root, '.git', 'microgit', 'repos', 'main.git'));
            await recordAndPublish(root, 'main');
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('git worktree の作業ツリー：共通のディレクトリに置き、worktree を消しても履歴が残る', async () => {
        const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'microgit-loc-')));
        try {
            const main = makeRepo(tmp, 'main');
            const wt = path.join(tmp, 'wt');
            git(main, ['worktree', 'add', '-q', '-b', 'feat', wt]);
            assert.ok(fs.statSync(path.join(wt, '.git')).isFile(), 'worktree の .git はファイル');

            const tip = await recordAndPublish(wt, 'feat');
            // 作業ツリーごとの gitdir（<共通>/worktrees/wt）ではなく、共通のディレクトリ（main/.git）の下
            assert.strictEqual(fs.realpathSync(bareGitDirPath(wt, 'feat')), path.join(main, '.git', 'microgit', 'repos', 'feat.git'));
            // 本体の作業ツリーからも、同じブランチの履歴の実体と共有した ref が見える
            assert.strictEqual(fs.realpathSync(bareGitDirPath(main, 'feat')), fs.realpathSync(bareGitDirPath(wt, 'feat')));
            assert.strictEqual(git(main, ['rev-parse', `${parentMicroRefPrefix('feat')}/micro-history`]), tip);

            // worktree を消しても（作業ツリーごとの gitdir は消える）、履歴の実体は残る。
            // bare の core.worktree は消えた作業ツリーを指したままなので、本体でそのブランチを開いたとき（ensure）に指し直す
            git(main, ['worktree', 'remove', '--force', wt]);
            git(main, ['checkout', '-q', 'feat']);
            const shadowMain = ensureShadowRepoForBranch(main, 'feat');
            const bareMain = bareGitDirPath(main, 'feat');
            assert.strictEqual(git(main, ['--git-dir', bareMain, 'rev-parse', 'refs/heads/micro-history']), tip);
            assert.strictEqual(fs.realpathSync(git(main, ['--git-dir', bareMain, 'config', 'core.worktree'])), fs.realpathSync(shadowMain));
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('同じブランチの実体を別の作業ツリーが指し直したら、次の準備でこちらへ指し直す', () => {
        const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'microgit-loc-')));
        try {
            const main = makeRepo(tmp, 'main');
            const wt = path.join(tmp, 'wt');
            git(main, ['worktree', 'add', '-q', '-b', 'feat', wt]);
            const shadowWt = ensureShadowRepoForBranch(wt, 'feat');
            const bare = bareGitDirPath(wt, 'feat');
            // 別のウィンドウ（本体の作業ツリー）が同じブランチの実体を自分へ指し直した、という場面を作る
            const other = path.join(main, '.microgit', 'shadow');
            fs.mkdirSync(other, { recursive: true });
            git(main, ['--git-dir', bare, '--work-tree', other, 'config', 'core.worktree', other]);
            const future = new Date(Date.now() + 5000);
            fs.utimesSync(path.join(bare, 'config'), future, future); // 更新時刻の刻みが粗いファイルシステムでも変化が見えるように
            assert.strictEqual(fs.realpathSync(git(main, ['--git-dir', bare, 'config', 'core.worktree'])), fs.realpathSync(other));

            ensureShadowRepoForBranch(wt, 'feat');
            assert.strictEqual(fs.realpathSync(git(main, ['--git-dir', bare, 'config', 'core.worktree'])), fs.realpathSync(shadowWt));
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    test('サブモジュール：gitfile の指す先（<親>/.git/modules/<名前>）に置く', async () => {
        const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'microgit-loc-')));
        try {
            const lib = makeRepo(tmp, 'lib');
            const sup = makeRepo(tmp, 'super');
            // ローカルのパスからのサブモジュールの追加は、Git 2.38.1 から既定で拒まれるので、この 1 回だけ許す
            git(sup, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, 'sub']);
            const sub = path.join(sup, 'sub');
            assert.ok(fs.statSync(path.join(sub, '.git')).isFile(), 'サブモジュールの .git はファイル');

            await recordAndPublish(sub, 'main');
            assert.strictEqual(fs.realpathSync(bareGitDirPath(sub, 'main')), path.join(sup, '.git', 'modules', 'sub', 'microgit', 'repos', 'main.git'));
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});
