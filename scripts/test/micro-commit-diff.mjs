#!/usr/bin/env node
/**
 * マイクロコミットの差分テスト（#32）：Git の CLI の実装（microCommit.ts）と速い実装（fastMicroCommit.ts）に
 * 同じ保存の列を流し、毎回の結果（unchanged / rewound / created、コミットのハッシュ、タグ）と、
 * HEAD・micro-history・タグ mb-*・index（パス・モード・blob）が 1 ビットも違わないことを確かめる。
 * 最後に両方で git fsck --strict。
 *
 * 使い方: npm run compile && node scripts/test/micro-commit-diff.mjs [--saves 400] [--crlf]
 *
 * --crlf：Windows 版 Git の既定（core.autocrlf=true）の上に、shadow と同じ info/attributes（変換を止める、ADR-0012）を置き、
 * 中身を CRLF の改行で書く。両方とも CRLF のまま記録すること（blob に CR が残ること）も確かめる。
 *
 * 保存の列に入れるもの：ファイルの書き換え、新しいファイル（深いフォルダ、日本語の名前、空白入りの名前）、
 * 2 回前の中身に戻す（同じパスの同じ中身 → rewound/file）、直前の編集の取り消し（同じ tree → rewound/tree）、
 * 中身を変えずに保存（unchanged）、先端以外からの保存（新しいタグ mb-N）、途中での「過去に戻る」操作
 * （Git の CLI で detached HEAD と index を動かす。速い実装が外からの変更に気づくか）。
 *
 * 総合レビュー 2026-12 の 5.12 で足した場面（拡張機能と同じ手順を、VS Code の外でなぞる）：
 *  - jump：拡張機能の「過去へ戻る」（micro-history を付け替え、resetShadowIndex で index を合わせ、ワークスペースを戻った先にする）。
 *    次の保存で新しいコミットができたら、その tree が「戻った先の tree ＋ 保存したファイル」と一致するか照合する（戻る → 別ファイルを保存 → tree を照合）
 *  - external：エディタを通らずにワークスペースのファイルを書き換える（ターミナルの AI・git pull）。
 *    保存の前に、拡張機能と同じく findWorkspaceDrift で差を探し recordWorkspaceDrift で先に記録する。両方で差の一覧と結果が一致し、
 *    次の保存のあとも、書き換えた中身が HEAD の tree に残っているか確かめる（外部で書き換え → 保存）
 * ワークスペースは shadow の作業ツリーとは別のフォルダ（WA・WB）に持つ（拡張機能と同じ形）。
 * 日時は保存ごとに 1 秒ずつ進めて固定する（git log の並びが日時で決まるため）。
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { recordMicroCommitViaGitCli } = require(path.join(ROOT, 'out', 'microCommit.js'));
const { FastMicroCommitter, FastPathUnsupported } = require(path.join(ROOT, 'out', 'fastMicroCommit.js'));

/** コマンドラインに name があればその次の引数を、無ければ def を返す。 */
const arg = (name, def) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : def);
const SAVES = Number(arg('--saves', '400'));
const CRLF = process.argv.includes('--crlf');
const { SHADOW_ATTRIBUTES } = require(path.join(ROOT, 'out', 'shadowStore.js'));
let seed = 7;
/** 固定の種（7）から始まる線形合同法で、0 以上 1 以下の数を返す。呼ぶたびにモジュールの seed が進む。 */
const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

const BASE = 1_800_000_000;
/** n 番目のコミット用の環境を返す。作者・コミッターを固定し、日時を BASE + n 秒（+0900）にして、ハッシュが再現できるようにする。 */
const envAt = (n) => ({
    ...process.env,
    GIT_AUTHOR_NAME: 'MicroGit', GIT_AUTHOR_EMAIL: 'microgit@local',
    GIT_COMMITTER_NAME: 'MicroGit', GIT_COMMITTER_EMAIL: 'microgit@local',
    GIT_AUTHOR_DATE: `${BASE + n} +0900`, GIT_COMMITTER_DATE: `${BASE + n} +0900`,
});

