/**
 * コマンド vereve.showStructuredDiff：マイクロ履歴の 1 つの保存で何が変わったかを、形式を理解して見せる（docs/structured-diff.md）。
 * - 引数（コミット、パス）が無ければ、最近の保存とファイルを選ばせる
 * - 比べるのは、その保存（コミット）と 1 つ前の保存（最初の親）の、そのファイルの中身。どちらも shadow の Git の blob で、正本のバイト列そのもの
 * - テキストは VS Code の差分エディタ（vereve-blob: の仮想文書）で開く。それ以外は diff/runner.ts に計算させ、diffView.ts で表示する
 * - 計算は別プロセスで、時間の上限（vereve.diff.timeoutSeconds）付き。通知の「キャンセル」で止められる。結果は .microgit/diff-cache にキャッシュする
 * Git の呼び出しは deps.git（extension.ts の runGit 系。速い記録の書き出しを先に吐き出させる。ADR-0015）を通す。
 */
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import * as os from 'os';
import { computeDiff, type DiffSource } from './diff/runner';
import { readHead } from './diff/worker';
import { selectDriver } from './diff/registry';
import { DiffView } from './diffView';
import { findInPath } from './kernel/launchers';
import type { StructuredDiff } from './diff/types';
import { MICROGIT_ROOT_NAME } from './layout';

export interface DiffCommandDeps {
    /** ワークスペースの根（開いていなければ undefined） */
    rootPath(): string | undefined;
    /** shadow の作業ツリー（.microgit/shadow） */
    shadowPath(rootPath: string): string;
    /** shadow で Git を動かして標準出力（文字列）を返す。失敗は例外 */
    git(cwd: string, args: string[]): Promise<string>;
    /** shadow の blob を読む（テキストの差分エディタ用。大きすぎれば BlobTooLargeError）。無ければ undefined */
    readBlob(cwd: string, rev: string, relPath: string): Promise<Buffer | undefined>;
    /** shadow の blob を、メモリに溜めずにファイル dest へ流し込んで sha256 を返す。無ければ undefined（レビュー #4） */
    writeBlob(cwd: string, rev: string, relPath: string, dest: string): Promise<{ sha256: string; size: number } | undefined>;
    /** 1 つのファイルだけを変えた保存の差分を計算し終えた（履歴の一覧の要約に使う） */
    onComputed?(hash: string, diff: StructuredDiff): void;
    log(message: string, level?: 'INFO' | 'WARN' | 'ERROR'): void;
}

/** blob が大きすぎて、テキストの差分エディタで開けない（readBlob が投げる） */
export class BlobTooLargeError extends Error {
    constructor(readonly size: number, readonly limit: number) {
        super(`大きすぎて差分エディタで開けない（${Math.round(size / 1024 / 1024)} MB。上限は ${Math.round(limit / 1024 / 1024)} MB）`);
        this.name = 'BlobTooLargeError';
    }
}

/** コミット・パスに使ってよい文字か（Git の引数に渡す前に確かめる） */
const SAFE_REV = /^[0-9a-f]{7,64}$/;

/** 要約のために読む大きさの上限（1 つの版あたり）。大きいファイルは、利用者が「差分」を開いたときだけ計算する */
const SUMMARY_MAX_BYTES = 20 * 1024 * 1024;

export const BLOB_SCHEME = 'vereve-blob';

