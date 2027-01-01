/**
 * 差分の計算を頼む側（拡張機能ホストから使う）。VS Code に依存しない（単体テストから呼べる）。
 * - ドライバを選び、(ドライバ, 版, 上限, 旧の中身の指紋, 新の中身の指紋) をキーにキャッシュを引く（docs/structured-diff.md §4）
 * - 無ければ一時フォルダに旧版・新版を書き、worker.ts を別プロセスで起動して計算させる。時間を超えたら kill して timeout
 * - 結果をキャッシュに書く（timeout と internal は書かない。次はもう一度試す）。キャッシュは数の上限を超えたら古いものから消す
 * 中身の指紋は sha256。同じ組み合わせの計算は 1 回で済む。
 */
import { fork } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { selectDriver } from './registry';
import { DEFAULT_LIMITS, DiffLimits, ErrorDiff, ExternalTools, StructuredDiff } from './types';
import { readHead, type WorkerRequest } from './worker';

/**
 * 版の中身を置いたファイルと、その sha256。拡張機能ホストに中身を読み込まずに頼むときに使う
 * （diffCommand.ts が shadow の blob をここへ流し込む。レビュー #4）。ファイルは頼んだ側が消す
 */
export interface DiffSource {
    file: string;
    sha256: string;
}

export interface ComputeRequest {
    path: string;
    /** 中身をメモリで渡す（小さいもの・テスト）。oldSource・newSource と一緒には使わない */
    oldBytes?: Buffer;
    newBytes?: Buffer;
    /** 中身をファイルで渡す（大きいもの。拡張機能ホストのメモリに載せない） */
    oldSource?: DiffSource;
    newSource?: DiffSource;
    /** キャッシュを置くフォルダ。無ければキャッシュしない */
    cacheDir?: string;
    limits?: Partial<DiffLimits>;
    tools?: ExternalTools;
    timeoutMs?: number;
    /** 子プロセスのメモリの上限（MB） */
    memoryMb?: number;
    /** 取り消し（利用者が通知の「キャンセル」を押した） */
    signal?: AbortSignal;
}

/** キャッシュに残す件数の上限 */
export const CACHE_MAX_ENTRIES = 300;

export function cacheKey(driverId: string, driverVersion: number, limits: DiffLimits, tools: ExternalTools, oldSha256?: string, newSha256?: string): string {
    const h = createHash('sha256');
    // ツールは場所まで入れる（ffprobe だけ後から入れた、別の ffmpeg に変えた、で古い結果を返さないため。レビュー #5）
    h.update(`${driverId}@${driverVersion}\n${JSON.stringify(limits)}\n${tools.ffmpegPath ?? '-'}\n${tools.ffprobePath ?? '-'}\n`);
    h.update(oldSha256 ?? '-');
    h.update('\n');
    h.update(newSha256 ?? '-');
    return h.digest('hex').slice(0, 40);
}

export async function computeDiff(req: ComputeRequest): Promise<StructuredDiff> {
    const limits: DiffLimits = { ...DEFAULT_LIMITS, ...(req.limits ?? {}) };
    const tools = req.tools ?? {};
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vereve-diff-'));
    try {
        // 中身をメモリで渡されたら一時ファイルに書く。ファイルで渡されたらそのまま使う（写さない）
        const ext = path.extname(req.path).replace(/[^.A-Za-z0-9]/g, '');
        const toSource = (bytes: Buffer | undefined, given: DiffSource | undefined, name: string): DiffSource | undefined => {
            if (given) { return given; }
            if (!bytes) { return undefined; }
            const file = path.join(tmpDir, `${name}${ext}`);
            fs.writeFileSync(file, bytes);
            return { file, sha256: createHash('sha256').update(bytes).digest('hex') };
        };
        const oldSrc = toSource(req.oldBytes, req.oldSource, 'old');
        const newSrc = toSource(req.newBytes, req.newSource, 'new');
        const driver = selectDriver(req.path, readHead(newSrc?.file ?? oldSrc?.file));
        const key = cacheKey(driver.id, driver.version, limits, tools, oldSrc?.sha256, newSrc?.sha256);
        const cacheFile = req.cacheDir ? path.join(req.cacheDir, `${key}.json`) : undefined;
        if (cacheFile) {
            try {
                const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as StructuredDiff;
                // パスはキーに入れていない（同じ中身なら同じ結果）。表示用に今のパスにする
                return { ...cached, path: req.path };
            } catch { /* 無い・壊れている */ }
        }
        const work = fs.mkdtempSync(path.join(tmpDir, 'work-'));
        const result = await runWorker({
            path: req.path, oldFile: oldSrc?.file, newFile: newSrc?.file, oldSha256: oldSrc?.sha256, newSha256: newSrc?.sha256,
            limits, tools, tmpDir: work,
        }, req, driver.id, driver.version);
        // エラーのうち、入力で決まるもの（上限・形式）だけキャッシュする。ツールを使うドライバのエラーは、
        // ツールの一時的な失敗やツールの入れ替えで変わりうるのでキャッシュしない（レビュー #5）
        const usesTools = driver.id === 'image' || driver.id === 'video';
        const cacheable = result.kind !== 'error' || (!usesTools && (result.reason === 'limit' || result.reason === 'format'));
        if (cacheFile && cacheable) {
            writeCache(req.cacheDir!, cacheFile, result);
        }
        return result;
    } finally {
        // Windows では、止めた ffmpeg がまだファイルを開いていて消せないことがある。消せなくても結果は返す（レビュー #10）
        try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 一時フォルダは OS が片付ける */ }
    }
}

