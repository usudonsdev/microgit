/**
 * 記録・共有（Publish）・取り込み（Fetch）・復元の中心。ブラウザでもテストでも、このクラスを同じように使う。
 *
 * 設計の正本: docs/non-engineer-drive-sharing-design.md（§3〜§5）と docs/drive-extension-design.md。
 * 形式の正本: docs/drive-extension-format.md。
 *
 * 守ること（設計 §5 の不変条件。壊すと他の人の履歴を壊しうる）:
 *   I1. 記録（scan）は共有フォルダの .microgit-history/ に書かない。利用者の文書も書き換えない（読むだけ）
 *   I2. 共有フォルダでは、自分の log/<deviceId>/ と、内容で名付けたチャンク以外を書き換えない
 *   I3. チャンクは書いた後に変更しない
 *   I4. 記録より先に、記録が参照するチャンクが共有フォルダに揃っている（publish が保証し、fetch が確かめる）
 *   I5. 読み手は、不完全な状態（チャンクが足りない記録）を壊れた履歴にせず「保留」にする
 *   I6. 履歴が無い・壊れていても、文書本体の読み書きを邪魔しない
 */
import { assemble, BlobStore, ingest, readManifest } from './blobs.js';
import { DEFAULT_CHUNKER, type ChunkerParams } from './cdc.js';
import { isHash, randomHex, sha256 } from './hash.js';
import { makeIgnoreRules, type IgnoreRules } from './ignore.js';
import type { MetaStore } from './meta.js';
import {
    CHUNKS_DIR, DEVICE_ID_RE, FORMAT_VERSION, HISTORY_DIR, LOG_DIR, RECORD_DUP_RE, RECORD_NAME_RE, SUPPORTED_FORMATS, TEAM_FILE,
    encodeJson, recordFileName, validateRecord, validateTeam,
    type Change, type SnapshotRecord, type StoredRecord, type TeamInfo,
} from './model.js';
import { joinPath, type Vfs } from './vfs.js';

export interface Settings {
    /** 利用者が足した除外のパターン（一行ずつ。ignore.ts） */
    excludes: string[];
    /** これより大きいファイルは記録しない（MB） */
    maxFileMB: number;
    /** 自動の確認の間隔（分）。chrome.alarms の最小は 0.5 分（30 秒） */
    intervalMin: number;
}

export const DEFAULT_SETTINGS: Settings = { excludes: [], maxFileMB: 100, intervalMin: 1 };

export interface IndexEntry {
    size: number;
    mtime: number;
    /** 今のフォルダの中身の版（目録のハッシュ） */
    file: string;
    /** 他の端末の記録と同じ中身だったので、自分の記録を作らなかったとき、その記録のハッシュ（設計 §4） */
    adopted?: string;
}
export type Index = Record<string, IndexEntry>;

export interface DeviceInfo { id: string; name: string }
export interface Head { seq: number; hash: string | null }

export type ErrorCode =
    | 'no-folder' | 'permission' | 'folder-missing' | 'not-writable'
    | 'no-team' | 'team-mismatch' | 'format-unsupported' | 'team-exists' | 'team-invalid'
    | 'device-conflict' | 'corrupt' | 'no-device';

/** 画面に出す理由つきの失敗。message は利用者にそのまま見せる日本語にする */
export class EngineError extends Error {
    constructor(readonly code: ErrorCode, message: string) {
        super(message);
        this.name = 'EngineError';
    }
}

export interface EngineDeps {
    meta: MetaStore;
    /** ローカルの保存場所（ブラウザでは OPFS の中のフォルダ）。共有フォルダの外（設計 §2） */
    local: Vfs;
    /** 共有フォルダ（Drive for desktop で同期しているフォルダ）。開けなければ EngineError を投げる */
    folder(): Promise<Vfs>;
    settings(): Promise<Settings>;
    /** 同じ PC の中で、記録・共有・取り込み・復元を同時に走らせないための鍵（ブラウザでは Web Locks） */
    lock?<T>(fn: () => Promise<T>): Promise<T>;
    now?(): number;
    chunker?: ChunkerParams;
    /** 長い処理の途中で呼ぶ（Service Worker が止められないよう拡張機能の API を呼ぶ。background.ts） */
    heartbeat?(): void;
}

export interface ScanResult {
    /** 作った記録のハッシュ（変更が無ければ null） */
    record: string | null;
    changes: Change[];
    /** 大きすぎて記録しなかったファイル */
    tooLarge: string[];
    /** 他の端末の記録と同じ中身だったので、自分の記録にしなかったファイル（設計 §4） */
    adopted: string[];
    /** 読んでいる途中で変わったので、次の確認に回したファイル */
    deferred: string[];
    /** 読めなかったファイル（ロック中・オンライン専用で取れないなど） */
    unreadable: string[];
    files: number;
    warning?: string;
}

export interface PublishResult {
    published: number;
    chunksWritten: number;
    chunksReused: number;
}

export interface PendingInfo { device: string; author: string; seq: number; reason: string }
export interface FetchResult {
    imported: number;
    pending: PendingInfo[];
    /** 壊れている・形が違う・書きかけなどで捨てたもの（ファイル名と理由） */
    discarded: { name: string; reason: string }[];
    warnings: string[];
}