export function registerStructuredDiff(context: vscode.ExtensionContext, deps: DiffCommandDeps): { view: DiffView; last: () => StructuredDiff | undefined } {
    const view = new DiffView();
    let lastDiff: StructuredDiff | undefined;
    context.subscriptions.push({ dispose: () => view.dispose() });

    // テキストの差分エディタ用の仮想文書。vereve-blob:/<パス>?<コミット>（コミットが空なら空の文書）
    context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(BLOB_SCHEME, {
        async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
            const root = deps.rootPath();
            const rev = uri.query;
            const rel = uri.path.replace(/^\//, '');
            if (!root || !rev || !SAFE_REV.test(rev)) { return ''; }
            try {
                const b = await deps.readBlob(deps.shadowPath(root), rev, rel);
                return b ? b.toString('utf8') : '';
            } catch (err: unknown) {
                if (err instanceof BlobTooLargeError) { return `[verEve] ${err.message}`; }
                throw err;
            }
        },
    }));

    context.subscriptions.push(vscode.commands.registerCommand('vereve.showStructuredDiff', async (hashArg?: string, relArg?: string) => {
        const root = deps.rootPath();
        if (!root) { vscode.window.showWarningMessage('ワークスペースを開いてから差分を見てください。'); return; }
        const shadow = deps.shadowPath(root);
        if (!fs.existsSync(shadow)) { vscode.window.showWarningMessage('[verEve] マイクロ履歴がまだありません。'); return; }
        let hash = typeof hashArg === 'string' ? hashArg : undefined;
        if (!hash) { hash = await pickCommit(deps, shadow); if (!hash) { return; } }
        if (!SAFE_REV.test(hash)) { vscode.window.showErrorMessage('不正なコミットの指定です。'); return; }
        const changed = await changedFiles(deps, shadow, hash);
        if (changed.length === 0) { vscode.window.showInformationMessage('[verEve] この保存で変わったファイルはありません。'); return; }
        let target = typeof relArg === 'string' ? changed.find((c) => c.path === relArg) : undefined;
        if (!target) {
            if (changed.length === 1) { target = changed[0]; } else {
                const pick = await vscode.window.showQuickPick(
                    changed.map((c) => ({ label: c.path, description: c.status === 'A' ? '追加' : c.status === 'D' ? '削除' : '変更', item: c })),
                    { placeHolder: '差分を見るファイル' },
                );
                if (!pick) { return; }
                target = pick.item;
            }
        }
        const parent = await firstParent(deps, shadow, hash);
        // 両方の版を一時ファイルへ流し込む。拡張機能ホストのメモリには中身を載せない（大きな動画でも。レビュー #4）
        const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vereve-blob-'));
        try {
            const ext = path.posix.extname(target.path).replace(/[^.A-Za-z0-9]/g, '');
            const oldFile = path.join(work, `old${ext}`);
            const newFile = path.join(work, `new${ext}`);
            const oldMeta = parent && target.status !== 'A' ? await deps.writeBlob(shadow, parent, target.path, oldFile) : undefined;
            const newMeta = target.status !== 'D' ? await deps.writeBlob(shadow, hash, target.path, newFile) : undefined;
            const oldSource = oldMeta ? { file: oldFile, sha256: oldMeta.sha256 } : undefined;
            const newSource = newMeta ? { file: newFile, sha256: newMeta.sha256 } : undefined;
            const driver = selectDriver(target.path, readHead(newSource?.file ?? oldSource?.file));
            const shortHash = hash.slice(0, 7);
            if (driver.id === 'text') {
                const left = vscode.Uri.from({ scheme: BLOB_SCHEME, path: '/' + target.path, query: oldSource && parent ? parent : '' });
                const right = vscode.Uri.from({ scheme: BLOB_SCHEME, path: '/' + target.path, query: newSource ? hash : '' });
                await vscode.commands.executeCommand('vscode.diff', left, right, `${path.posix.basename(target.path)}（${shortHash} の保存）`);
                return;
            }
            await showComputed(hash, changed.length === 1, target.path, parent, shortHash, driver.label, oldSource, newSource, root);
        } finally {
            try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* OS が片付ける */ }
        }
    }));

    async function showComputed(
        hash: string, onlyFile: boolean, relPath: string, parent: string | undefined, shortHash: string, driverLabel: string,
        oldSource: DiffSource | undefined, newSource: DiffSource | undefined, root: string,
    ): Promise<void> {
        const target = { path: relPath };
        const cfg = vscode.workspace.getConfiguration();
        const timeoutSec = Math.max(5, cfg.get<number>('vereve.diff.timeoutSeconds', 120));
        const tools = resolveTools(cfg.get<string>('vereve.diff.ffmpegPath', ''));
        const cacheDir = path.join(root, MICROGIT_ROOT_NAME, 'diff-cache');
        const result = await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: `[verEve] ${path.posix.basename(target.path)} の差分を計算しています`,
            cancellable: true,
        }, async (_p, token) => {
            const ac = new AbortController();
            const sub = token.onCancellationRequested(() => ac.abort());
            try {
                return await computeDiff({ path: target.path, oldSource, newSource, cacheDir, tools, timeoutMs: timeoutSec * 1000, signal: ac.signal });
            } finally { sub.dispose(); }
        });
        lastDiff = result;
        if (result.kind !== 'error' && onlyFile) { deps.onComputed?.(hash, result); }
        deps.log(`[差分] ${target.path} @ ${shortHash}: ${result.kind} ${result.summary}`);
        view.show({
            title: `${target.path}`,
            subtitle: `${parent ? parent.slice(0, 7) : '（なし）'} → ${shortHash} の保存`,
            diff: result,
            driverLabel,
        });
    }

    // テスト用（package.json には出さない）：最後に表示した差分の結果を返す
    context.subscriptions.push(vscode.commands.registerCommand('vereve.internal.lastStructuredDiff', () => lastDiff));
    return { view, last: () => lastDiff };
}

/**
 * 履歴の一覧の要約（diffSummaries.ts）：保存 hash の relPath を、1 つ前の保存と比べた 1 行の要約。
 * 出せないとき（大きすぎる・読めない・その保存で変わっていない）は undefined。通知は出さない
 */
