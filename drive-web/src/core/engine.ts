/**
 * 1 つのファイルの履歴を扱う（開く・取り込む・記録する・ブランチ・上げる・戻す・採用する・取り出す・比べる）。
 * 画面と Drive の本物・見本のどちらにも依存しない（Drive は drive.ts の口だけを使う）。
 *
 * Drive に置くもの（docs/drive-web-versioning-design.md §4.2）:
 *   <ファイルのあるフォルダ>/.vereve/                 フォルダ。appProperties { vereveFolder: "1" }
 *   <ファイルのあるフォルダ>/.vereve/vereve-<ID>.json  図の情報（repo.json）。appProperties { vereveRepo: <ファイルの ID> }
 *   <ファイルのあるフォルダ>/.vereve/<層の ID>.vvl     層。appProperties { vereveLayer: <層の ID>, vereveTarget: <ファイルの ID> }
 *
 * 不変条件（破ると利用者のデータが消える）:
 *   - Drive のファイルを上書きする操作（戻す・採用・本線へ上げる）の前に、Drive の今の版が記録済みかを確かめ、
 *     記録されていなければ先に記録する（ensureRecorded）。Drive の画面で誰かが上書きした中身を、黙って消さない。
 *   - 上書きする中身は、組み立てたあとに SHA-256 を目録と照らす（layers.ts の materialize）。違えば上げない。
 */
import { isGoogleNative, type Drive, type DriveFile } from './drive.ts';
import { sha256Hex, utf8, utf8d } from './hash.ts';
import {
    buildLayer, decompose, diffManifests, indexManifest, materialize, parseLayerHeader, parseManifest, readSegment,
    type LayerHeader, type Manifest, type ObjectIndex, type ObjectReader, type SegmentDiff,
} from './layers.ts';
import { commitId, emptyRepo, MAIN, mergeRepo, parseRepo, validBranchName, type Commit, type CommitKind, type MergeResult, type Repo } from './repo.ts';
import { labelParts } from './parts.ts';

export interface ByteCache {
    get(key: string): Promise<Uint8Array | undefined>;
    put(key: string, bytes: Uint8Array): Promise<void>;
}

export class MemoryCache implements ByteCache {
    readonly map = new Map<string, Uint8Array>();
    async get(key: string): Promise<Uint8Array | undefined> { return this.map.get(key); }
    async put(key: string, bytes: Uint8Array): Promise<void> { this.map.set(key, bytes); }
}

/** 層がこれより小さければ、1 回で全部読む（チャンクごとに Range で読むより呼び出しが少ない） */
const WHOLE_LAYER_LIMIT = 8 * 1024 * 1024;
const FOLDER_PROP = 'vereveFolder';
const REPO_PROP = 'vereveRepo';
const LAYER_PROP = 'vereveLayer';
const TARGET_PROP = 'vereveTarget';
export const LAYER_MIME = 'application/octet-stream';
const REPO_MIME = 'application/json';

/** 履歴を置くフォルダに書けない（drive.file で、そのフォルダをこのアプリに許していない）。画面はフォルダを選んでもらう */
export class NeedFolderAccessError extends Error {
    readonly folderId: string;
    constructor(folderId: string, cause: unknown) {
        super('履歴を置くフォルダに書き込めませんでした。ファイルの入っているフォルダを選んで、このアプリに許可してください。');
        this.folderId = folderId;
        this.cause = cause;
    }
}

export interface DriveStatus {
    file: DriveFile;
    /** Drive の今の版が、本線の先頭として記録済みか */
    recorded: boolean;
}

export interface DiffRow extends SegmentDiff {
    label: string;
}

export interface Progress {
    (done: number, total: number, what: string): void;
}

export class Session {
    readonly drive: Drive;
    readonly cache: ByteCache;
    file: DriveFile;
    repo: Repo;
    readonly me: string;
    private folderId: string | null;
    private repoFileId: string | null;
    private readonly now: () => Date;
    private readonly headers = new Map<string, Promise<LayerHeader>>();
    private readonly manifests = new Map<string, Promise<Manifest>>();
    /** 最後の保存で、同じ名前のブランチが食い違って別の名前に移したもの（画面で知らせる） */
    lastRenamed: MergeResult['renamed'] = [];