/** dir で git を実行して標準出力の文字列を返す（env 省略時は process.env）。失敗は例外のまま投げる。 */
const git = (dir, args, env) => execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd: dir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env: env ?? process.env });
const cli = {
    run: (cwd, args, o) => git(cwd, args, o?.env),
    tryRun: (cwd, args) => { try { return git(cwd, args); } catch { return undefined; } },
};

/** 名前つきの一時フォルダに micro-history の Git リポジトリを作る。--crlf のときは info/attributes も置く。 */
function makeRepo(name) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `microgit-diff-${name}-`));
    git(os.tmpdir(), ['init', '-q', '-b', 'micro-history', dir]);
    git(dir, ['config', 'core.autocrlf', CRLF ? 'true' : 'false']);
    if (CRLF) {
        fs.mkdirSync(path.join(dir, '.git', 'info'), { recursive: true });
        fs.writeFileSync(path.join(dir, '.git', 'info', 'attributes'), SHADOW_ATTRIBUTES);
    }
    git(dir, ['config', 'user.name', 'Diff']);
    git(dir, ['config', 'user.email', 'diff@local']);
    return dir;
}

const A = makeRepo('cli');
const B = makeRepo('fast');
const { findWorkspaceDrift, readRecordedIndexViaGit, recordWorkspaceDrift } = require(path.join(ROOT, 'out', 'workspaceDrift.js'));
const { resetShadowIndex } = require(path.join(ROOT, 'out', 'microCommit.js'));
/** ワークスペース（拡張機能の作業フォルダ）。shadow の作業ツリー（A・B）とは別 */
const WA = fs.mkdtempSync(path.join(os.tmpdir(), 'microgit-diff-ws-cli-'));
const WB = fs.mkdtempSync(path.join(os.tmpdir(), 'microgit-diff-ws-fast-'));
const WS = new Map([[A, WA], [B, WB]]);
const fast = new FastMicroCommitter(B, () => true);
let fallbacks = 0;

/** 同じ内容を、CLI 側（A）と速い側（B）の両方の作業ツリーとワークスペース（WA・WB）に書く（保存）。CRLF のときは改行を CRLF にする。 */
function write(rel, content) {
    if (CRLF) { content = content.replace(/\r?\n/g, '\r\n'); }
    for (const d of [A, B, WA, WB]) {
        const p = path.join(d, ...rel.split('/'));
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, content);
    }
}

/** ワークスペース（WA・WB）だけに書く（エディタを通らない変更。shadow には書かない） */
function writeWorkspaceOnly(rel, content) {
    if (CRLF) { content = content.replace(/\r?\n/g, '\r\n'); }
    for (const d of [WA, WB]) {
        const p = path.join(d, ...rel.split('/'));
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, content);
    }
}

/** ワークスペースを rev の tree の姿にする（Overlay の同期に当たる。記録したことのあるパスで rev に無いものは消す） */
function syncWorkspaceTo(rev) {
    const files = cli.run(A, ['ls-tree', '-r', '-z', '--name-only', rev]).split('\0').filter(Boolean);
    const keep = new Set(files);
    for (const ws of [WA, WB]) {
        for (const p of names) {
            if (!keep.has(p)) { fs.rmSync(path.join(ws, ...p.split('/')), { force: true }); }
        }
        for (const p of files) {
            const out = path.join(ws, ...p.split('/'));
            fs.mkdirSync(path.dirname(out), { recursive: true });
            fs.writeFileSync(out, execFileSync('git', ['cat-file', 'blob', `${rev}:${p}`], { cwd: A }));
        }
    }
}