export interface TeamStatus {
    state: 'none' | 'match' | 'not-joined' | 'mismatch' | 'unsupported' | 'invalid';
    folderTeam?: TeamInfo;
    myTeam?: TeamInfo | null;
    warnings: string[];
}

export interface Version {
    record: string;
    device: string;
    author: string;
    own: boolean;
    seq: number;
    time: string;
    op: 'put' | 'delete';
    file?: string;
    size?: number;
    reason: 'save' | 'restore';
    restoredFrom?: { file: string; record: string };
}

export interface FileSummary {
    path: string;
    versions: number;
    lastTime: string;
    lastAuthor: string;
    lastOwn: boolean;
    /** 今フォルダにあるか（この PC の索引で） */
    present: boolean;
    devices: number;
}

const K = {
    device: 'device',
    team: 'team',
    published: 'published',
    head: 'head',
    index: 'index',
} as const;

function enc(s: string): Uint8Array { return new TextEncoder().encode(s); }
function dec(b: Uint8Array): string { return new TextDecoder().decode(b); }

export class Engine {
    readonly localBlobs: BlobStore;
    private readonly chunker: ChunkerParams;

    constructor(private readonly d: EngineDeps) {
        this.localBlobs = new BlobStore(d.local, '');
        this.chunker = d.chunker ?? DEFAULT_CHUNKER;
    }

    private now(): number { return this.d.now ? this.d.now() : Date.now(); }
    private locked<T>(fn: () => Promise<T>): Promise<T> { return this.d.lock ? this.d.lock(fn) : fn(); }
    private beat(): void { this.d.heartbeat?.(); }

    // ---------------- 端末・チーム ----------------

    /** この PC の ID と名前。無ければ作る（ID は 128 ビットの乱数。端末ごとの log/<deviceId>/ の名前になる） */
    async ensureDevice(name?: string): Promise<DeviceInfo> {
        let dev = await this.d.meta.get<DeviceInfo>(K.device);
        if (!dev) {
            dev = { id: randomHex(16), name: name?.trim() || 'この PC' };
            await this.d.meta.commit([], { [K.device]: dev });
        } else if (name !== undefined && name.trim() && name.trim() !== dev.name) {
            dev = { ...dev, name: name.trim().slice(0, 100) };
            await this.d.meta.commit([], { [K.device]: dev });
        }
        return dev;
    }

    /** この PC の ID と名前。まだ無ければ null（作らない） */
    async deviceOrNull(): Promise<DeviceInfo | null> {
        return (await this.d.meta.get<DeviceInfo>(K.device)) ?? null;
    }

    async device(): Promise<DeviceInfo> {
        const dev = await this.d.meta.get<DeviceInfo>(K.device);
        if (!dev) { throw new EngineError('no-device', 'この PC の設定がまだありません。はじめの設定をしてください。'); }
        return dev;
    }

    async myTeam(): Promise<TeamInfo | null> {
        return (await this.d.meta.get<TeamInfo | null>(K.team)) ?? null;
    }

    private async readTeamFile(folder: Vfs): Promise<{ team: TeamInfo | null; error?: string; warnings: string[] }> {
        const warnings: string[] = [];
        let team: TeamInfo | null = null;
        let error: string | undefined;
        try {
            const raw = JSON.parse(dec(await folder.read(joinPath(HISTORY_DIR, TEAM_FILE))));
            const why = validateTeam(raw);
            if (why) { error = why; } else { team = raw as TeamInfo; }
        } catch (e) {
            if ((e as Error).name !== 'NotFoundError') { error = '目印のファイル（team.json）が読めない'; }
        }
        // 2 人が同時にチームを作ると、Drive が「team (1).json」を作りうる。違うチームなら知らせる
        for (const e of (await folder.list(HISTORY_DIR)) ?? []) {
            if (e.kind !== 'file' || !/^team \(\d+\)\.json$/.test(e.name)) { continue; }
            try {
                const other = JSON.parse(dec(await folder.read(joinPath(HISTORY_DIR, e.name))));
                if (!validateTeam(other) && team && other.teamId !== team.teamId) {
                    warnings.push(`共有フォルダに別のチームの目印（${e.name}「${String(other.name)}」）があります。同時に 2 人がチームを作ったようです。「${team.name}」を使ってください。`);
                }
            } catch { /* 読めない競合コピーは無視する */ }
        }
        return { team, error, warnings };
    }

    /** 共有フォルダの目印（team.json）と、この PC が参加しているチームを比べる */
    async teamStatus(): Promise<TeamStatus> {
        const folder = await this.d.folder();
        const my = await this.myTeam();
        const { team, error, warnings } = await this.readTeamFile(folder);
        if (error) { return { state: 'invalid', myTeam: my, warnings: [...warnings, error] }; }
        if (!team) { return { state: 'none', myTeam: my, warnings }; }
        if (!SUPPORTED_FORMATS.includes(team.format)) { return { state: 'unsupported', folderTeam: team, myTeam: my, warnings }; }
        if (!my) { return { state: 'not-joined', folderTeam: team, myTeam: my, warnings }; }
        if (my.teamId !== team.teamId) { return { state: 'mismatch', folderTeam: team, myTeam: my, warnings }; }
        return { state: 'match', folderTeam: team, myTeam: my, warnings };
    }