    private constructor(drive: Drive, cache: ByteCache, file: DriveFile, me: string, folderId: string | null, repoFileId: string | null, repo: Repo, now: () => Date) {
        this.drive = drive;
        this.cache = cache;
        this.file = file;
        this.me = me;
        this.folderId = folderId;
        this.repoFileId = repoFileId;
        this.repo = repo;
        this.now = now;
    }

    static async open(drive: Drive, cache: ByteCache, fileId: string, opts: { now?: () => Date } = {}): Promise<Session> {
        const file = await drive.getFile(fileId);
        if (isGoogleNative(file.mimeType)) {
            throw new Error('Google ドキュメント・スプレッドシートなどの Google の形式は、まだ対象にしていません（Google の形式には、それぞれの版の履歴があります）。');
        }
        if (file.mimeType === 'application/vnd.google-apps.folder') { throw new Error('フォルダは開けません。ファイルを選んでください。'); }
        const me = await drive.me();
        const parent = file.parents?.[0] ?? null;
        const folder = parent ? (await drive.find({ [FOLDER_PROP]: '1' }, parent))[0] ?? null : null;
        const s = new Session(drive, cache, file, me, folder?.id ?? null, null, emptyRepo(fileId), opts.now ?? (() => new Date()));
        await s.reload();
        return s;
    }

    // ---- 図の情報（repo.json）の読み書き ----

    private async loadRemote(): Promise<Repo> {
        const found = await this.drive.find({ [REPO_PROP]: this.file.id });
        let merged = emptyRepo(this.file.id);
        for (const f of found) {
            const r = parseRepo(utf8d.decode(await this.drive.download(f.id)), this.file.id);
            merged = mergeRepo(merged, r).repo;
        }
        // 2 人が同時に最初の 1 つを作ると 2 つになりうる。いちばん古いものに書き、ほかは読むだけ（混ぜるので失われない）
        if (found.length) { this.repoFileId = found[0].id; }
        return merged;
    }

    /** Drive の repo.json を読み直して、手元の図に混ぜる */
    async reload(): Promise<void> {
        const remote = await this.loadRemote();
        this.repo = mergeRepo(remote, this.repo).repo;
    }

    private async ensureFolder(): Promise<string> {
        if (this.folderId) { return this.folderId; }
        const parent = this.file.parents?.[0];
        if (!parent) { throw new Error('このファイルの入っているフォルダが分からないため、履歴を置けません（共有アイテムのファイルは、マイドライブか共有ドライブに追加してから開いてください）。'); }
        try {
            const f = await this.drive.create({ name: '.vereve', parent, mimeType: 'application/vnd.google-apps.folder', appProperties: { [FOLDER_PROP]: '1' } });
            this.folderId = f.id;
            return f.id;
        } catch (e) {
            throw new NeedFolderAccessError(parent, e);
        }
    }

    /**
     * 図の情報を Drive に書く。書く前に読み直して混ぜ、書いたあとに読み直して、自分のコミットが残っているかを確かめる。
     * Drive には「前に読んだ版のときだけ書く」という条件付きの更新が無いため（§4.2 の罠）。
     */
    private async saveRepo(mine: string[]): Promise<void> {
        for (let attempt = 0; attempt < 4; attempt++) {
            const remote = await this.loadRemote();
            const m = mergeRepo(this.repo, remote);
            const bytes = utf8.encode(JSON.stringify(m.repo));
            if (this.repoFileId) {
                await this.drive.updateContent(this.repoFileId, bytes, REPO_MIME);
            } else {
                const folder = await this.ensureFolder();
                const f = await this.drive.create({ name: `vereve-${this.file.id}.json`, parent: folder, mimeType: REPO_MIME, appProperties: { [REPO_PROP]: this.file.id } }, bytes);
                this.repoFileId = f.id;
            }
            const check = await this.loadRemote();
            if (mine.every((id) => id in check.commits)) {
                this.repo = mergeRepo(check, m.repo).repo;
                this.lastRenamed = m.renamed;
                return;
            }
            this.repo = m.repo;
        }
        throw new Error('図の情報を保存できませんでした（ほかの人と同時に書き込んでいる可能性があります）。少し待ってからもう一度試してください。');
    }

    // ---- 層を読む ----