function runWorker(wreq: WorkerRequest, req: ComputeRequest, driverId: string, driverVersion: number): Promise<StructuredDiff> {
    const status: ErrorDiff['status'] = !wreq.oldFile ? 'added' : !wreq.newFile ? 'deleted' : 'modified';
    const fail = (reason: ErrorDiff['reason'], message: string, summary: string): ErrorDiff => ({
        kind: 'error', driver: driverId, driverVersion, path: req.path, status, summary, warnings: [], reason, message,
    });
    return new Promise((resolve) => {
        const child = fork(path.join(__dirname, 'worker.js'), [], {
            execArgv: [`--max-old-space-size=${req.memoryMb ?? 2048}`],
            stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
            // 拡張機能ホストの環境変数（ELECTRON_RUN_AS_NODE を含む）を引き継ぐ。VS Code の中では process.execPath が
            // Electron なので、ELECTRON_RUN_AS_NODE=1 が無いと Node として動かない
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        });
        let done = false;
        let stderr = '';
        child.stderr?.on('data', (d: Buffer) => { if (stderr.length < 4000) { stderr += d.toString(); } });
        const finish = (r: StructuredDiff) => {
            if (done) { return; }
            done = true;
            clearTimeout(timer);
            req.signal?.removeEventListener('abort', onAbort);
            if (child.exitCode === null) {
                // まず SIGTERM（worker.ts が ffmpeg を止めてから終わる）。2 秒で終わらなければ SIGKILL
                child.kill('SIGTERM');
                setTimeout(() => { if (child.exitCode === null) { child.kill('SIGKILL'); } }, 2000).unref();
            }
            resolve(r);
        };
        const timeoutMs = req.timeoutMs ?? 120_000;
        const timer = setTimeout(() => finish(fail('timeout', `${Math.round(timeoutMs / 1000)} 秒で終わらなかった`, `時間がかかりすぎるので打ち切った（${Math.round(timeoutMs / 1000)} 秒）`)), timeoutMs);
        const onAbort = () => finish(fail('timeout', '取り消した', '取り消した'));
        if (req.signal?.aborted) { onAbort(); return; }
        req.signal?.addEventListener('abort', onAbort);
        child.on('message', (m: StructuredDiff | { fatal: string }) => {
            if ('fatal' in m) { finish(fail('internal', m.fatal, `比べられなかった（${m.fatal}）`)); return; }
            finish(m);
        });
        child.on('exit', (code, signal) => {
            if (done) { return; }
            const oom = /heap out of memory|Allocation failed/i.test(stderr);
            finish(oom
                ? fail('limit', 'メモリの上限を超えた', '大きすぎて比べられない（メモリの上限を超えた）')
                : fail('internal', `計算のプロセスが終了した（${signal ?? code}）${stderr ? `: ${stderr.slice(0, 300)}` : ''}`, '比べられなかった（計算のプロセスが異常終了した）'));
        });
        child.on('error', (err) => finish(fail('internal', err.message, `比べられなかった（${err.message}）`)));
        child.send(wreq);
    });
}

function writeCache(dir: string, file: string, result: StructuredDiff): void {
    // .microgit/ がブランチの切り替えで退避されているあいだは書かない（作り直すと、戻すときの邪魔になる）
    if (!fs.existsSync(path.dirname(dir))) { return; }
    try {
        fs.mkdirSync(dir, { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(result));
        fs.renameSync(tmp, file);
        pruneCache(dir);
    } catch { /* キャッシュに書けなくても結果は返す */ }
}

/** 数の上限を超えたら、更新時刻の古いものから消す */
export function pruneCache(dir: string, max = CACHE_MAX_ENTRIES): void {
    let files: { f: string; t: number }[];
    try {
        files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }));
    } catch { return; }
    if (files.length <= max) { return; }
    files.sort((a, b) => a.t - b.t);
    for (const { f } of files.slice(0, files.length - max)) {
        try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignore */ }
    }
}
