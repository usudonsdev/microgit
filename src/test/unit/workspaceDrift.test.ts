/**
 * 総合レビュー 2026-12 の 5.12 で直した 5 つの再現テスト。VS Code を使わず、拡張機能の保存・過去へ戻る・Overlay の同期の流れを
 * out/ のモジュールでなぞる（拡張機能の extension.ts と同じ順に、同じ関数を呼ぶ）。
 *  1. Blocker：エディタを通らない変更が、別ファイルを以前と同じ中身に戻して保存すると消える → 先に記録され、履歴から取り出せる
 *  2. High：過去へ戻ったあとの保存が、戻る前の他ファイルの中身を記録する → 戻った先 ＋ 保存したファイルになる
 *  3. High：同じ時点へ 2 回戻ると、同じバイト数の変更が戻らない → 戻る
 *  4. .git/info/exclude に /.microgit/ を書く（git worktree では共通の Git ディレクトリの下）
 *  5. .gitignore の対象は既定で記録しない（判定 ignorePolicy.ts）
 * あわせて findWorkspaceDrift・WorkspaceHashCache の細かい動き。
 * 実行は node scripts/run-unit-tests.mjs（先に npm run compile が要る。git の実行ファイルが要る）。
 */
import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, test } from 'node:test';
import { GitRunner, MicroCommitOutcome, recordMicroCommitViaGitCli, resetShadowIndex } from '../../microCommit';
import {
    checkoutLayers,
    collectShadowTrackedFiles,
    computePath,
    ensureLayerExists,
    ensureOverlayDirs,
    exportCommitLayer,
    readDag,
    removeFromWriteLayer,
    syncMergeToWorkspace,
    updateDagCurrent,
    writeLayerDir,
} from '../../overlay';
import { ensureMicrogitExcluded, ensureShadowRepoForBranch, shadowWorkTreePath } from '../../shadowStore';
import { findWorkspaceDrift, gitBlobHash, readRecordedIndexViaGit, recordWorkspaceDrift, WorkspaceHashCache } from '../../workspaceDrift';
import { checkIgnoredPaths, IgnoreCache } from '../../ignorePolicy';

/** git を呼び、出力を返す（trim しない）。署名などの利用者の設定に左右されないよう、署名を切る */
function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string {
    return execFileSync('git', ['-c', 'core.quotepath=false', '-c', 'commit.gpgsign=false', ...args], {
        cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: env ?? process.env,
    });
}
function tryGit(cwd: string, args: string[]): string | undefined {
    try { return git(cwd, args); } catch { return undefined; }
}
const runner: GitRunner = { run: (c, a, o) => git(c, a, o?.env), tryRun: tryGit };

type Ctx = { W: string; S: string; tag: string; n: number };

/** 親リポジトリ（main ブランチに 1 コミット）と shadow を作る */
function setup(): Ctx {
    const W = fs.mkdtempSync(path.join(os.tmpdir(), 'vereve-drift-'));
    git(W, ['init', '-q', '-b', 'main']);
    git(W, ['config', 'user.name', 't']);
    git(W, ['config', 'user.email', 't@t']);
    fs.writeFileSync(path.join(W, 'README'), 'r\n');
    git(W, ['add', 'README']);
    git(W, ['commit', '-qm', 'init']);
    ensureShadowRepoForBranch(W, 'main');
    return { W, S: shadowWorkTreePath(W), tag: 'mb-1', n: 0 };
}

function commitEnv(c: Ctx): NodeJS.ProcessEnv {
    c.n++;
    const d = `${1_800_000_000 + c.n} +0900`;
    return { ...process.env, GIT_AUTHOR_NAME: 'MicroGit', GIT_AUTHOR_EMAIL: 'microgit@local', GIT_COMMITTER_NAME: 'MicroGit', GIT_COMMITTER_EMAIL: 'microgit@local', GIT_AUTHOR_DATE: d, GIT_COMMITTER_DATE: d };
}