    readonly reader: ObjectReader = {
        get: async (hash, layerId, length) => {
            const key = `o:${hash}`;
            const cached = await this.cache.get(key);
            if (cached) { return cached; }
            const info = this.repo.layers[layerId];
            if (!info) { throw new Error(`層 ${layerId.slice(0, 7)} の置き場所が図の情報にありません`); }
            const header = await this.header(layerId);
            const at = header.objects.get(hash);
            if (!at || at[1] !== length) { throw new Error(`層 ${layerId.slice(0, 7)} に部品 ${hash.slice(0, 7)} がありません`); }
            let bytes: Uint8Array;
            if (info.bytes <= WHOLE_LAYER_LIMIT) {
                const all = await this.drive.download(info.fileId);
                for (const [h, [o, n]] of header.objects) {
                    const b = all.slice(header.dataOffset + o, header.dataOffset + o + n);
                    if ((await sha256Hex(b)) === h) { await this.cache.put(`o:${h}`, b); }
                }
                bytes = all.slice(header.dataOffset + at[0], header.dataOffset + at[0] + at[1]);
            } else {
                bytes = await this.drive.download(info.fileId, [header.dataOffset + at[0], header.dataOffset + at[0] + at[1] - 1]);
            }
            if ((await sha256Hex(bytes)) !== hash) { throw new Error(`層 ${layerId.slice(0, 7)} の部品 ${hash.slice(0, 7)} が壊れています`); }
            await this.cache.put(key, bytes);
            return bytes;
        },
    };

    private header(layerId: string): Promise<LayerHeader> {
        let p = this.headers.get(layerId);
        if (!p) {
            p = (async () => {
                const key = `h:${layerId}`;
                let b = await this.cache.get(key);
                if (!b) {
                    const info = this.repo.layers[layerId];
                    b = await this.drive.download(info.fileId, [0, info.headerLength - 1]);
                    await this.cache.put(key, b);
                }
                return parseLayerHeader(b);
            })();
            p.catch(() => this.headers.delete(layerId));
            this.headers.set(layerId, p);
        }
        return p;
    }

    manifestOf(id: string): Promise<Manifest> {
        const c = this.commit(id);
        const key = `${c.manifest.hash}@${c.manifest.layer}`;
        let p = this.manifests.get(key);
        if (!p) {
            p = (async () => {
                const b = await this.reader.get(c.manifest.hash, c.manifest.layer, c.manifest.length);
                return parseManifest(b, c.manifest.layer);
            })();
            p.catch(() => this.manifests.delete(key));
            this.manifests.set(key, p);
        }
        return p;
    }

    commit(id: string): Commit {
        const c = this.repo.commits[id];
        if (!c) { throw new Error(`版 ${id.slice(0, 7)} がありません`); }
        return c;
    }

    mainHead(): Commit | undefined {
        const id = this.repo.branches[MAIN];
        return id ? this.repo.commits[id] : undefined;
    }

    // ---- 版を足す ----

    /** 使い回せるチャンクの索引: 親と、各ブランチの先頭の目録から集める（古い版だけにあるチャンクは使い回さない。戻すときは目録ごと使い回す） */
    private async objectIndex(parents: string[]): Promise<ObjectIndex> {
        const idx: ObjectIndex = new Map();
        const ids = new Set([...parents, ...Object.values(this.repo.branches)]);
        for (const id of ids) {
            const c = this.repo.commits[id];
            if (!c) { continue; }
            indexManifest(await this.manifestOf(id), idx, c.manifest);
        }
        return idx;
    }