let driftCommits = 0;
/**
 * 保存の前に、ワークスペースと記録の差を探して先に記録する（拡張機能の recordDriftBeforeChange と同じ手順）。
 * 差の一覧は CLI 側（git ls-files）と速い側（メモリの index）で同じでなければならない。記録は両方とも Git の CLI（拡張機能と同じ）。
 * 速い側は書き出してから CLI で記録し、invalidate しない（次の記録で ref・index の変化に気づくかを確かめる）
 */
function recordDrift(n, savedRel) {
    const skip = (rel) => rel === savedRel;
    const da = findWorkspaceDrift({ workspaceRoot: WA, recorded: readRecordedIndexViaGit(cli, A), skip });
    let recordedB;
    try {
        recordedB = fast.recordedEntries();
    } catch (e) {
        if (!(e instanceof FastPathUnsupported)) { throw e; }
        recordedB = readRecordedIndexViaGit(cli, B); // 拡張機能も、速い記録が使えなければ git ls-files で読む
    }
    const db = findWorkspaceDrift({ workspaceRoot: WB, recorded: recordedB, skip });
    if (JSON.stringify(da) !== JSON.stringify(db)) { throw new Error(`#${n} drift: 差の一覧が違う\n cli : ${JSON.stringify(da)}\n fast: ${JSON.stringify(db)}`); }
    if (!da.length) { return; }
    const input = (dir, ws, drift, tag) => ({
        workspaceRoot: ws, shadowRepoPath: dir, drift, currentTag: tag,
        message: () => `micro: drift (#${n})`, commitEnv: envAt(n),
    });
    const oa = recordWorkspaceDrift(cli, input(A, WA, da, state.tagA));
    fast.flush();
    const ob = recordWorkspaceDrift(cli, input(B, WB, db, state.tagB));
    if (oa.tag) { state.tagA = oa.tag; }
    if (ob.tag) { state.tagB = ob.tag; }
    if (JSON.stringify(oa) !== JSON.stringify(ob)) { throw new Error(`#${n} drift: 結果が違う\n cli : ${JSON.stringify(oa)}\n fast: ${JSON.stringify(ob)}`); }
    if (oa.kind !== 'created') { throw new Error(`#${n} drift: 差があるのに記録されなかった: ${JSON.stringify(oa)}`); }
    // 記録した tree の中身が、ワークスペースの中身と同じか
    for (const d of da) {
        const blob = execFileSync('git', ['cat-file', 'blob', `${oa.commit}:${d.rel}`], { cwd: A });
        if (!blob.equals(fs.readFileSync(path.join(WA, ...d.rel.split('/'))))) { throw new Error(`#${n} drift: ${d.rel} の記録がワークスペースと違う`); }
    }
    driftCommits++;
    counts[`drift:${da.length}`] = (counts[`drift:${da.length}`] ?? 0) + 1;
}

/** 「戻った先の tree ＋ 保存したファイル」の tree を、一時の index で作る（照合用） */
function expectedTreeAfterSave(base, rel) {
    const tmpIndex = path.join(os.tmpdir(), `microgit-diff-index-${process.pid}`);
    const env = { ...process.env, GIT_INDEX_FILE: tmpIndex };
    try {
        git(A, ['read-tree', base], env);
        const blob = git(A, ['hash-object', '-w', '--', rel], env).trim();
        git(A, ['update-index', '--add', '--cacheinfo', `100644,${blob},${rel}`], env);
        return git(A, ['write-tree'], env).trim();
    } finally {
        fs.rmSync(tmpIndex, { force: true });
    }
}

const names = ['a.txt', 'src/main.ts', 'src/deep/er/x.ts', 'docs/メモ.md', 'with space/file name.txt', 'z/y/x/w.txt', 'b.txt'];
const hist = new Map();
const state = { tagA: 'mb-1', tagB: 'mb-1' };
const counts = {};
let lastEdit;

let deltas = 0;
let diskChecks = 0;
/**
 * 保存 n の結果を比べる（oa は CLI、ob は速い実装）。違えば例外を投げる。
 * 4 回に 1 回くらいは書き出したあとに、delta と git diff-tree の一致、HEAD・ref・index の一致も確かめる。
 */