export async function computeSummary(deps: DiffCommandDeps, root: string, hash: string, relPath: string): Promise<string | undefined> {
    const shadow = deps.shadowPath(root);
    if (!SAFE_REV.test(hash)) { return undefined; }
    const target = (await changedFiles(deps, shadow, hash)).find((c) => c.path === relPath);
    if (!target) { return undefined; }
    const parent = await firstParent(deps, shadow, hash);
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vereve-blob-'));
    try {
        const ext = path.posix.extname(relPath).replace(/[^.A-Za-z0-9]/g, '');
        const fetch = async (rev: string, name: string): Promise<DiffSource | undefined> => {
            const size = Number((await deps.git(shadow, ['cat-file', '-s', `${rev}:${relPath}`])).trim());
            if (!(size <= SUMMARY_MAX_BYTES)) { throw new Error('大きすぎる'); }
            const file = path.join(work, `${name}${ext}`);
            const meta = await deps.writeBlob(shadow, rev, relPath, file);
            return meta ? { file, sha256: meta.sha256 } : undefined;
        };
        const oldSource = parent && target.status !== 'A' ? await fetch(parent, 'old') : undefined;
        const newSource = target.status !== 'D' ? await fetch(hash, 'new') : undefined;
        if (!oldSource && !newSource) { return undefined; }
        const d = await computeDiff({
            path: relPath, oldSource, newSource, cacheDir: path.join(root, MICROGIT_ROOT_NAME, 'diff-cache'),
            tools: resolveTools(vscode.workspace.getConfiguration().get<string>('vereve.diff.ffmpegPath', '')), timeoutMs: 30_000,
        });
        return d.kind === 'error' ? undefined : d.summary;
    } finally {
        try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* OS が片付ける */ }
    }
}

/** ffmpeg と ffprobe の場所。設定があればそれ（ffprobe は同じフォルダ）、無ければ PATH から探す */
export function resolveTools(setting: string): { ffmpegPath?: string; ffprobePath?: string } {
    const exe = process.platform === 'win32' ? '.exe' : '';
    if (setting) {
        const dir = path.dirname(setting);
        const probe = path.join(dir, `ffprobe${exe}`);
        return { ffmpegPath: fs.existsSync(setting) ? setting : undefined, ffprobePath: fs.existsSync(probe) ? probe : undefined };
    }
    const exists = (p: string) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
    return {
        ffmpegPath: findInPath('ffmpeg', process.env, process.platform, exists),
        ffprobePath: findInPath('ffprobe', process.env, process.platform, exists),
    };
}

async function pickCommit(deps: DiffCommandDeps, shadow: string): Promise<string | undefined> {
    let out = '';
    try {
        out = await deps.git(shadow, ['log', '-n', '200', '-z', '--pretty=format:%H%x01%s%x01%ct%x01%D']);
    } catch { /* まだコミットが無い */ }
    const items = out.split('\0').filter(Boolean).map((r) => {
        const [h, subject, ct, refs] = r.split('\x01');
        const tag = /tag: (mb-\d+)/.exec(refs ?? '')?.[1];
        return { label: subject || h.slice(0, 7), description: `${tag ? tag + ' ' : ''}${h.slice(0, 7)}`, detail: new Date(Number(ct) * 1000).toLocaleString(), hash: h };
    });
    if (items.length === 0) { vscode.window.showInformationMessage('[verEve] マイクロ履歴がまだありません。'); return undefined; }
    const pick = await vscode.window.showQuickPick(items, { placeHolder: '差分を見る保存（新しい順）', matchOnDescription: true });
    return pick?.hash;
}

/** 保存 1 つの差分（履歴の図で選んだとき）。message があれば、差分の代わりに見せる */
export interface CommitDiff {
    files: ChangedFile[];
    path?: string;
    diff?: StructuredDiff;
    message?: string;
}