    /**
     * フォルダに書けるかを確かめる。.microgit-history/log/<deviceId>/ を作り、小さなファイルを書いて消す。
     * なぜ自分の log の中か: 不変条件 I2（自分の log 以外を書き換えない）を確かめの段階から守るため。
     */
    async checkWritable(): Promise<void> {
        const dev = await this.device();
        const folder = await this.d.folder();
        const dir = joinPath(HISTORY_DIR, LOG_DIR, dev.id);
        const probe = joinPath(dir, `.probe-${randomHex(4)}`);
        try {
            await folder.mkdirp(dir);
            await folder.write(probe, enc('ok'));
            await folder.remove(probe);
        } catch (e) {
            throw new EngineError('not-writable', `このフォルダに書き込めませんでした（${(e as Error).message}）。フォルダの共有の権限が「閲覧者」になっていないか確かめてください。`);
        }
    }

    /** 新しいチームを作り、目印（team.json）を書く。既に目印があれば作らない */
    async createTeam(name: string): Promise<TeamInfo> {
        return this.locked(async () => {
            const dev = await this.device();
            const folder = await this.d.folder();
            const cur = await this.readTeamFile(folder);
            if (cur.team || cur.error) {
                throw new EngineError('team-exists', 'このフォルダには、もうチームの目印があります。「このチームに参加する」を選んでください。');
            }
            const team: TeamInfo = {
                format: FORMAT_VERSION, type: 'vereve.team', teamId: randomHex(16),
                name: name.trim().slice(0, 100) || '共有フォルダ', created: new Date(this.now()).toISOString(), createdBy: dev.id,
            };
            await folder.mkdirp(HISTORY_DIR);
            const tmp = `.tmp-team-${randomHex(6)}`;
            await folder.write(joinPath(HISTORY_DIR, tmp), enc(JSON.stringify(team, null, 2)));
            // 一時名で書いてから改名する（書きかけの目印を他の人が読まないように）
            if (await folder.stat(joinPath(HISTORY_DIR, TEAM_FILE))) {
                await folder.remove(joinPath(HISTORY_DIR, tmp));
                throw new EngineError('team-exists', 'ほぼ同時に、ほかの人がチームを作りました。もう一度フォルダを確かめてください。');
            }
            await folder.rename(HISTORY_DIR, tmp, TEAM_FILE);
            await this.d.meta.commit([], { [K.team]: team });
            return team;
        });
    }

    /**
     * 共有フォルダの目印のチームに参加する。前に別のチームに参加していたら、共有済みの位置はチームごとなので、
     * 新しいチームでは全部が「まだ共有していない」になる（記録そのものはチームに属さないので消えない）。
     */
    async joinTeam(): Promise<TeamInfo> {
        return this.locked(async () => {
            const folder = await this.d.folder();
            const { team, error } = await this.readTeamFile(folder);
            if (error) { throw new EngineError('team-invalid', `共有フォルダの目印が壊れています（${error}）。`); }
            if (!team) { throw new EngineError('no-team', 'このフォルダには、まだチームの目印がありません。'); }
            if (!SUPPORTED_FORMATS.includes(team.format)) {
                throw new EngineError('format-unsupported', `このフォルダの履歴は新しい形式（版 ${team.format}）です。拡張機能を更新してください。`);
            }
            await this.d.meta.commit([], { [K.team]: team });
            return team;
        });
    }

    /** 書き込みの前に、目印が自分のチームと一致することを確かめる（設計 §3.1。違うフォルダに書く事故を防ぐ） */
    private async requireTeam(folder: Vfs): Promise<TeamInfo> {
        const my = await this.myTeam();
        const { team, error } = await this.readTeamFile(folder);
        if (error) { throw new EngineError('team-invalid', `共有フォルダの目印が壊れています（${error}）。書き込みをやめました。`); }
        if (!team) {
            if (!(await folder.list(HISTORY_DIR))) {
                throw new EngineError('folder-missing', '共有フォルダに履歴のフォルダ（.microgit-history）が見つかりません。フォルダが同期されているか、誤って消していないか確かめてください。');
            }
            throw new EngineError('no-team', 'このフォルダには、まだチームの目印がありません。はじめの設定でチームを作ってください。');
        }
        if (!SUPPORTED_FORMATS.includes(team.format)) {
            throw new EngineError('format-unsupported', `このフォルダの履歴は新しい形式（版 ${team.format}）です。拡張機能を更新するまで、書き込みと取り込みをしません。`);
        }
        if (!my) { throw new EngineError('no-team', 'まだチームに参加していません。はじめの設定で参加してください。'); }
        if (my.teamId !== team.teamId) {
            throw new EngineError('team-mismatch', `選んだフォルダは別のチーム（「${team.name}」）のものです。この PC は「${my.name}」に参加しています。書き込みをやめました。`);
        }
        return team;
    }

    // ---------------- 記録（保存のたび） ----------------