/** Overlay（Node 版）でワークスペースを target にする（extension.ts の applyOverlayCheckout と同じ順） */
function overlaySync(c: Ctx, target: string): ReturnType<typeof syncMergeToWorkspace> {
    const paths = ensureOverlayDirs(c.W);
    writeLayerDir(paths, c.tag);
    const lp = computePath(c.S, target, (cwd, a) => git(cwd, a), tryGit);
    for (const h of lp) { ensureLayerExists(c.S, paths, h, (cwd, a) => git(cwd, a), tryGit); }
    checkoutLayers(paths, lp, c.tag);
    updateDagCurrent(paths, target, c.tag);
    return syncMergeToWorkspace(
        c.W, paths,
        (rel) => !rel.split('/').includes('..'),
        (p, r) => p.startsWith(path.join(r, '.microgit')),
        collectShadowTrackedFiles(c.S, tryGit),
        new Set(),
    );
}

/** 拡張機能の「ワークスペースと記録の差を先に記録」（extension.ts の recordDriftBeforeChange と同じ順） */
function recordDrift(c: Ctx, savedRel?: string): MicroCommitOutcome | undefined {
    const drift = findWorkspaceDrift({
        workspaceRoot: c.W,
        recorded: readRecordedIndexViaGit(runner, c.S),
        extraPaths: readDag(ensureOverlayDirs(c.W)).managedFiles,
        skip: (rel) => rel === savedRel,
    });
    if (!drift.length) { return undefined; }
    const out = recordWorkspaceDrift(runner, { workspaceRoot: c.W, shadowRepoPath: c.S, drift, currentTag: c.tag, message: () => 'drift', commitEnv: commitEnv(c) });
    if (out.kind === 'created') {
        c.tag = out.tag;
        exportCommitLayer(c.S, ensureOverlayDirs(c.W), out.commit, out.parent, c.tag, (cwd, a) => git(cwd, a), tryGit);
    }
    return out;
}