    private async addCommit(p: {
        parents: string[]; branch: string; kind: CommitKind; message: string; author?: string; time?: string;
        bytes?: Uint8Array; reuse?: Commit; driveRevisionId?: string;
    }): Promise<Commit> {
        let manifest: Commit['manifest'];
        let size: number;
        let sha: string;
        let added = 0;
        if (p.reuse) {
            manifest = p.reuse.manifest;
            size = p.reuse.size;
            sha = p.reuse.sha256;
        } else if (p.bytes) {
            // 同じ中身の版が親か各ブランチの先頭にあれば、目録ごと使い回す（層を書かない）
            const sha256 = await sha256Hex(p.bytes);
            const same = [...p.parents, ...Object.values(this.repo.branches)].map((id) => this.repo.commits[id]).find((c) => c && c.sha256 === sha256);
            if (same) { return this.addCommit({ ...p, bytes: undefined, reuse: same }); }
            const d = await decompose(p.bytes);
            const idx = await this.objectIndex(p.parents);
            const built = await buildLayer(d, idx);
            let layer: string;
            if (built.layerId && built.bytes) {
                layer = built.layerId;
                if (!this.repo.layers[layer]) {
                    const folder = await this.ensureFolder();
                    const f = await this.drive.create({ name: `${layer}.vvl`, parent: folder, mimeType: LAYER_MIME, appProperties: { [LAYER_PROP]: layer, [TARGET_PROP]: this.file.id } }, built.bytes);
                    this.repo.layers[layer] = { fileId: f.id, headerLength: built.headerLength, bytes: built.bytes.length };
                    // 書いた層は手元にもある。次に読むときに Drive から読み直さない
                    await this.cache.put(`h:${layer}`, built.bytes.slice(0, built.headerLength));
                }
                added = built.newBytes;
            } else {
                layer = idx.get(built.manifestHash)![0];
            }
            manifest = { hash: built.manifestHash, layer, length: built.manifestLength };
            size = d.size;
            sha = d.sha256;
        } else {
            throw new Error('中身がありません');
        }
        const body: Omit<Commit, 'id'> = {
            parents: p.parents, branch: p.branch, kind: p.kind, message: p.message,
            author: p.author ?? this.me, time: p.time ?? this.now().toISOString(),
            manifest, size, sha256: sha, added,
            ...(p.driveRevisionId ? { driveRevisionId: p.driveRevisionId } : {}),
        };
        const id = await commitId(body);
        const c: Commit = { id, ...body };
        this.repo.commits[id] = c;
        this.repo.branches[p.branch] = id;
        return c;
    }

    /** Drive の今の版が記録済みか */
    async status(): Promise<DriveStatus> {
        this.file = await this.drive.getFile(this.file.id);
        const head = this.mainHead();
        return { file: this.file, recorded: !!head && !!this.file.headRevisionId && head.driveRevisionId === this.file.headRevisionId };
    }

    /**
     * まだ何も記録していないファイルで、Drive に残っている版（ふつう 30 日分）を古い順に取り込む。
     * 取り込めなかった版（Drive が消した直後など）は飛ばして数を返す。
     */
    async importRevisions(progress?: Progress): Promise<{ imported: number; skipped: number }> {
        if (this.mainHead()) { throw new Error('すでに記録があります。Drive の版の取り込みは、最初の 1 回だけです。'); }
        const revs = await this.drive.listRevisions(this.file.id);
        let parent: string[] = [];
        let imported = 0;
        let skipped = 0;
        const mine: string[] = [];
        for (let i = 0; i < revs.length; i++) {
            const r = revs[i];
            progress?.(i, revs.length, `Drive の版 ${i + 1} / ${revs.length} を取り込んでいます`);
            let bytes: Uint8Array;
            try {
                bytes = await this.drive.downloadRevision(this.file.id, r.id);
            } catch {
                skipped++;
                continue;
            }
            const c = await this.addCommit({
                parents: parent, branch: MAIN, kind: 'import', message: 'Drive に残っていた版',
                author: r.author ?? '（不明）', time: r.modifiedTime, bytes, driveRevisionId: r.id,
            });
            mine.push(c.id);
            parent = [c.id];
            imported++;
        }
        progress?.(revs.length, revs.length, '図の情報を保存しています');
        if (mine.length) { await this.saveRepo(mine); }
        return { imported, skipped };
    }

    /** Drive の今の版を、本線の新しい版として記録する。記録済みなら null */
    async record(message: string): Promise<Commit | null> {
        const st = await this.status();
        if (st.recorded) { return null; }
        const bytes = await this.drive.download(this.file.id);
        const head = this.mainHead();
        const revs = await this.drive.listRevisions(this.file.id);
        const last = revs[revs.length - 1];
        const author = last && last.id === this.file.headRevisionId ? last.author : undefined;
        const c = await this.addCommit({
            parents: head ? [head.id] : [], branch: MAIN, kind: 'record', message: message || '版を残す',
            author, bytes, driveRevisionId: this.file.headRevisionId,
        });
        await this.saveRepo([c.id]);
        return c;
    }