    /** フォルダの中を歩いて、ファイルの大きさと更新時刻を集める */
    private async walk(folder: Vfs, rules: IgnoreRules): Promise<Map<string, { size: number; mtime: number }> | null> {
        const out = new Map<string, { size: number; mtime: number }>();
        const root = await folder.list('');
        if (!root) { return null; }
        const stack: { dir: string; entries: typeof root }[] = [{ dir: '', entries: root }];
        let n = 0;
        while (stack.length) {
            const { dir, entries } = stack.pop()!;
            for (const e of entries) {
                const p = joinPath(dir, e.name);
                if (rules.ignored(p, e.kind === 'dir')) { continue; }
                if (e.kind === 'dir') {
                    const sub = await folder.list(p);
                    if (sub) { stack.push({ dir: p, entries: sub }); }
                } else {
                    const s = await folder.stat(p);
                    if (s) { out.set(p, s); }
                    if (++n % 200 === 0) { this.beat(); }
                }
            }
        }
        return out;
    }

    /** 他の端末から取り込んだ記録の、パスごとの版（中身が同じなら自分の記録にしないため） */
    private async foreignByPath(): Promise<Map<string, { puts: Map<string, string>; lastOp: 'put' | 'delete'; lastTime: string }>> {
        const map = new Map<string, { puts: Map<string, string>; lastOp: 'put' | 'delete'; lastTime: string }>();
        for (const r of await this.d.meta.allRecords()) {
            if (r.origin !== 'foreign') { continue; }
            for (const c of r.rec.changes) {
                let e = map.get(c.path);
                if (!e) { e = { puts: new Map(), lastOp: c.op, lastTime: '' }; map.set(c.path, e); }
                if (c.op === 'put') { e.puts.set(c.file, r.hash); }
                if (r.rec.time >= e.lastTime) { e.lastTime = r.rec.time; e.lastOp = c.op; }
            }
        }
        return map;
    }

    /** 保存（ファイルの中身の変化）を探して、変わった分を 1 つの記録にする */
    async scan(): Promise<ScanResult> {
        return this.locked(() => this.scanUnlocked());
    }

    private async scanUnlocked(extraRecordFields?: Partial<SnapshotRecord>): Promise<ScanResult> {
        const dev = await this.device();
        const folder = await this.d.folder();
        const settings = await this.d.settings();
        const rules = makeIgnoreRules(settings.excludes);
        const maxBytes = Math.max(1, settings.maxFileMB) * 1024 * 1024;
        const result: ScanResult = { record: null, changes: [], tooLarge: [], adopted: [], deferred: [], unreadable: [], files: 0 };

        const current = await this.walk(folder, rules);
        if (!current) {
            throw new EngineError('folder-missing', '共有フォルダが開けません。Drive for desktop が動いているか、フォルダが移動・削除されていないか確かめてください。');
        }
        const index = (await this.d.meta.get<Index>(K.index)) ?? {};
        const next: Index = {};
        const foreign = await this.foreignByPath();
        const changes: Change[] = [];

        for (const [path, st] of [...current].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
            if (st.size > maxBytes) {
                result.tooLarge.push(path);
                // 前に記録していたなら索引は残す（大きくなっただけで「消した」にしない）
                if (index[path]) { next[path] = index[path]; }
                continue;
            }
            result.files++;
            const prev = index[path];
            if (prev && prev.size === st.size && prev.mtime === st.mtime) { next[path] = prev; continue; }
            const opened = await folder.open(path);
            if (!opened) { if (prev) { next[path] = prev; } result.unreadable.push(path); continue; }
            let file: string;
            try {
                file = (await ingest(opened.blob, this.localBlobs, this.chunker)).file;
            } catch {
                if (prev) { next[path] = prev; }
                result.unreadable.push(path);
                continue;
            }
            this.beat();
            // 読んでいる途中に保存し直されていたら、半端な中身かもしれない。次の確認に回す
            const after = await folder.stat(path);
            if (!after || after.size !== opened.size || after.mtime !== opened.mtime) {
                if (prev) { next[path] = prev; }
                result.deferred.push(path);
                continue;
            }
            const entry: IndexEntry = { size: opened.size, mtime: opened.mtime, file };
            if (prev && prev.file === file) {
                // 更新時刻だけ変わった（中身は同じ）。記録しない
                next[path] = { ...entry, ...(prev.adopted ? { adopted: prev.adopted } : {}) };
                continue;
            }
            const f = foreign.get(path)?.puts.get(file);
            if (f) {
                // Drive が運んできた他の人の版。取り込み済みの記録と同じ中身なので、自分の保存にしない（設計 §4）
                next[path] = { ...entry, adopted: f };
                result.adopted.push(path);
                continue;
            }
            next[path] = entry;
            changes.push({ op: 'put', path, file, size: opened.size, mtime: opened.mtime });
        }

        // 消えたファイル
        const removed = Object.keys(index).filter((p) => !current.has(p));
        if (removed.length && current.size === 0) {
            // フォルダが空に見える: Drive for desktop が止まっている・マウントが外れた可能性が高い。消したと記録しない
            result.warning = 'フォルダが空に見えます。Drive for desktop が動いているか確かめてください（消したとは記録していません）。';
            for (const p of removed) { next[p] = index[p]; }
        } else {
            for (const p of removed.sort()) {
                if (rules.ignored(p, false)) { continue; } // 除外に足したファイルは、消したとは記録せず追跡をやめるだけ
                const fr = foreign.get(p);
                if (fr && fr.lastOp === 'delete') { result.adopted.push(p); continue; } // 他の人が消したのを Drive が運んだ
                changes.push({ op: 'delete', path: p });
            }
        }

        result.changes = changes;
        if (!changes.length) {
            await this.d.meta.commit([], { [K.index]: next });
            return result;
        }
        const stored = await this.makeRecord(dev, changes, extraRecordFields);
        await this.d.meta.commit([stored], { [K.index]: next, [K.head]: { seq: stored.rec.seq, hash: stored.hash } });
        result.record = stored.hash;
        return result;
    }