/** 保存 1 回（extension.ts の保存の仕事と同じ順。withFix が false なら直す前の流れ） */
function save(c: Ctx, rel: string, content: string, withFix = true): MicroCommitOutcome {
    const abs = path.join(c.W, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    if (withFix) { recordDrift(c, rel); }
    const sp = path.join(c.S, rel);
    fs.mkdirSync(path.dirname(sp), { recursive: true });
    fs.writeFileSync(sp, content);
    const out = recordMicroCommitViaGitCli(runner, {
        shadowRepoPath: c.S, relativeFilePath: rel, currentTag: c.tag, message: () => `save ${rel}`, commitEnv: commitEnv(c),
    });
    if (out.kind !== 'unchanged') { c.tag = out.tag; }
    if (out.kind === 'created') {
        const paths = ensureOverlayDirs(c.W);
        exportCommitLayer(c.S, paths, out.commit, out.parent, c.tag, (cwd, a) => git(cwd, a), tryGit);
        removeFromWriteLayer(paths, c.tag, rel);
    } else if (out.kind === 'rewound') {
        overlaySync(c, out.commit);
        if (withFix) { resetShadowIndex(runner, c.S, out.commit); }
    }
    return out;
}

/** 過去へ戻る（extension.ts の sharedTimeTravel と同じ順。withFix が false なら直す前の流れ） */
function jump(c: Ctx, target: string, withFix = true): ReturnType<typeof syncMergeToWorkspace> {
    if (withFix) { recordDrift(c); }
    git(c.S, ['update-ref', 'refs/heads/micro-history', target]);
    git(c.S, ['symbolic-ref', 'HEAD', 'refs/heads/micro-history']);
    if (withFix) { resetShadowIndex(runner, c.S, target); }
    return overlaySync(c, target);
}

const read = (c: Ctx, rel: string) => fs.readFileSync(path.join(c.W, rel), 'utf8');
const show = (c: Ctx, rev: string, rel: string) => tryGit(c.S, ['show', `${rev}:${rel}`]);
const allCommits = (c: Ctx) => git(c.S, ['log', '--all', '--format=%H']).trim().split('\n').filter(Boolean);

describe('1. Blocker：エディタを通らない変更が消えない', () => {
    test('直す前の流れでは、外部の変更が履歴のどこにも無いまま消える（再現）', () => {
        const c = setup();
        save(c, 'a.txt', 'a1\n', false); save(c, 'b.txt', 'b1\n', false); save(c, 'a.txt', 'a2\n', false);
        fs.writeFileSync(path.join(c.W, 'b.txt'), 'b2 by terminal\n');
        const out = save(c, 'a.txt', 'a1\n', false);
        assert.strictEqual(out.kind, 'rewound');
        assert.strictEqual(read(c, 'b.txt'), 'b1\n');
        assert.ok(!allCommits(c).some((h) => show(c, h, 'b.txt') === 'b2 by terminal\n'));
    });

    test('直したあとは、保存の前に外部の変更が 1 コミットとして記録され、履歴から取り出せる', () => {
        const c = setup();
        save(c, 'a.txt', 'a1\n'); save(c, 'b.txt', 'b1\n'); save(c, 'a.txt', 'a2\n');
        fs.writeFileSync(path.join(c.W, 'b.txt'), 'b2 by terminal\n');
        const tipBefore = git(c.S, ['rev-parse', 'HEAD']).trim();
        save(c, 'a.txt', 'a1\n');
        const recorded = allCommits(c).filter((h) => show(c, h, 'b.txt') === 'b2 by terminal\n');
        assert.strictEqual(recorded.length >= 1, true, '外部の変更が履歴にある');
        // 記録したのは、それまでの先端の子（a.txt は a2 のまま、b.txt だけが外部の中身）
        const driftCommit = recorded[0];
        assert.strictEqual(git(c.S, ['rev-parse', `${driftCommit}^`]).trim(), tipBefore);
        assert.strictEqual(show(c, driftCommit, 'a.txt'), 'a2\n');
        // そのコミットへ戻れば、外部の変更がワークスペースに戻る
        jump(c, driftCommit);
        assert.strictEqual(read(c, 'b.txt'), 'b2 by terminal\n');
    });

    test('外部の変更 → 保存（新しいコミット）でも、外部の変更が HEAD に入る', () => {
        const c = setup();
        save(c, 'a.txt', 'a1\n'); save(c, 'b.txt', 'b1\n');
        fs.writeFileSync(path.join(c.W, 'b.txt'), 'b2 by git pull\n');
        const out = save(c, 'a.txt', 'a2\n');
        assert.strictEqual(out.kind, 'created');
        assert.strictEqual(show(c, 'HEAD', 'b.txt'), 'b2 by git pull\n');
        assert.strictEqual(show(c, 'HEAD', 'a.txt'), 'a2\n');
        assert.strictEqual(show(c, 'HEAD^', 'a.txt'), 'a1\n', '外部の変更は保存の前の別のコミット');
    });

    test('過去へ戻る前にも記録する（記録に無いが管理していたパスがワークスペースにあれば added）', () => {
        const c = setup();
        const c1 = save(c, 'a.txt', 'a1\n') as { commit: string };
        save(c, 'n.txt', 'n1\n');
        jump(c, c1.commit); // n.txt は消える
        assert.ok(!fs.existsSync(path.join(c.W, 'n.txt')));
        fs.writeFileSync(path.join(c.W, 'n.txt'), 'n made by a tool\n'); // 外のツールが作り直した
        fs.writeFileSync(path.join(c.W, 'a.txt'), 'a by formatter\n');
        const head = git(c.S, ['rev-parse', 'HEAD']).trim();
        jump(c, c1.commit);
        const child = allCommits(c).find((h) => tryGit(c.S, ['rev-parse', `${h}^`])?.trim() === head && show(c, h, 'n.txt') === 'n made by a tool\n');
        assert.ok(child, '戻る前に記録した');
        assert.strictEqual(show(c, child!, 'a.txt'), 'a by formatter\n');
        assert.strictEqual(read(c, 'a.txt'), 'a1\n');
    });
});

describe('2. High：過去へ戻ったあとの保存', () => {
    test('直す前は、戻る前の他ファイルの中身を記録する（再現）', () => {
        const c = setup();
        const c1 = save(c, 'a.txt', 'a1\n', false) as { commit: string };
        save(c, 'b.txt', 'b1\n', false); save(c, 'a.txt', 'a2\n', false);
        jump(c, c1.commit, false);
        const out = save(c, 'c.txt', 'c1\n', false) as { commit: string };
        assert.strictEqual(show(c, out.commit, 'a.txt'), 'a2\n');
    });

    test('直したあとは、戻った先 ＋ 保存したファイルになる（tree を照合）', () => {
        const c = setup();
        const c1 = save(c, 'a.txt', 'a1\n') as { commit: string };
        save(c, 'b.txt', 'b1\n'); save(c, 'a.txt', 'a2\n');
        jump(c, c1.commit);
        const out = save(c, 'c.txt', 'c1\n');
        assert.strictEqual(out.kind, 'created');
        const files = git(c.S, ['ls-tree', '-r', '--name-only', (out as { commit: string }).commit]).trim().split('\n');
        assert.deepStrictEqual(files.sort(), ['a.txt', 'c.txt']);
        assert.strictEqual(show(c, 'HEAD', 'a.txt'), 'a1\n');
        assert.strictEqual(git(c.S, ['rev-parse', 'HEAD^']).trim(), c1.commit);
    });

    test('同じ中身に戻した保存（rewound）で Overlay がワークスペースを書き直したあとも、index を合わせる', () => {
        const c = setup();
        save(c, 'a.txt', 'a1\n'); save(c, 'b.txt', 'b1\n');
        save(c, 'a.txt', 'a2\n'); save(c, 'b.txt', 'b2\n');
        const back = save(c, 'a.txt', 'a1\n'); // a1 の時点へ戻る（b.txt も書き直される）
        assert.strictEqual(back.kind, 'rewound');
        const wsB = fs.existsSync(path.join(c.W, 'b.txt')) ? read(c, 'b.txt') : undefined;
        assert.notStrictEqual(wsB, 'b2\n', 'b.txt も戻った');
        const out = save(c, 'c.txt', 'c\n') as { commit: string };
        // 記録はワークスペースと同じ（戻る前の b2 が混ざらない）
        assert.strictEqual(show(c, out.commit, 'b.txt'), wsB);
        assert.strictEqual(show(c, out.commit, 'a.txt'), 'a1\n');
    });
});

describe('3. High：同じ時点へ 2 回戻る', () => {
    test('あいだに同じバイト数で書き換えたファイルも、2 回目で戻る', () => {
        const c = setup();
        const c1 = save(c, 'a.txt', 'AAAA\n') as { commit: string };
        save(c, 'a.txt', 'BBBB\n');
        jump(c, c1.commit);
        assert.strictEqual(read(c, 'a.txt'), 'AAAA\n');
        fs.writeFileSync(path.join(c.W, 'a.txt'), 'DDDD\n');
        jump(c, c1.commit);
        assert.strictEqual(read(c, 'a.txt'), 'AAAA\n');
    });

    test('同期の記録が古く（2 秒より前に）書かれていても、ワークスペース側の stat が変われば読み直す', () => {
        const c = setup();
        const c1 = save(c, 'a.txt', 'AAAA\n') as { commit: string };
        save(c, 'a.txt', 'BBBB\n');
        jump(c, c1.commit, false);
        // 記録の時刻を古くして、racy の判定に頼らない場合も確かめる
        const cacheFile = path.join(ensureOverlayDirs(c.W).meta, 'workspace-sync.json');
        const cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
        for (const k of Object.keys(cache)) { cache[k].at = 1; }
        fs.writeFileSync(cacheFile, JSON.stringify(cache));
        fs.writeFileSync(path.join(c.W, 'a.txt'), 'EEEE\n');
        jump(c, c1.commit, false);
        assert.strictEqual(read(c, 'a.txt'), 'AAAA\n');
    });

    test('変わっていなければ、2 回目は読まずに済ませる（覚えを使う）', () => {
        const c = setup();
        const c1 = save(c, 'a.txt', 'AAAA\n') as { commit: string };
        save(c, 'a.txt', 'BBBB\n');
        jump(c, c1.commit, false);
        const cacheFile = path.join(ensureOverlayDirs(c.W).meta, 'workspace-sync.json');
        const cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
        for (const k of Object.keys(cache)) { cache[k].at = Date.now() + 60_000; }
        fs.writeFileSync(cacheFile, JSON.stringify(cache));
        const r = jump(c, c1.commit, false);
        assert.ok(r.skipped >= 1 && r.written.length === 0, JSON.stringify(r));
    });
});

describe('4. .git/info/exclude に /.microgit/', () => {
    test('ふつうのリポジトリ：1 回だけ書き、git status に .microgit/ が出ない', () => {
        const c = setup();
        fs.mkdirSync(path.join(c.W, '.microgit', 'logs'), { recursive: true });
        fs.writeFileSync(path.join(c.W, '.microgit', 'logs', 'x.json'), '{}');
        assert.ok(git(c.W, ['status', '--porcelain']).includes('.microgit/'), '直す前は出る');
        assert.strictEqual(ensureMicrogitExcluded(c.W), true);
        const excl = fs.readFileSync(path.join(c.W, '.git', 'info', 'exclude'), 'utf8');
        assert.ok(excl.split('\n').includes('/.microgit/'));
        assert.ok(!git(c.W, ['status', '--porcelain', '--untracked-files=all']).includes('.microgit'));
        git(c.W, ['add', '-A']);
        assert.ok(!git(c.W, ['diff', '--cached', '--name-only']).includes('.microgit'));
        // 同じ実行の中の 2 回目は何もしない。ファイルにも 1 行だけ
        assert.strictEqual(ensureMicrogitExcluded(c.W), false);
        assert.strictEqual(excl.split('\n').filter((l) => l === '/.microgit/').length, 1);
    });

    test('すでに同じ意味の行があれば書かない', () => {
        const c = setup();
        const p = path.join(c.W, '.git', 'info', 'exclude');
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, '# mine\n.microgit\n');
        assert.strictEqual(ensureMicrogitExcluded(c.W), false);
        assert.strictEqual(fs.readFileSync(p, 'utf8'), '# mine\n.microgit\n');
    });

    test('git worktree：共通の Git ディレクトリの info/exclude に書き、worktree でも効く', () => {
        const c = setup();
        const wt = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vereve-wt-')), 'wt');
        git(c.W, ['worktree', 'add', '-q', '-b', 'feature', wt]);
        assert.ok(fs.statSync(path.join(wt, '.git')).isFile(), 'worktree の .git はファイル');
        assert.strictEqual(ensureMicrogitExcluded(wt), true);
        const common = path.resolve(wt, git(wt, ['rev-parse', '--git-common-dir']).trim());
        assert.ok(fs.readFileSync(path.join(common, 'info', 'exclude'), 'utf8').includes('/.microgit/'));
        fs.mkdirSync(path.join(wt, '.microgit'), { recursive: true });
        fs.writeFileSync(path.join(wt, '.microgit', 'x'), 'x');
        assert.ok(!git(wt, ['status', '--porcelain', '--untracked-files=all']).includes('.microgit'));
    });
});