    private async ensureRecorded(): Promise<Commit | null> {
        return this.record('記録していなかった Drive の変更（上書きの前に自動で記録）');
    }

    async createBranch(name: string, at: string): Promise<void> {
        if (!validBranchName(name)) { throw new Error('ブランチの名前に使えない文字があります（~ ^ : ? * [ \\ と制御文字、60 文字まで）'); }
        if (name in this.repo.branches) { throw new Error(`「${name}」というブランチはもうあります`); }
        this.commit(at);
        this.repo.branches[name] = at;
        await this.saveRepo([]);
    }

    /** 手元のファイルを、ブランチの新しい版として上げる。本線なら Drive のファイルも差し替える */
    async commitFile(branch: string, bytes: Uint8Array, message: string): Promise<Commit> {
        if (!(branch in this.repo.branches)) { throw new Error(`ブランチ「${branch}」がありません`); }
        if (branch === MAIN) { return this.writeMain(bytes, [], 'upload', message || 'ファイルを上げた'); }
        const c = await this.addCommit({ parents: [this.repo.branches[branch]], branch, kind: 'upload', message: message || 'ファイルを上げた', bytes });
        await this.saveRepo([c.id]);
        return c;
    }

    /** 本線に書く共通の手順: 記録していない変更を先に記録 → Drive を差し替え → 本線の版を足す */
    private async writeMain(bytes: Uint8Array, extraParents: string[], kind: CommitKind, message: string, reuse?: Commit): Promise<Commit> {
        await this.ensureRecorded();
        const head = this.mainHead();
        if (head && head.sha256 === (await sha256Hex(bytes)) && extraParents.length === 0) {
            throw new Error('Drive の今の中身と同じです。変えることはありません。');
        }
        this.file = await this.drive.updateContent(this.file.id, bytes, this.file.mimeType);
        const c = await this.addCommit({
            parents: [...(head ? [head.id] : []), ...extraParents], branch: MAIN, kind, message,
            bytes: reuse ? undefined : bytes, reuse, driveRevisionId: this.file.headRevisionId,
        });
        await this.saveRepo([c.id]);
        return c;
    }

    /** 前の版の中身を、本線の新しい版として Drive に上げる（今の版は消えない） */
    async restore(id: string): Promise<Commit> {
        const target = this.commit(id);
        const bytes = await this.materialize(id);
        return this.writeMain(bytes, [], 'restore', `${id.slice(0, 7)} の版に戻した`, target);
    }

    /** ブランチの先頭の中身を本線に採用する（中身を混ぜない。そのブランチの中身にする） */
    async adopt(branch: string): Promise<Commit> {
        if (branch === MAIN) { throw new Error('本線は本線に採用できません'); }
        const bid = this.repo.branches[branch];
        if (!bid) { throw new Error(`ブランチ「${branch}」がありません`); }
        const bytes = await this.materialize(bid);
        return this.writeMain(bytes, [bid], 'adopt', `ブランチ「${branch}」を本線に採用した`, this.commit(bid));
    }

    async materialize(id: string): Promise<Uint8Array> {
        return materialize(await this.manifestOf(id), this.reader);
    }

    /** 版を、比べる相手（省略時は最初の親）と部品ごとに比べる */
    async diff(id: string, base?: string): Promise<{ base: Commit | null; rows: DiffRow[] }> {
        const c = this.commit(id);
        const b = base ?? c.parents[0];
        const after = await this.manifestOf(c.id);
        const before = b ? await this.manifestOf(b) : null;
        const rows = diffManifests(before, after);
        const labels = await labelParts(after, before, (s) => readSegment(s, this.reader));
        return { base: b ? this.commit(b) : null, rows: rows.map((r) => ({ ...r, label: labels.get(r.name) ?? r.name })) };
    }

    /** 層の合計（Drive の容量に数える量。記事と画面の「丸ごと持つ場合との比べ」） */
    storage(): { layers: number; whole: number } {
        let layers = 0;
        for (const l of Object.values(this.repo.layers)) { layers += l.bytes; }
        // Drive の版で持つと、どの版も丸ごと 1 つ分を数える（戻す・採用も、Drive には新しい版が丸ごと積まれる）
        let whole = 0;
        for (const c of Object.values(this.repo.commits)) { whole += c.size; }
        return { layers, whole };
    }
}