    private async makeRecord(dev: DeviceInfo, changes: Change[], extra?: Partial<SnapshotRecord>): Promise<StoredRecord> {
        const head = (await this.d.meta.get<Head>(K.head)) ?? { seq: 0, hash: null };
        const rec: SnapshotRecord = {
            format: FORMAT_VERSION, type: 'vereve.snapshot', device: dev.id, author: dev.name,
            seq: head.seq + 1, parent: head.hash, time: new Date(this.now()).toISOString(), reason: 'save',
            ...extra,
            changes,
        };
        const hash = await sha256(encodeJson(rec));
        return { hash, rec, origin: 'own', at: this.now() };
    }

    // ---------------- 共有に出す（Publish。設計 §3 の手順） ----------------

    async ownRecords(): Promise<StoredRecord[]> {
        return (await this.d.meta.allRecords()).filter((r) => r.origin === 'own').sort((a, b) => a.rec.seq - b.rec.seq);
    }

    async unpublishedCount(): Promise<number> {
        const team = await this.myTeam();
        const upTo = team ? ((await this.d.meta.get<Record<string, number>>(K.published)) ?? {})[team.teamId] ?? 0 : 0;
        return (await this.ownRecords()).filter((r) => r.rec.seq > upTo).length;
    }

    async publish(): Promise<PublishResult> {
        return this.locked(async () => {
            const dev = await this.device();
            const folder = await this.d.folder();
            const team = await this.requireTeam(folder);
            const publishedMap = (await this.d.meta.get<Record<string, number>>(K.published)) ?? {};
            const upTo = publishedMap[team.teamId] ?? 0;
            const own = await this.ownRecords();
            const todo = own.filter((r) => r.rec.seq > upTo);
            const logDir = joinPath(HISTORY_DIR, LOG_DIR, dev.id);

            // 自分の log に、自分の知らない記録があれば、同じ端末 ID を 2 台が使っている（プロフィールの複製など）
            const ownHashes = new Set(own.map((r) => r.hash));
            for (const e of (await folder.list(logDir)) ?? []) {
                const m = RECORD_NAME_RE.exec(e.name);
                if (m && !ownHashes.has(m[2])) {
                    throw new EngineError('device-conflict', 'この PC の ID が、ほかの PC と重なっています（ブラウザのプロフィールを複製した可能性）。設定の「この PC の ID を作り直す」をしてください。');
                }
            }
            const result: PublishResult = { published: 0, chunksWritten: 0, chunksReused: 0 };
            if (!todo.length) { return result; }

            // ① 共有フォルダに無いチャンク（と目録）を書く
            const shared = new BlobStore(folder, HISTORY_DIR);
            const needed = new Map<string, number>(); // ハッシュ → 大きさ
            for (const r of todo) {
                for (const c of r.rec.changes) {
                    if (c.op !== 'put' || needed.has(c.file)) { continue; }
                    const m = await readManifest(this.localBlobs, c.file);
                    if (!m) { throw new EngineError('corrupt', `この PC の履歴が壊れています（${c.path} の版が読めません）。`); }
                    const ms = await this.localBlobs.size(c.file);
                    needed.set(c.file, ms ?? 0);
                    for (const [h, n] of m.chunks) { needed.set(h, n); }
                }
            }
            const written = new Set<string>();
            for (const [h, n] of needed) {
                const have = await shared.size(h);
                if (have === n) { result.chunksReused++; continue; }
                // 無い、または大きさが違う（書きかけ・壊れ）。内容で名付けているので、正しい中身で置き換えても I3 に反しない
                const data = await this.localBlobs.getVerified(h);
                if (!data) { throw new EngineError('corrupt', 'この PC の履歴のチャンクが壊れています。'); }
                await shared.put(h, data, true);
                written.add(h);
                result.chunksWritten++;
                this.beat();
            }
            // ② 全部書けたことを確かめる（書いたものは読み直してハッシュも確かめる）
            for (const [h, n] of needed) {
                if (written.has(h)) {
                    const back = await shared.getVerified(h);
                    if (!back) { throw new EngineError('not-writable', '共有フォルダに書いたチャンクを読み直せませんでした。もう一度「共有に出す」を押してください。'); }
                } else if ((await shared.size(h)) !== n) {
                    throw new EngineError('not-writable', '共有フォルダのチャンクが揃っていません。もう一度「共有に出す」を押してください。');
                }
            }
            // ③ 記録を一時名で書いて改名する。古い順に。1 つ書くたびに共有済みの位置を進める（途中で止まっても続きから）
            await folder.mkdirp(logDir);
            for (const r of todo) {
                const name = recordFileName(r.rec.seq, r.hash);
                if (!(await folder.stat(joinPath(logDir, name)))) {
                    const tmp = `.tmp-${randomHex(6)}.part`;
                    await folder.write(joinPath(logDir, tmp), encodeJson(r.rec));
                    await folder.rename(logDir, tmp, name);
                }
                publishedMap[team.teamId] = r.rec.seq;
                await this.d.meta.commit([], { [K.published]: publishedMap });
                result.published++;
            }
            return result;
        });
    }