function check(n, label, oa, ob) {
    const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
    // 速い記録だけが付ける「親からの変化」（delta、#37）は比べる前に外し、別に中身を確かめる
    const { delta, ...obCore } = ob;
    if (!same(oa, obCore)) { throw new Error(`#${n} ${label}: 結果が違う\n cli : ${JSON.stringify(oa)}\n fast: ${JSON.stringify(obCore)}`); }
    // 速い記録は Git のファイルの書き出しを遅らせる（ADR-0015）。ディスクの状態を比べるのは、書き出したときだけ。
    // 毎回ではなく 4 回に 1 回くらいにして、何回分かを貯めてからまとめて書き出す場合も確かめる
    if (rand() >= 0.25) { return; }
    fast.flush();
    diskChecks++;
    if (delta) {
        deltas++;
        // git diff-tree で見た親からの変化が、delta の 1 ファイルだけで、中身とモードも同じか
        const raw = cli.run(B, ['diff-tree', '-r', '--no-renames', '-z', delta.parent, ob.commit]).split('\0').filter(Boolean);
        const changes = [];
        for (let i = 0; i < raw.length; i += 2) { changes.push({ meta: raw[i], path: raw[i + 1] }); }
        if (delta.parent !== oa.parent) { throw new Error(`#${n} ${label}: delta の親が違う`); }
        if (changes.length !== 1 || delta.files.length !== 1 || changes[0].path !== delta.files[0].path) {
            throw new Error(`#${n} ${label}: delta と diff-tree が違う: ${JSON.stringify(changes)} / ${delta.files.map((f) => f.path)}`);
        }
        const [, newMode, , newSha, status] = changes[0].meta.slice(1).split(' ');
        const blob = execFileSync('git', ['cat-file', 'blob', newSha], { cwd: B });
        if (!blob.equals(delta.files[0].content) || newMode !== delta.files[0].mode || !['A', 'M'].includes(status)) {
            throw new Error(`#${n} ${label}: delta の中身・モードが違う（${newMode} ${status}）`);
        }
    }
    const snap = (d) => ({
        head: cli.tryRun(d, ['rev-parse', 'HEAD'])?.trim(),
        sym: cli.tryRun(d, ['symbolic-ref', '-q', 'HEAD'])?.trim(),
        refs: cli.tryRun(d, ['for-each-ref', '--format=%(refname) %(objectname)'])?.trim(),
        index: cli.run(d, ['ls-files', '-s']).trim(),
    });
    const sa = snap(A); const sb = snap(B);
    if (!same(sa, sb)) { throw new Error(`#${n} ${label}: 状態が違う\n cli : ${JSON.stringify(sa)}\n fast: ${JSON.stringify(sb)}`); }
}

/**
 * 保存 1 回を、CLI と速い実装の両方に流し、結果を check で比べる。
 * 速い実装が使えないとき（FastPathUnsupported）は、書き出したあと CLI で記録し直す（fallbacks に数える）。
 */
function save(n, rel, label) {
    const input = (dir, tag) => ({
        shadowRepoPath: dir, relativeFilePath: rel, currentTag: tag,
        message: () => `micro: saved ${rel} (#${n})\n\nMain-Head: ${'a'.repeat(40)}`, commitEnv: envAt(n),
    });
    recordDrift(n, rel);
    const oa = recordMicroCommitViaGitCli(cli, input(A, state.tagA));
    let ob;
    try {
        ob = fast.record(input(B, state.tagB));
    } catch (e) {
        if (!(e instanceof FastPathUnsupported)) { throw e; }
        fallbacks++;
        fast.flush(); // 拡張機能も、Git のコマンドで記録する前に書き出す
        ob = recordMicroCommitViaGitCli(cli, input(B, state.tagB));
        fast.invalidate();
    }
    if (oa.tag) { state.tagA = oa.tag; }
    if (ob.tag) { state.tagB = ob.tag; }
    counts[`${label}:${oa.kind}${oa.reason ? '/' + oa.reason : ''}`] = (counts[`${label}:${oa.kind}${oa.reason ? '/' + oa.reason : ''}`] ?? 0) + 1;
    check(n, `${label} ${rel}`, oa, ob);
    return oa;
}