/** 保存 hash の、ファイル relPath（無ければ最初のファイル）の差分。通知は出さない。signal で止められる */
export async function loadCommitDiff(deps: DiffCommandDeps, hash: string, relPath: string | undefined, signal: AbortSignal): Promise<CommitDiff> {
    const root = deps.rootPath();
    if (!root || !SAFE_REV.test(hash)) { return { files: [], message: 'この保存は開けません。' }; }
    const shadow = deps.shadowPath(root);
    const files = await changedFiles(deps, shadow, hash);
    const target = files.find((f) => f.path === relPath) ?? files[0];
    if (!target) { return { files, message: 'この保存で変わったファイルはありません。' }; }
    const parent = await firstParent(deps, shadow, hash);
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vereve-blob-'));
    try {
        const ext = path.posix.extname(target.path).replace(/[^.A-Za-z0-9]/g, '');
        const fetch = async (rev: string, name: string): Promise<DiffSource | undefined> => {
            if (signal.aborted) { return undefined; }
            const file = path.join(work, `${name}${ext}`);
            const meta = await deps.writeBlob(shadow, rev, target.path, file);
            return meta ? { file, sha256: meta.sha256 } : undefined;
        };
        const oldSource = parent && target.status !== 'A' ? await fetch(parent, 'old') : undefined;
        const newSource = target.status !== 'D' ? await fetch(hash, 'new') : undefined;
        if (signal.aborted) { return { files, path: target.path, message: '取り消しました。' }; }
        if (!oldSource && !newSource) { return { files, path: target.path, message: 'この版の中身を読めませんでした。' }; }
        const cfg = vscode.workspace.getConfiguration();
        const diff = await computeDiff({
            path: target.path, oldSource, newSource, signal,
            cacheDir: path.join(root, MICROGIT_ROOT_NAME, 'diff-cache'),
            tools: resolveTools(cfg.get<string>('vereve.diff.ffmpegPath', '')),
            timeoutMs: Math.max(5, cfg.get<number>('vereve.diff.timeoutSeconds', 120)) * 1000,
        });
        if (diff.kind !== 'error' && files.length === 1) { deps.onComputed?.(hash, diff); }
        return { files, path: target.path, diff, ...(diff.kind === 'error' ? { message: diff.summary } : {}) };
    } finally {
        try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* OS が片付ける */ }
    }
}

/**
 * 保存 hash のときのファイル（side が old なら 1 つ前の版）を、選んだ場所に別のファイルとして取り出す。
 * フォルダ全体を戻さずに、昔の版をふだんのアプリで開いて見比べたい人のため
 */
export async function saveVersionCopy(deps: DiffCommandDeps, hash: string, relPath: string, side: 'old' | 'new'): Promise<void> {
    const root = deps.rootPath();
    if (!root || !SAFE_REV.test(hash)) { return; }
    const shadow = deps.shadowPath(root);
    if (!(await changedFiles(deps, shadow, hash)).some((f) => f.path === relPath)) { return; }
    const rev = side === 'old' ? await firstParent(deps, shadow, hash) : hash;
    if (!rev) { return; }
    const at = new Date(Number((await deps.git(shadow, ['log', '-1', '--format=%ct', rev])).trim()) * 1000);
    const two = (n: number) => String(n).padStart(2, '0');
    const stamp = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}${two(at.getMinutes())}`;
    const ext = path.posix.extname(relPath);
    const name = `${path.posix.basename(relPath, ext)}（${stamp} の版）${ext}`;
    const dest = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(root, ...relPath.split('/').slice(0, -1), name)), title: '版のコピーを保存' });
    if (!dest || dest.scheme !== 'file') { return; }
    // 途中で失敗しても、選んだ場所にあったファイルを壊さないように、隣に書いてから置き換える
    const tmp = `${dest.fsPath}.${process.pid}.tmp`;
    try {
        if (!(await deps.writeBlob(shadow, rev, relPath, tmp))) { throw new Error('この版の中身を読めませんでした'); }
        fs.renameSync(tmp, dest.fsPath);
    } finally {
        fs.rmSync(tmp, { force: true });
    }
    const open = await vscode.window.showInformationMessage(`[verEve] ${path.basename(dest.fsPath)} に保存しました。`, 'アプリで開く', 'フォルダを開く');
    if (open === 'アプリで開く') { await vscode.env.openExternal(dest); } else if (open) { await vscode.commands.executeCommand('revealFileInOS', dest); }
}

export interface ChangedFile { path: string; status: 'A' | 'M' | 'D' }

/** その保存で変わったファイル（最初の親との差。最初の保存なら全部が追加） */
async function changedFiles(deps: DiffCommandDeps, shadow: string, hash: string): Promise<ChangedFile[]> {
    const out = await deps.git(shadow, ['diff-tree', '-r', '--root', '--no-commit-id', '--no-renames', '--name-status', '-z', hash]);
    const parts = out.split('\0').filter((x) => x !== '');
    const files: ChangedFile[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
        const st = parts[i][0];
        const p = parts[i + 1];
        if (p.startsWith(`${MICROGIT_ROOT_NAME}/`)) { continue; }
        files.push({ path: p, status: st === 'A' ? 'A' : st === 'D' ? 'D' : 'M' });
    }
    return files;
}

async function firstParent(deps: DiffCommandDeps, shadow: string, hash: string): Promise<string | undefined> {
    try {
        const out = (await deps.git(shadow, ['rev-list', '--parents', '-n', '1', hash])).trim().split(/\s+/);
        return out[1] && SAFE_REV.test(out[1]) ? out[1] : undefined;
    } catch { return undefined; }
}