    // ---------------- 共有から取り込む（Fetch。設計 §3 の手順） ----------------

    /** 共有フォルダに、まだ取り込んでいない他の人の記録がいくつあるか（名前を見るだけで、中は読まない） */
    async peekIncoming(): Promise<number> {
        const dev = await this.device();
        const folder = await this.d.folder();
        let n = 0;
        for (const d of (await folder.list(joinPath(HISTORY_DIR, LOG_DIR))) ?? []) {
            if (d.kind !== 'dir' || d.name === dev.id || !DEVICE_ID_RE.test(d.name)) { continue; }
            for (const e of (await folder.list(joinPath(HISTORY_DIR, LOG_DIR, d.name))) ?? []) {
                const m = RECORD_NAME_RE.exec(e.name);
                if (m && !(await this.d.meta.hasRecord(m[2]))) { n++; }
            }
        }
        return n;
    }

    async fetch(): Promise<FetchResult> {
        return this.locked(async () => {
            const dev = await this.device();
            const folder = await this.d.folder();
            await this.requireTeam(folder);
            const shared = new BlobStore(folder, HISTORY_DIR);
            const result: FetchResult = { imported: 0, pending: [], discarded: [], warnings: [] };
            const logRoot = joinPath(HISTORY_DIR, LOG_DIR);
            const corrupt: string[] = [];

            for (const d of (await folder.list(logRoot)) ?? []) {
                if (d.kind !== 'dir' || d.name === dev.id) { continue; }
                if (!DEVICE_ID_RE.test(d.name)) { continue; } // 知らない名前のフォルダは見ない
                const dir = joinPath(logRoot, d.name);
                const entries = (await folder.list(dir)) ?? [];
                const cands: { seq: number; hash: string; name: string }[] = [];
                for (const e of entries) {
                    if (e.kind !== 'file') { continue; }
                    const m = RECORD_NAME_RE.exec(e.name);
                    if (m) { cands.push({ seq: Number(m[1]), hash: m[2], name: e.name }); continue; }
                    const dup = RECORD_DUP_RE.exec(e.name);
                    if (dup) {
                        // Drive の競合コピー。同じ中身なら黙って無視、違えば知らせる（設計 §4）
                        try {
                            const h = await sha256(await folder.read(joinPath(dir, e.name)));
                            if (h !== dup[2]) { result.warnings.push(`中身の違う重複したファイルがあります: ${d.name}/${e.name}（取り込みには使いません）`); }
                        } catch { /* 読めなければ無視 */ }
                    }
                    // 一時名（.tmp-*.part）やそれ以外の名前は、書きかけか関係の無いファイルなので見ない
                }
                cands.sort((a, b) => a.seq - b.seq);
                const importedNow = new Set<string>();
                let stalled: PendingInfo | null = null;
                for (const c of cands) {
                    if (await this.d.meta.hasRecord(c.hash)) { importedNow.add(c.hash); continue; }
                    let bytes: Uint8Array;
                    try { bytes = await folder.read(joinPath(dir, c.name)); } catch { continue; }
                    if (await sha256(bytes) !== c.hash) {
                        // 名前のハッシュと中身が合わない＝書きかけか壊れている。捨てる（Drive がまだ運んでいる途中かもしれないので、次の取り込みでまた見る）
                        result.discarded.push({ name: `${d.name}/${c.name}`, reason: '中身が名前のハッシュと合わない' });
                        continue;
                    }
                    let rec: SnapshotRecord;
                    try { rec = JSON.parse(dec(bytes)); } catch {
                        result.discarded.push({ name: `${d.name}/${c.name}`, reason: 'JSON として読めない' });
                        continue;
                    }
                    const why = validateRecord(rec);
                    if (why) { result.discarded.push({ name: `${d.name}/${c.name}`, reason: why }); continue; }
                    if (rec.device !== d.name || rec.seq !== c.seq) {
                        result.discarded.push({ name: `${d.name}/${c.name}`, reason: '置き場所と中身の端末・連番が合わない' });
                        continue;
                    }
                    if (stalled) { result.pending.push({ device: d.name, author: rec.author, seq: rec.seq, reason: '前の記録が保留中' }); continue; }
                    if (rec.parent !== null && !importedNow.has(rec.parent) && !(await this.d.meta.hasRecord(rec.parent))) {
                        stalled = { device: d.name, author: rec.author, seq: rec.seq, reason: '前の記録がまだ届いていない' };
                        result.pending.push(stalled);
                        continue;
                    }
                    // 参照先（目録とチャンク）を全部ローカルへ。1 つでも足りなければ保留（設計 §5 I5）
                    const missing = await this.pullBlobs(rec, shared, corrupt);
                    if (missing) {
                        stalled = { device: d.name, author: rec.author, seq: rec.seq, reason: missing };
                        result.pending.push(stalled);
                        continue;
                    }
                    await this.d.meta.commit([{ hash: c.hash, rec, origin: 'foreign', at: this.now() }], {});
                    importedNow.add(c.hash);
                    result.imported++;
                    this.beat();
                }
            }
            if (corrupt.length) {
                result.warnings.push(`壊れたチャンクが ${corrupt.length} 個ありました（使っていません）。Drive の同期が終わると直ることがあります。`);
            }
            return result;
        });
    }

