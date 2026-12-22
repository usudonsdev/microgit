/**
 * ワークスペースと記録（shadow の index）の差を見つけて、1 つのコミットとして残す（総合レビュー 2026-12 の 5.12 の Blocker）。
 *
 * 記録は保存のイベント（onDidSaveTextDocument）でしか起きない。ターミナルの AI エージェント・git pull・整形ツールが
 * ワークスペースのファイルを書き換えても記録されず、そのあと別のファイルを「以前と同じ中身」に戻して保存すると、
 * 過去のコミットと一致して HEAD が戻り、Overlay がワークスペースの全パスを過去の中身で書き直して、記録の無い変更が消えていた。
 *
 * 対策（docs/design-policy.md §2.1.2）：保存を記録する前と、過去へ戻る前に、記録したことのあるパスのうち、
 * ワークスペースの中身が記録（index）と違うものを探し、あれば先に 1 つのコミットとして記録する。
 * 戻る・巻き戻ることで書き換わっても、その中身は履歴から取り出せる。
 *
 * VS Code に依存しない（差分テストと単体テストから直接呼ぶ）。Git の部分は microCommit.ts の recordPathsViaGitCli。
 */
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { GitRunner, MicroCommitOutcome, recordPathsViaGitCli } from './microCommit';

/** 記録（shadow の index）の 1 パス。mode は 100644 / 100755 / 120000 など、blob は 40 桁の SHA-1 */
export type RecordedEntry = { mode: string; blob: string };

/** Git の blob のハッシュ（git hash-object と同じ。SHA-1） */
export function gitBlobHash(content: Buffer): string {
    return createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex');
}

/** `git ls-files -s -z` で shadow の index を読む（速い記録がメモリに持っていないときの代わり）。読めなければ空 */
export function readRecordedIndexViaGit(git: GitRunner, shadowRepoPath: string): Map<string, RecordedEntry> {
    const out = git.tryRun(shadowRepoPath, ['ls-files', '-s', '-z']) ?? '';
    const map = new Map<string, RecordedEntry>();
    for (const rec of out.split('\0')) {
        // <mode> <blob> <stage>\t<path>
        const m = /^(\d{6}) ([0-9a-f]{40}) (\d)\t(.+)$/s.exec(rec);
        if (m && m[3] === '0') { map.set(m[4], { mode: m[1], blob: m[2] }); }
    }
    return map;
}

/** ワークスペースのファイルの blob を、stat が変わっていなければ計算し直さないための覚え */
type HashCacheEntry = { size: number; mtimeMs: number; ctimeMs: number; ino: number; blob: string; checkedAt: number };

/**
 * ワークスペースのファイルの blob のキャッシュ。保存のたびに、記録したことのある全パスを読み直さないため。
 * stat（大きさ・更新時刻・変更時刻・inode）が覚えたときと同じで、かつ覚えた時点より RACY_MS 以上前に更新されたファイルだけ覚えを使う。
 * 覚えた直後の同じ時刻の書き換え（更新時刻の粒度より短い間の変更）を見逃さないため（Git の racy-git と同じ考え）。
 */
export class WorkspaceHashCache {
    static readonly RACY_MS = 2000;
    private readonly map = new Map<string, HashCacheEntry>();
    /** 読み直した回数（テスト・計測用） */
    hashed = 0;

    /** abs のファイルの blob。通常のファイルでなければ undefined */
    blobOf(abs: string, now: number = Date.now()): string | undefined {
        let st: fs.Stats;
        try {
            st = fs.lstatSync(abs);
        } catch {
            this.map.delete(abs);
            return undefined;
        }
        if (!st.isFile()) { this.map.delete(abs); return undefined; }
        const c = this.map.get(abs);
        if (
            c && c.size === st.size && c.mtimeMs === st.mtimeMs && c.ctimeMs === st.ctimeMs && c.ino === st.ino &&
            st.mtimeMs < c.checkedAt - WorkspaceHashCache.RACY_MS
        ) {
            return c.blob;
        }
        const blob = gitBlobHash(fs.readFileSync(abs));
        this.hashed++;
        this.map.set(abs, { size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino, blob, checkedAt: now });
        return blob;
    }
}