describe('5. .gitignore の対象は既定で記録しない', () => {
    test('check-ignore：無視の対象だけを返し、追跡しているファイル（git add -f）は対象外にしない', () => {
        const c = setup();
        fs.writeFileSync(path.join(c.W, '.gitignore'), '.env\n*.log\n!keep.log\n');
        fs.writeFileSync(path.join(c.W, 'forced.log'), 'x');
        git(c.W, ['add', '-f', 'forced.log']);
        const r = checkIgnoredPaths(c.W, ['.env', 'a.txt', 'x.log', 'keep.log', 'forced.log', 'sub/dir/y.log', '日本語.log']);
        assert.deepStrictEqual([...r!].sort(), ['.env', 'sub/dir/y.log', 'x.log', '日本語.log'].sort());
        assert.deepStrictEqual([...checkIgnoredPaths(c.W, ['a.txt'])!], []);
    });

    test('Git のリポジトリでなければ判定できない（undefined）', () => {
        const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vereve-nogit-'));
        // 親のフォルダが Git のリポジトリでないことを前提にする（一時フォルダ）
        if (tryGit(d, ['rev-parse', '--git-dir']) !== undefined) { return; }
        assert.strictEqual(checkIgnoredPaths(d, ['a']), undefined);
    });

    test('IgnoreCache：同じパスは 1 回だけ聞き、clear で聞き直す。判定できなければ覚えない', () => {
        let calls = 0;
        let answer: Set<string> | undefined = new Set(['.env']);
        const cache = new IgnoreCache((_root, rels) => { calls++; return answer ? new Set(rels.filter((r) => answer!.has(r))) : undefined; });
        assert.deepStrictEqual([...cache.filter('/r', ['.env', 'a']).ignored], ['.env']);
        assert.deepStrictEqual([...cache.filter('/r', ['.env', 'a']).ignored], ['.env']);
        assert.strictEqual(calls, 1);
        cache.clear();
        answer = undefined;
        const r = cache.filter('/r', ['.env']);
        assert.strictEqual(r.failed, true);
        assert.strictEqual(r.ignored.size, 0);
        answer = new Set(['.env']);
        assert.deepStrictEqual([...cache.filter('/r', ['.env']).ignored], ['.env']);
    });

    test('無視の対象は、外部の変更の記録にも入れない（拡張機能は skip で外す）', () => {
        const c = setup();
        fs.writeFileSync(path.join(c.W, '.gitignore'), '.env\n');
        // 以前の版で .env を記録してしまっていた
        save(c, '.env', 'SECRET=1\n'); save(c, 'a.txt', 'a1\n');
        fs.writeFileSync(path.join(c.W, '.env'), 'SECRET=2\n');
        const ignored = new IgnoreCache();
        const drift = findWorkspaceDrift({
            workspaceRoot: c.W,
            recorded: readRecordedIndexViaGit(runner, c.S),
            skip: (rel) => ignored.filter(c.W, [rel]).ignored.has(rel),
        });
        assert.deepStrictEqual(drift, []);
    });
});