    /** 記録が参照する目録とチャンクを、共有フォルダからローカルへ写す。足りなければその理由を返す */
    private async pullBlobs(rec: SnapshotRecord, shared: BlobStore, corrupt: string[]): Promise<string | null> {
        for (const c of rec.changes) {
            if (c.op !== 'put') { continue; }
            let m = await readManifest(this.localBlobs, c.file);
            if (!m) {
                const bytes = await shared.getVerified(c.file, corrupt);
                if (!bytes) { return `ファイル「${c.path}」の目録がまだ届いていない`; }
                await this.localBlobs.put(c.file, bytes);
                m = await readManifest(this.localBlobs, c.file);
                if (!m) { return `ファイル「${c.path}」の目録が読めない`; }
            }
            if (m.size !== c.size) { return `ファイル「${c.path}」の大きさが記録と目録で違う`; }
            for (const [h, n] of m.chunks) {
                if ((await this.localBlobs.size(h)) === n) { continue; }
                const bytes = await shared.getVerified(h, corrupt);
                if (!bytes) { return `ファイル「${c.path}」の中身（チャンク）がまだ届いていない`; }
                await this.localBlobs.put(h, bytes);
            }
        }
        return null;
    }

    // ---------------- 復元 ----------------

    /**
     * ある版をフォルダへ戻す。file が null ならファイルを消す（「戻す」の取り消しで、元々無かったとき）。
     * 戻す前に今の状態を記録する（scan）ので、戻したこと自体を取り消せる。戻した結果も記録する。
     * 戻り値の previous は、戻す前のこのパスの版（無ければ null）。取り消しはそれを restore に渡す。
     */
    async restore(path: string, file: string | null, fromRecord: string | null): Promise<{ record: string | null; previous: string | null }> {
        return this.locked(async () => {
            const dev = await this.device();
            const folder = await this.d.folder();
            if (file !== null && !isHash(file)) { throw new EngineError('corrupt', '版の名前が正しくありません。'); }
            // 先に中身を組み立てて確かめる（壊れていたらフォルダに触らない。I6）
            const blob = file ? await assemble(this.localBlobs, file).catch(() => null) : null;
            if (file && !blob) { throw new EngineError('corrupt', 'その版の中身が、この PC に揃っていません。'); }
            await this.scanUnlocked();
            const index = (await this.d.meta.get<Index>(K.index)) ?? {};
            const previous = index[path]?.file ?? null;
            if (previous === file) { return { record: null, previous }; }
            let change: Change;
            if (blob && file) {
                await folder.write(path, new Uint8Array(await blob.arrayBuffer()));
                const st = await folder.stat(path);
                if (!st) { throw new EngineError('not-writable', '戻したファイルが見つかりません。'); }
                index[path] = { size: st.size, mtime: st.mtime, file };
                change = { op: 'put', path, file, size: st.size, mtime: st.mtime };
            } else {
                await folder.remove(path);
                delete index[path];
                change = { op: 'delete', path };
            }
            const extra: Partial<SnapshotRecord> = { reason: 'restore' };
            if (file && fromRecord && isHash(fromRecord)) { extra.restoredFrom = { file, record: fromRecord }; }
            const stored = await this.makeRecord(dev, [change], extra);
            await this.d.meta.commit([stored], { [K.index]: index, [K.head]: { seq: stored.rec.seq, hash: stored.hash } });
            return { record: stored.hash, previous };
        });
    }

    // ---------------- 見るための問い合わせ（読むだけ） ----------------

    async files(): Promise<FileSummary[]> {
        const dev = await this.d.meta.get<DeviceInfo>(K.device);
        const index = (await this.d.meta.get<Index>(K.index)) ?? {};
        const map = new Map<string, FileSummary & { devs: Set<string> }>();
        for (const r of await this.d.meta.allRecords()) {
            for (const c of r.rec.changes) {
                let s = map.get(c.path);
                if (!s) {
                    s = { path: c.path, versions: 0, lastTime: '', lastAuthor: '', lastOwn: false, present: !!index[c.path], devices: 0, devs: new Set() };
                    map.set(c.path, s);
                }
                s.versions++;
                s.devs.add(r.rec.device);
                if (r.rec.time > s.lastTime) { s.lastTime = r.rec.time; s.lastAuthor = r.rec.author; s.lastOwn = r.rec.device === dev?.id; }
            }
        }
        return [...map.values()].map(({ devs, ...s }) => ({ ...s, devices: devs.size }))
            .sort((a, b) => (a.lastTime < b.lastTime ? 1 : a.lastTime > b.lastTime ? -1 : 0));
    }

