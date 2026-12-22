/**
 * 履歴の一覧に出す、差分の 1 行の要約（例：「売上：3 セル」）を貯める（docs/structured-diff-implementation.md）。VS Code に依存しない。
 *
 * - 要約が欲しいコミットを request で渡すと、1 件ずつ順番に計算し（compute は呼ぶ側が渡す）、全部終わったら onReady を 1 回呼ぶ
 * - 保存の速さに影響させない：始める前に delayMs 待ち、保存の処理中（busy が true）なら終わるまで待つ
 * - 結果はファイル（1 行に 1 件の JSON）に残し、次に開いたときは計算し直さない。コミットの中身は変わらないので、古くなることはない
 * - 計算できなかったもの（大きすぎる・対応していない）は、このセッションでは再び試さない
 */
import * as fs from 'fs';
import * as path from 'path';

/** 要約を出す形式。動画は重いので、利用者が「差分」を開いたときの結果だけを使う */
const SUMMARY_EXTS = new Set(['xlsx', 'xlsm', 'csv', 'tsv', 'docx', 'docm', 'pptx', 'pptm', 'png']);

/** 残す件数の上限 */
export const MAX_SUMMARIES = 2000;

/** 保存の記録の件名（buildMicroCommitMessage）からパスを取り出す。保存の記録でなければ undefined */
export function savedPathOf(subject: string): string | undefined {
    return /^micro: (?:\[AI\] )?saved (.+) at \S+$/.exec(subject)?.[1];
}

export function wantsSummary(relPath: string): boolean {
    const base = relPath.split('/').pop() ?? '';
    const i = base.lastIndexOf('.');
    return i > 0 && SUMMARY_EXTS.has(base.slice(i + 1).toLowerCase());
}

export interface SummaryRequest { hash: string; path: string }

export interface DiffSummariesDeps {
    /** 要約を計算する。出せなければ undefined */
    compute(req: SummaryRequest): Promise<string | undefined>;
    /** 保存の処理中か。true のあいだは始めない */
    busy(): boolean;
    /** 新しい要約がそろった（画面を更新する） */
    onReady(): void;
    delayMs?: number;
    /** 計算のしかたの版（差分ドライバの版）。変わったら、残してある要約を使わず計算し直す */
    version?: string;
}

/** 失敗したもの（例外）を試し直す回数の上限 */
const MAX_TRIES = 3;

export class DiffSummaries {
    private readonly map = new Map<string, string>();
    private readonly tried = new Map<string, number>();
    private queue: SummaryRequest[] = [];
    private running = false;
    private disposed = false;

    constructor(private readonly file: string, private readonly deps: DiffSummariesDeps) { this.load(); }

    get(hash: string): string | undefined { return this.map.get(hash); }

    /** 計算済みの要約を入れる（利用者が「差分」を開いたとき） */
    set(hash: string, summary: string): void {
        if (this.disposed || this.map.get(hash) === summary) { return; }
        this.map.delete(hash);
        this.map.set(hash, summary);
        while (this.map.size > MAX_SUMMARIES) { this.map.delete(this.map.keys().next().value!); }
        this.save();
    }

    /** まだ無いものを計算の列に入れる。前の列は置き換える（いま見えている履歴の分だけ計算する） */
    request(reqs: readonly SummaryRequest[]): void {
        if (this.disposed) { return; }
        this.queue = reqs.filter((r) => !this.map.has(r.hash) && (this.tried.get(r.hash) ?? 0) < MAX_TRIES);
        if (this.queue.length && !this.running) { void this.run(); }
    }

    dispose(): void { this.disposed = true; this.queue = []; }

    private async run(): Promise<void> {
        this.running = true;
        let found = false;
        try {
            const wait = () => new Promise<void>((r) => { setTimeout(r, this.deps.delayMs ?? 2000); });
            await wait();
            while (!this.disposed && this.queue.length) {
                if (this.deps.busy()) { await wait(); continue; }
                const req = this.queue.shift()!;
                let s: string | undefined;
                try {
                    s = await this.deps.compute(req);
                    this.tried.set(req.hash, MAX_TRIES); // 出せないと分かったものは、もう試さない
                } catch {
                    // ブランチの切り替えの途中など、そのときだけの失敗かもしれないので、次の更新でもう一度試す
                    this.tried.set(req.hash, (this.tried.get(req.hash) ?? 0) + 1);
                }
                if (this.disposed) { return; }
                if (s) { this.set(req.hash, s); found = true; }
            }
        } finally { this.running = false; }
        if (found && !this.disposed) { this.deps.onReady(); }
    }

    private load(): void {
        let text: string;
        try { text = fs.readFileSync(this.file, 'utf8'); } catch { return; }
        for (const line of text.split('\n')) {
            try {
                const [h, s, v] = JSON.parse(line) as [unknown, unknown, unknown];
                if (v !== (this.deps.version ?? '')) { continue; }
                if (typeof h === 'string' && typeof s === 'string') { this.map.set(h, s); }
            } catch { /* 壊れた行は捨てる */ }
        }
    }

    private save(): void {
        // .microgit/ はブランチごとに退避される。無いときに作り直すと、戻すときの邪魔になるので書かない
        if (!fs.existsSync(path.dirname(path.dirname(this.file)))) { return; }
        try {
            fs.mkdirSync(path.dirname(this.file), { recursive: true });
            const tmp = `${this.file}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, [...this.map].map(([h, s]) => JSON.stringify([h, s, this.deps.version ?? ''])).join('\n'));
            fs.renameSync(tmp, this.file);
        } catch { /* 残せなくても、計算し直せばよい */ }
    }
}