describe('findWorkspaceDrift と WorkspaceHashCache', () => {
    test('modified・added を返し、消えたファイル・skip・シンボリックリンクの記録は返さない', () => {
        const W = fs.mkdtempSync(path.join(os.tmpdir(), 'vereve-drift-unit-'));
        const put = (rel: string, body: string) => { fs.mkdirSync(path.dirname(path.join(W, rel)), { recursive: true }); fs.writeFileSync(path.join(W, rel), body); };
        put('same.txt', 'same'); put('mod.txt', 'new'); put('extra/new.txt', 'n'); put('skip.txt', 'zzz'); put('link', 'target-as-file');
        const recorded = new Map([
            ['same.txt', { mode: '100644', blob: gitBlobHash(Buffer.from('same')) }],
            ['mod.txt', { mode: '100644', blob: gitBlobHash(Buffer.from('old')) }],
            ['gone.txt', { mode: '100644', blob: gitBlobHash(Buffer.from('g')) }],
            ['skip.txt', { mode: '100644', blob: gitBlobHash(Buffer.from('s')) }],
            ['link', { mode: '120000', blob: gitBlobHash(Buffer.from('t')) }],
        ]);
        const drift = findWorkspaceDrift({ workspaceRoot: W, recorded, extraPaths: ['extra/new.txt', 'same.txt', 'nothing.txt'], skip: (r) => r === 'skip.txt' });
        assert.deepStrictEqual(drift, [{ rel: 'extra/new.txt', kind: 'added' }, { rel: 'mod.txt', kind: 'modified' }]);
    });

    test('gitBlobHash は git hash-object と同じ', () => {
        const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vereve-blob-'));
        const body = Buffer.from('こんにちは\r\n\0bin');
        fs.writeFileSync(path.join(d, 'f'), body);
        assert.strictEqual(gitBlobHash(body), git(d, ['hash-object', 'f']).trim());
    });

    test('キャッシュ：stat が同じで古ければ読まない。同じ大きさ・同じ時刻の書き換えも、覚えた直後なら読み直す', () => {
        const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vereve-cache-'));
        const f = path.join(d, 'f');
        fs.writeFileSync(f, 'AAAA');
        const old = new Date(Date.now() - 60_000);
        fs.utimesSync(f, old, old);
        const cache = new WorkspaceHashCache();
        const b1 = cache.blobOf(f);
        assert.strictEqual(cache.blobOf(f), b1);
        assert.strictEqual(cache.hashed, 1, '2 回目は読まない');
        // 同じ大きさで書き換え、更新時刻を元に戻す（ctime は変わる）
        fs.writeFileSync(f, 'BBBB');
        fs.utimesSync(f, old, old);
        assert.strictEqual(cache.blobOf(f), gitBlobHash(Buffer.from('BBBB')));
        // 覚えた直後（racy）の書き換え：更新時刻が新しいので、覚えは使わない
        const fresh = new WorkspaceHashCache();
        fs.writeFileSync(f, 'CCCC');
        fresh.blobOf(f);
        fs.writeFileSync(f, 'DDDD');
        assert.strictEqual(fresh.blobOf(f), gitBlobHash(Buffer.from('DDDD')));
        assert.strictEqual(cache.blobOf(path.join(d, 'missing')), undefined);
    });
});