    async versions(path: string): Promise<Version[]> {
        const dev = await this.d.meta.get<DeviceInfo>(K.device);
        const out: Version[] = [];
        for (const r of await this.d.meta.allRecords()) {
            for (const c of r.rec.changes) {
                if (c.path !== path) { continue; }
                out.push({
                    record: r.hash, device: r.rec.device, author: r.rec.author, own: r.rec.device === dev?.id, seq: r.rec.seq,
                    time: r.rec.time, op: c.op, file: c.op === 'put' ? c.file : undefined, size: c.op === 'put' ? c.size : undefined,
                    reason: r.rec.reason, restoredFrom: r.rec.restoredFrom,
                });
            }
        }
        return out.sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : b.seq - a.seq));
    }

    async currentFile(path: string): Promise<string | null> {
        const index = (await this.d.meta.get<Index>(K.index)) ?? {};
        return index[path]?.file ?? null;
    }

    async readVersion(file: string): Promise<Blob> {
        return assemble(this.localBlobs, file);
    }

    async lineages(): Promise<{ device: string; author: string; own: boolean; records: number; last: string }[]> {
        const dev = await this.d.meta.get<DeviceInfo>(K.device);
        const map = new Map<string, { device: string; author: string; own: boolean; records: number; last: string }>();
        for (const r of await this.d.meta.allRecords()) {
            let l = map.get(r.rec.device);
            if (!l) { l = { device: r.rec.device, author: r.rec.author, own: r.rec.device === dev?.id, records: 0, last: '' }; map.set(r.rec.device, l); }
            l.records++;
            if (r.rec.time > l.last) { l.last = r.rec.time; l.author = r.rec.author; }
        }
        return [...map.values()].sort((a, b) => Number(b.own) - Number(a.own) || a.author.localeCompare(b.author));
    }

    // ---------------- 書き出し・削除 ----------------

    /**
     * この PC の履歴を、共有フォルダと同じ並び（chunks/・log/）で別のフォルダへ書き出す。
     * なぜ同じ並びか: 書き出したものを、そのまま共有フォルダの形式の文書（drive-extension-format.md）で読めるようにするため。
     */
    async exportTo(dest: Vfs): Promise<{ records: number; blobs: number }> {
        return this.locked(async () => {
            const out = new BlobStore(dest, '');
            const recs = await this.d.meta.allRecords();
            const blobs = new Set<string>();
            for (const r of recs) {
                for (const c of r.rec.changes) {
                    if (c.op !== 'put' || blobs.has(c.file)) { continue; }
                    const m = await readManifest(this.localBlobs, c.file);
                    if (!m) { continue; }
                    blobs.add(c.file);
                    for (const [h] of m.chunks) { blobs.add(h); }
                }
            }
            for (const h of blobs) {
                if (await out.has(h)) { continue; }
                const data = await this.localBlobs.getVerified(h);
                if (data) { await out.put(h, data); }
                this.beat();
            }
            for (const r of recs) {
                await dest.write(joinPath(LOG_DIR, r.rec.device, recordFileName(r.rec.seq, r.hash)), encodeJson(r.rec));
            }
            const dev = await this.d.meta.get<DeviceInfo>(K.device);
            await dest.write('vereve-export.json', enc(JSON.stringify({
                format: FORMAT_VERSION, type: 'vereve.export', exportedAt: new Date(this.now()).toISOString(), device: dev?.id ?? null,
                records: recs.length, blobs: blobs.size,
            }, null, 2)));
            return { records: recs.length, blobs: blobs.size };
        });
    }

    /**
     * 記録済みのファイルの索引を忘れる（別のフォルダを選び直したとき）。履歴は消さない。
     * なぜ: 前のフォルダの索引のままだと、新しいフォルダを見た最初の確認で、前のフォルダのファイルを全部「消した」と記録してしまう。
     */
    async forgetIndex(): Promise<void> {
        return this.locked(async () => { await this.d.meta.commit([], { [K.index]: {} }); });
    }

    /** この PC の履歴を全部消す（共有フォルダには触らない） */
    async clearLocal(): Promise<void> {
        return this.locked(async () => {
            await this.d.meta.clear();
            await this.d.local.remove(CHUNKS_DIR, true);
        });
    }

    /**
     * 端末 ID を作り直す（プロフィールの複製で ID が重なったとき）。自分の記録は、新しい ID の記録として作り直さず、
     * 「別の端末の記録」として残す。なぜ: 記録のハッシュは端末 ID を含むので、書き換えると共有済みの記録と食い違うため。
     */
    async resetDeviceId(): Promise<DeviceInfo> {
        return this.locked(async () => {
            const old = await this.device();
            const recs = (await this.d.meta.allRecords()).filter((r) => r.origin === 'own').map((r) => ({ ...r, origin: 'foreign' as const }));
            const dev = { id: randomHex(16), name: old.name };
            const index = (await this.d.meta.get<Index>(K.index)) ?? {};
            await this.d.meta.commit(recs, { [K.device]: dev, [K.head]: { seq: 0, hash: null }, [K.published]: {}, [K.index]: index });
            return dev;
        });
    }
}