/** 過去へ戻る前（拡張機能の sharedTimeTravel と同じ）：差を記録してから、micro-history を付け替え、index を合わせ、ワークスペースを戻った先にする */
let pendingTreeCheck;
function extensionJump(n, target) {
    recordDrift(n, undefined);
    fast.flush(); // 関所（ADR-0015）
    for (const d of [A, B]) {
        git(d, ['update-ref', 'refs/heads/micro-history', target]);
        git(d, ['symbolic-ref', 'HEAD', 'refs/heads/micro-history']);
        resetShadowIndex(cli, d, target);
    }
    syncWorkspaceTo(target);
    hist.clear();
    for (const p of cli.run(A, ['ls-tree', '-r', '-z', '--name-only', target]).split('\0').filter(Boolean)) {
        hist.set(p, [fs.readFileSync(path.join(WA, ...p.split('/')), 'utf8').replace(/\r\n/g, '\n')]);
    }
    pendingTreeCheck = target;
    counts.jump = (counts.jump ?? 0) + 1;
}

// 最初のファイル
write('a.txt', 'first\n');
save(0, 'a.txt', 'first');

for (let n = 1; n < SAVES; n++) {
    // 直前の操作が jump のときだけ、この保存で tree を照合する
    const base = pendingTreeCheck;
    pendingTreeCheck = undefined;
    const r = rand();
    const rel = names[Math.floor(rand() * names.length)];
    const h = hist.get(rel) ?? [];
    if (r < 0.08 && h.length >= 3) {
        const c = h[h.length - 3]; h.push(c); write(rel, c); save(n, rel, 'revert-file');
    } else if (r < 0.12 && h.length >= 1) {
        write(rel, h[h.length - 1]); save(n, rel, 'same-content');
    } else if (r < 0.2 && lastEdit && (hist.get(lastEdit)?.length ?? 0) >= 2) {
        // 直前の編集を取り消す（Ctrl+Z）。ほかのファイルが変わっていなければ tree 全体が 1 つ前のコミットと一致する（rewound/tree）
        const hh = hist.get(lastEdit);
        const c = hh[hh.length - 2]; hh.push(c); write(lastEdit, c); save(n, lastEdit, 'undo');
        lastEdit = undefined;
    } else if (r < 0.24) {
        // 過去に戻る操作（Git の CLI で。両方同じ操作）：少し前のコミットへ detached HEAD にして、作業ツリーと index も合わせる
        const log = cli.run(A, ['log', '--format=%H', '-n', '8']).trim().split('\n');
        const target = log[Math.min(log.length - 1, 1 + Math.floor(rand() * (log.length - 1)))];
        fast.flush(); // 拡張機能も、過去に戻る前に書き出す（関所）
        for (const d of [A, B]) {
            git(d, ['checkout', '-q', '-f', '--detach', target]); // -f：拡張機能の jump は shadow の作業ツリーを戻さない（index だけ合わせる）
        }
        syncWorkspaceTo(target);
        // 作業ツリーの中身を覚え直す
        hist.clear();
        for (const p of cli.run(A, ['ls-files']).trim().split('\n').filter(Boolean)) {
            hist.set(p, [fs.readFileSync(path.join(A, ...p.split('/')), 'utf8')]);
        }
        counts.travel = (counts.travel ?? 0) + 1;
    } else if (r < 0.29) {
        // 拡張機能の「過去へ戻る」（5.12 の High）。次の保存（edit）で tree を照合する
        const log = cli.run(A, ['log', '--format=%H', '-n', '8']).trim().split('\n');
        extensionJump(n, log[Math.min(log.length - 1, 1 + Math.floor(rand() * (log.length - 1)))]);
        lastEdit = undefined;
    } else if (r < 0.34) {
        // エディタを通らない変更（5.12 の Blocker）。次の保存の前に記録され、保存のあとも HEAD に残るか
        // 記録（index）にあるパスを書き換える（記録に無いパスは比べない）
        const recordedPaths = cli.run(A, ['ls-files', '-z']).split('\0').filter(Boolean);
        const other = recordedPaths[Math.floor(rand() * recordedPaths.length)] ?? names[0];
        const prev = hist.get(other) ?? [];
        const c = `${prev[prev.length - 1] ?? ''}external ${n} ${other}\n`;
        writeWorkspaceOnly(other, c);
        if (!hist.has(other)) { hist.set(other, []); }
        hist.get(other).push(c);
        const savedRel = names.filter((x) => x !== other)[Math.floor(rand() * (names.length - 1))];
        const hs = hist.get(savedRel) ?? [];
        const c2 = `${hs[hs.length - 1] ?? ''}line ${n} ${savedRel}\n`; hs.push(c2); hist.set(savedRel, hs); write(savedRel, c2);
        const before = driftCommits;
        const out = save(n, savedRel, 'after-external');
        if (recordedPaths.includes(other)) {
            if (driftCommits !== before + 1) { throw new Error(`#${n} external: 差が記録されなかった`); }
            // 差を記録したコミットの中身は recordDrift が確かめた。保存が新しいコミットを作ったなら、そのあとの HEAD にも残っている
            const want = CRLF ? c.replace(/\r?\n/g, '\r\n') : c;
            if (out.kind === 'created' && cli.tryRun(A, ['cat-file', 'blob', `HEAD:${other}`]) !== want) {
                throw new Error(`#${n} external: ${other} の外部の変更が HEAD に無い`);
            }
        }
        lastEdit = undefined;
    } else {
        const c = `${h[h.length - 1] ?? ''}line ${n} ${rel}\n`; h.push(c); hist.set(rel, h); write(rel, c);
        const out = save(n, rel, base ? 'edit-after-jump' : 'edit'); lastEdit = rel;
        if (base && out.kind === 'created') {
            const want = expectedTreeAfterSave(base, rel);
            const got = cli.run(A, ['rev-parse', `${out.commit}^{tree}`]).trim();
            if (got !== want) { throw new Error(`#${n} jump: 戻ったあとの保存の tree が「戻った先 ＋ 保存したファイル」と違う（${rel}）\n${cli.run(A, ["diff-tree", "-r", want, got])}\ndrift=${driftCommits}`); }
            counts.treeChecked = (counts.treeChecked ?? 0) + 1;
        }
    }
}

fast.flush();
for (const d of [A, B]) { git(d, ['fsck', '--strict', '--no-progress']); }
if (CRLF) {
    for (const d of [A, B]) {
        const blob = execFileSync('git', ['cat-file', 'blob', 'HEAD:a.txt'], { cwd: d });
        if (!blob.includes(Buffer.from('\r\n'))) { throw new Error(`${d}: CRLF が LF に変えて記録された`); }
    }
    console.log('CRLF のまま記録された（両方）');
}
if (!counts.treeChecked || !driftCommits) { throw new Error(`戻る → 保存の照合（${counts.treeChecked ?? 0}）か、外部の変更の記録（${driftCommits}）が 1 回も起きなかった。--saves を増やす`); }
console.log(JSON.stringify({ saves: SAVES, fallbacks, deltas, diskChecks, driftCommits, stats: fast.stats, counts }, null, 1));
console.log('OK: CLI の実装と速い実装で、毎回の結果と HEAD・ref・index が一致し、git fsck --strict も通った');
for (const d of [A, B, WA, WB]) { fs.rmSync(d, { recursive: true, force: true }); }
