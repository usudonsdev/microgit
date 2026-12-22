/**
 * 記録の対象外（親リポジトリの無視の対象：.gitignore・.git/info/exclude・core.excludesFile）を判定する
 * （総合レビュー 2026-12 の 5.12 の High）。
 *
 * 以前は無視の対象（.env など）も保存のたびに記録し、「Publish Micro History」で origin へ送っていた。
 * いまは既定で記録しない。設定 vereve.recordIgnoredFiles を true にすると、前と同じく記録する。
 * 判定は Git に任せる（`git check-ignore`。否定のパターン・下の階層の .gitignore・グローバルの設定を自前で再現しないため）。
 * 親リポジトリで追跡しているファイルは、無視のパターンに当たっても対象外にしない（check-ignore の既定と同じ。git add -f したもの）。
 *
 * VS Code に依存しない（単体テストから直接呼ぶ）。
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

/**
 * rels（親リポジトリの直下からの / 区切りの相対パス）のうち、無視の対象のものを返す。
 * Git を起動できない・リポジトリでないなど判定できないときは undefined（呼ぶ側は「対象外ではない」として扱い、ログに残す）
 * サブモジュールの中のパスが混ざると Git は 1 回の呼び出し全体を失敗にするので、そのときはフォルダごとに、そのフォルダの中で聞き直す
 */
export function checkIgnoredPaths(repoRoot: string, rels: readonly string[]): Set<string> | undefined {
    if (rels.length === 0) { return new Set(); }
    const whole = askIgnored(repoRoot, rels);
    if (whole) { return whole; }
    const byDir = new Map<string, string[]>();
    for (const r of rels) {
        const d = path.posix.dirname(r);
        const list = byDir.get(d);
        if (list) { list.push(r); } else { byDir.set(d, [r]); }
    }
    const out = new Set<string>();
    let answered = false;
    for (const [d, list] of byDir) {
        const cwd = path.join(repoRoot, ...d.split('/'));
        if (!fs.existsSync(cwd)) { continue; }
        const got = askIgnored(cwd, list.map((r) => path.posix.basename(r)));
        if (!got) { continue; }
        answered = true;
        for (const name of got) { out.add(d === '.' ? name : `${d}/${name}`); }
    }
    return answered ? out : undefined;
}

/** cwd からの相対パスについて git check-ignore に 1 回聞く。判定できなければ undefined */
function askIgnored(cwd: string, rels: readonly string[]): Set<string> | undefined {
    try {
        const out = execFileSync('git', ['-c', 'core.quotepath=false', 'check-ignore', '-z', '--stdin'], {
            cwd,
            input: rels.join('\0') + '\0',
            encoding: 'utf8',
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
        });
        return new Set(out.split('\0').filter(Boolean));
    } catch (err: unknown) {
        // 終了コード 1 は「どれも無視の対象ではない」
        const status = (err as { status?: number }).status;
        if (status === 1) { return new Set(); }
        return undefined;
    }
}

/**
 * checkIgnoredPaths の結果をパスごとに覚える（保存のたびに Git を起動しないため。同じパスは最初の 1 回だけ）。
 * .gitignore などが変わったら clear で捨てる（拡張機能はワークスペースの .gitignore の変更を見て呼ぶ）
 */
export class IgnoreCache {
    private readonly known = new Map<string, boolean>();

    constructor(
        private readonly check: (repoRoot: string, rels: readonly string[]) => Set<string> | undefined = checkIgnoredPaths,
    ) {}

    /** rels のうち無視の対象のもの。判定できなかったパスは覚えず、対象外ではないとして返す（failed に入れる） */
    filter(repoRoot: string, rels: readonly string[]): { ignored: Set<string>; failed: boolean } {
        const unknown = rels.filter((r) => !this.known.has(r));
        let failed = false;
        if (unknown.length) {
            const res = this.check(repoRoot, unknown);
            if (res === undefined) {
                failed = true;
            } else {
                for (const r of unknown) { this.known.set(r, res.has(r)); }
            }
        }
        return { ignored: new Set(rels.filter((r) => this.known.get(r) === true)), failed };
    }

    clear(): void {
        this.known.clear();
    }
}