/** 記録と違うワークスペースのパス。added は記録に無いがワークスペースにある（以前は記録したことがある）もの */
export type DriftEntry = { rel: string; kind: 'modified' | 'added' };

export type FindDriftOptions = {
    workspaceRoot: string;
    /** いまの記録（shadow の index）。パスは / 区切り */
    recorded: ReadonlyMap<string, RecordedEntry>;
    /**
     * 記録したことはあるが、いまの記録には無いかもしれないパス（Overlay の managedFiles）。
     * 過去へ戻るとワークスペースから消されるので、ワークスペースにあれば added として残す
     */
    extraPaths?: Iterable<string>;
    /** 見ないパス（保存したそのファイル、未保存の編集があるファイル、成果物のフォルダ、安全でないパス、記録の対象外など） */
    skip?: (rel: string) => boolean;
    cache?: WorkspaceHashCache;
    /**
     * 読めないファイル（ほかのアプリが掴んでいる・大きすぎる）を知らせる。1 つ読めないだけで全体の確認をやめると、
     * ほかのファイルの記録の無い変更まで守れなくなるので、飛ばして続ける。呼ぶ側は、このパスを書き換え・削除の対象から外すこと
     */
    onUnreadable?: (rel: string, err: unknown) => void;
};

/**
 * 記録と中身が違うワークスペースのパスを返す（名前の順）。
 * ワークスペースに無いパス（消した・改名した）は返さない：削除は記録しない今の決まり（README の制限）に合わせ、
 * 消えたファイルが過去へ戻って復活しても、中身は失われないため。シンボリックリンクなど通常のファイルでないものも返さない
 */
export function findWorkspaceDrift(opts: FindDriftOptions): DriftEntry[] {
    const cache = opts.cache ?? new WorkspaceHashCache();
    const drift: DriftEntry[] = [];
    const seen = new Set<string>();
    const look = (rel: string, entry: RecordedEntry | undefined): void => {
        if (seen.has(rel)) { return; }
        seen.add(rel);
        if (opts.skip?.(rel)) { return; }
        // サブモジュール（160000）とシンボリックリンク（120000）は保存で記録しないので比べない
        if (entry && entry.mode !== '100644' && entry.mode !== '100755') { return; }
        let blob: string | undefined;
        try {
            blob = cache.blobOf(path.join(opts.workspaceRoot, ...rel.split('/')));
        } catch (err: unknown) {
            if (!opts.onUnreadable) { throw err; }
            opts.onUnreadable(rel, err);
            return;
        }
        if (blob === undefined) { return; }
        if (!entry) { drift.push({ rel, kind: 'added' }); return; }
        if (blob !== entry.blob) { drift.push({ rel, kind: 'modified' }); }
    };
    for (const [rel, entry] of opts.recorded) { look(rel, entry); }
    for (const rel of opts.extraPaths ?? []) {
        if (!opts.recorded.has(rel)) { look(rel, undefined); }
    }
    return drift.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

export type RecordDriftInput = {
    workspaceRoot: string;
    shadowRepoPath: string;
    drift: readonly DriftEntry[];
    currentTag: string;
    message: () => string;
    commitEnv: NodeJS.ProcessEnv;
};

/**
 * drift のパスのワークスペースの中身を shadow の作業ツリーへ写し、1 つのコミットとして記録する（recordPathsViaGitCli）。
 * 写すあいだに消えたファイルは飛ばす。速い記録（fastMicroCommit）を使っているときは、呼ぶ前に貯めている分を書き出し、
 * ジャーナルをチェックポイントしておくこと（ADR-0014・0015）
 */
export function recordWorkspaceDrift(git: GitRunner, input: RecordDriftInput): MicroCommitOutcome {
    const rels: string[] = [];
    for (const d of input.drift) {
        const from = path.join(input.workspaceRoot, ...d.rel.split('/'));
        const to = path.join(input.shadowRepoPath, ...d.rel.split('/'));
        let content: Buffer;
        try {
            content = fs.readFileSync(from);
        } catch {
            continue;
        }
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.writeFileSync(to, content);
        rels.push(d.rel);
    }
    return recordPathsViaGitCli(git, {
        shadowRepoPath: input.shadowRepoPath,
        relativeFilePaths: rels,
        currentTag: input.currentTag,
        message: input.message,
        commitEnv: input.commitEnv,
    });
}
