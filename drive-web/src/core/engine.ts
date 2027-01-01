/**
 * 1 つのファイルの履歴を扱う（開く・取り込む・記録する・ブランチ・上げる・戻す・採用する・取り出す・比べる）。
 * 画面と Drive の本物・見本のどちらにも依存しない（Drive は drive.ts の口だけを使う）。
 *
 * Drive に置くもの（docs/drive-web-versioning-design.md §4.2）:
 *   <ファイルのあるフォルダ>/.vereve/                 フォルダ。appProperties { vereveFolder: "1" }
 *   <ファイルのあるフォルダ>/.vereve/vereve-<ID>-<書き手>.json  図の情報（repo.json）。書き手ごとに 1 つ。
 *                                                     appProperties { vereveRepo: <ファイルの ID>, vereveWriter: <書き手の鍵> }
 *   <ファイルのあるフォルダ>/.vereve/<層の ID>.vvl     層。appProperties { vereveLayer: <層の ID>, vereveTarget: <ファイルの ID> }
 *
 * 不変条件（破ると利用者のデータが消える）:
 *   - Drive のファイルを上書きする操作（戻す・採用・本線へ上げる）の前に、Drive の今の版が記録済みかを確かめ、
 *     記録されていなければ先に記録する（ensureRecorded）。Drive の画面で誰かが上書きした中身を、黙って消さない。
 *   - 上書きする中身は、組み立てたあとに SHA-256 を目録と照らす（layers.ts の materialize）。違えば上げない。
 *   - 図の情報は、書き手ごとの自分のファイルにだけ書く。人のファイルは読むだけ（Drive に条件付きの更新が無いので、
 *     同じファイルを 2 人が書くと、後から書いたほうが先の人の版を消す）。読むときは全部を混ぜる。
 *   - 層・キャッシュ・図の情報から読んだものは、使う前に中身のハッシュで確かめる（人の書いた図の情報を信じない）。
 */
import { isGoogleNative, type Drive, type DriveFile } from './drive.ts';
import { sha256Hex, utf8, utf8d } from './hash.ts';
import {
    buildLayer, decompose, diffManifests, indexManifest, materialize, parseLayerHeader, parseManifest, readSegment, MAX_MANIFEST_DEPTH,
    type LayerHeader, type Manifest, type ManifestRef, type ObjectIndex, type ObjectReader, type SegmentDiff, type SegmentRef,
} from './layers.ts';
import { commitId, emptyRepo, isAncestor, MAIN, mergeRepo, own, parseRepo, validBranchName, type Commit, type CommitKind, type MergeResult, type Repo } from './repo.ts';
import { labelParts, readXml, relations, relsOf, slideOrder } from './parts.ts';
import { parseDocument } from './docx.ts';
import { diffSlides, parseSlide, slideTitle, type Slide, type SlideChange } from './pptx.ts';
import { blockDiff, type BlockChange } from './textdiff.ts';
import { diffAudio, isAudioFile, type AudioDecoder, type AudioDiff } from './audio.ts';
import { diffVideo, isVideoFile, type VideoDiff, type VideoOpener } from './video.ts';
import { diffSheet, parseSheet, parseSharedStrings, type CellChange } from './xlsx.ts';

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
const WRITER_PROP = 'vereveWriter';
const LAYER_PROP = 'vereveLayer';
const TARGET_PROP = 'vereveTarget';
export const LAYER_MIME = 'application/octet-stream';
const REPO_MIME = 'application/json';

/** 履歴を置くフォルダ（.vereve）を、ファイルの入っているフォルダに作れない（そのフォルダの編集の権限が無い） */
export class NeedFolderAccessError extends Error {
    readonly folderId: string;
    constructor(folderId: string, cause: unknown) {
        super('履歴を置くフォルダ（.vereve）を作れませんでした。ファイルの入っているフォルダの編集の権限が要ります（フォルダの持ち主に頼むか、ファイルを自分のフォルダにコピーしてください）。');
        this.folderId = folderId;
        this.cause = cause;
    }
}

export interface DriveStatus {
    file: DriveFile;
    /** Drive の今の版が、本線の先頭として記録済みか */
    recorded: boolean;
}

/** 読めなかった図の情報のファイル（壊れている・形が違う・読めない）。画面で知らせ、ほかのファイルは読み続ける */
export interface UnreadableRepo {
    fileId: string;
    name: string;
    reason: string;
}

function randomWriter(): string {
    return [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export interface TreeRow {
    name: string;
    label: string;
    size: number;
    /** この部品を最後に変えた版 */
    last: Commit;
}

export interface LayerUse {
    layerId: string;
    /** この版がこの層から読むバイト数 */
    bytes: number;
    /** 層のファイルの大きさ */
    layerBytes: number;
    /** この層を作った版（分からなければ null） */
    by: Commit | null;
}

/** Excel のシート 1 枚のセルの差分 */
export interface SheetDiff {
    /** ZIP の中の部品の名前（xl/worksheets/sheet2.xml） */
    part: string;
    label: string;
    changes: CellChange[];
    insertedRows: number[];
    deletedRows: number[];
}

/** Word・PowerPoint の中身の差分（設計 §5.2・§5.3） */
export type DocumentDiff =
    | { kind: 'docx'; changes: BlockChange[]; beforeBlocks: number; afterBlocks: number }
    | { kind: 'pptx'; slides: SlideChange[]; beforeSlides: number; afterSlides: number };

const SHEET_PART = /^xl\/worksheets\/[^/]+\.xml$/;
const SST_PART = 'xl/sharedStrings.xml';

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
    /** 自分（この書き手）の図の情報のファイル。まだ無ければ null */
    private repoFileId: string | null = null;
    /** 書き手の鍵。画面はブラウザごとに 1 つを localStorage に持つ（app.ts）。省略すると開くたびに新しい鍵 */
    readonly writer: string;
    private readonly now: () => Date;
    private readonly headers = new Map<string, Promise<LayerHeader>>();
    private readonly manifests = new Map<string, Promise<Manifest>>();
    /** 音声の差分（デコードと対応付けに 1 秒近くかかるので、同じ組は覚える） */
    private readonly audioDiffs = new Map<string, Promise<AudioDiff>>();
    private readonly videoDiffs = new Map<string, Promise<VideoDiff>>();
    /** 最後の保存で、同じ名前のブランチが食い違って別の名前に移したもの（画面で知らせる） */
    lastRenamed: MergeResult['renamed'] = [];
    /** 最後に読んだとき、読めなかった図の情報のファイル */
    unreadable: UnreadableRepo[] = [];

    private constructor(drive: Drive, cache: ByteCache, file: DriveFile, me: string, folderId: string | null, writer: string, repo: Repo, now: () => Date) {
        this.drive = drive;
        this.cache = cache;
        this.file = file;
        this.me = me;
        this.folderId = folderId;
        this.writer = writer;
        this.repo = repo;
        this.now = now;
    }

    static async open(drive: Drive, cache: ByteCache, fileId: string, opts: { now?: () => Date; writer?: string } = {}): Promise<Session> {
        const file = await drive.getFile(fileId);
        if (isGoogleNative(file.mimeType)) {
            throw new Error('Google ドキュメント・スプレッドシートなどの Google の形式は、まだ対象にしていません（Google の形式には、それぞれの版の履歴があります）。');
        }
        if (file.mimeType === 'application/vnd.google-apps.folder') { throw new Error('フォルダは開けません。ファイルを選んでください。'); }
        const me = await drive.me();
        const s = new Session(drive, cache, file, me, null, opts.writer ?? randomWriter(), emptyRepo(fileId), opts.now ?? (() => new Date()));
        await s.reload();
        return s;
    }

    // ---- 図の情報（repo.json）の読み書き ----

    private async readRepoFile(id: string): Promise<Repo> {
        return parseRepo(utf8d.decode(await this.drive.download(id)), this.file.id);
    }

    /**
     * このファイルの図の情報を全部読んで混ぜる。1 つが壊れていても、ほかは読む（壊れたものは unreadable で知らせる）。
     * 自分の書くファイルは、読めた自分のファイルのうち最初のもの。自分のファイルが読めなければ書かない
     * （読めないまま上書きすると、そこにしか無い自分の版を消しうる）。次の保存で新しいファイルを作る。
     */
    private async loadRemote(): Promise<Repo> {
        // 探すのは、ファイルの入っているフォルダの .vereve の中だけ（権限が drive（全部）なので、場所を絞らないと Drive 全体から拾う。
        // ほかの場所に置かれた、同じファイルを名乗る図の情報を混ぜない）。.vereve が 2 つできていたら（同時に作った）両方を見る
        const parent = this.file.parents?.[0];
        const folders = parent ? await this.drive.find({ [FOLDER_PROP]: '1' }, parent) : [];
        if (!this.folderId && folders[0]) { this.folderId = folders[0].id; }
        const found: DriveFile[] = [];
        for (const f of folders) { found.push(...await this.drive.find({ [REPO_PROP]: this.file.id }, f.id)); }
        let merged = emptyRepo(this.file.id);
        const unreadable: UnreadableRepo[] = [];
        let mine: string | null = null;
        for (const f of found) {
            try {
                merged = mergeRepo(merged, await this.readRepoFile(f.id)).repo;
                if (!mine && f.appProperties?.[WRITER_PROP] === this.writer) { mine = f.id; }
            } catch (e) {
                unreadable.push({ fileId: f.id, name: f.name, reason: e instanceof Error ? e.message : String(e) });
            }
        }
        this.repoFileId = mine;
        this.unreadable = unreadable;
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
     * 図の情報を Drive に書く。書くのは自分（この書き手）のファイルだけ。
     * 人のファイルは書き換えないので、2 人が同時に保存しても、どちらの版も消えない（読むときに混ぜる）。
     * 書いたあとに自分のファイルを読み直して、足した版が残り、どれかのブランチから辿れるかを確かめる
     * （同じブラウザの 2 つのタブは同じ書き手なので、そこでは上書きがありうる。そのときはやり直す）。
     * mine: この保存で足した版。branches: この保存で作ったブランチ（名前が食い違って別の名前に移ってもよい）。
     */
    private async saveRepo(mine: string[], branches: string[] = []): Promise<void> {
        for (let attempt = 0; attempt < 4; attempt++) {
            const remote = await this.loadRemote();
            const m = mergeRepo(this.repo, remote);
            const bytes = utf8.encode(JSON.stringify(m.repo));
            if (this.repoFileId) {
                await this.drive.updateContent(this.repoFileId, bytes, REPO_MIME);
            } else {
                const folder = await this.ensureFolder();
                const f = await this.drive.create({
                    name: `vereve-${this.file.id}-${this.writer}.json`, parent: folder, mimeType: REPO_MIME,
                    appProperties: { [REPO_PROP]: this.file.id, [WRITER_PROP]: this.writer },
                }, bytes);
                this.repoFileId = f.id;
            }
            let check: Repo | null = null;
            try { check = await this.readRepoFile(this.repoFileId); } catch { /* 読み直せなければ、やり直す */ }
            if (check && this.contains(check, mine, branches)) {
                this.repo = mergeRepo(m.repo, check).repo;
                this.lastRenamed = m.renamed;
                return;
            }
            this.repo = m.repo;
        }
        throw new Error('図の情報を保存できませんでした（同じブラウザのほかのタブと同時に書き込んでいる可能性があります）。少し待ってからもう一度試してください。');
    }

    /** 足した版がすべて残り、どれかのブランチの先頭から辿れ、作ったブランチがあるか */
    private contains(r: Repo, mine: string[], branches: string[]): boolean {
        const heads = Object.values(r.branches);
        const names = Object.keys(r.branches);
        return mine.every((id) => own(r.commits, id) && heads.some((h) => isAncestor(r, id, h)))
            && branches.every((b) => names.some((n) => n === b || n.startsWith(`${b}~`)));
    }

    // ---- 層を読む ----

    readonly reader: ObjectReader = {
        get: async (hash, layerId, length) => {
            const key = `o:${hash}`;
            // キャッシュ（IndexedDB）も確かめる。ほかのタブ・古い版・壊れた書き込みが入っていても使わない
            const cached = await this.cache.get(key);
            if (cached && (await sha256Hex(cached)) === hash) { return cached; }
            const info = own(this.repo.layers, layerId) ? this.repo.layers[layerId] : undefined;
            if (!info) { throw new Error(`層 ${layerId.slice(0, 7)} の置き場所が図の情報にありません`); }
            const header = await this.header(layerId);
            const at = header.objects.get(hash);
            if (!at || at[1] !== length) { throw new Error(`層 ${layerId.slice(0, 7)} に部品 ${hash.slice(0, 7)} がありません`); }
            let bytes: Uint8Array;
            if (info.bytes <= WHOLE_LAYER_LIMIT) {
                const all = await this.drive.download(info.fileId);
                // 丸ごと読んだときは、層の ID（層全体の SHA-256）と照らせる。違えば、図の情報が別のファイルを指している
                if ((await sha256Hex(all)) !== layerId) {
                    this.headers.delete(`${info.fileId}:${layerId}`);
                    throw new Error(`層 ${layerId.slice(0, 7)} の中身が ID と合いません（図の情報が別のファイルを指しています）`);
                }
                for (const [h, [o, n]] of header.objects) {
                    const b = all.slice(header.dataOffset + o, header.dataOffset + o + n);
                    if ((await sha256Hex(b)) === h) { await this.cache.put(`o:${h}`, b); }
                }
                bytes = all.slice(header.dataOffset + at[0], header.dataOffset + at[0] + at[1]);
            } else {
                bytes = await this.drive.download(info.fileId, [header.dataOffset + at[0], header.dataOffset + at[0] + at[1] - 1]);
            }
            if ((await sha256Hex(bytes)) !== hash) {
                this.headers.delete(`${info.fileId}:${layerId}`);
                throw new Error(`層 ${layerId.slice(0, 7)} の部品 ${hash.slice(0, 7)} が壊れています`);
            }
            await this.cache.put(key, bytes);
            return bytes;
        },
    };

    /**
     * 層の頭（見出し）。キャッシュの鍵は「層のファイルの ID:層の ID」。図の情報が層の ID に別のファイルを結び付けても、
     * 正しいファイルから読んだ頭と混ざらない。読み取りに成功してからキャッシュに入れる。
     * 頭そのものは層の ID と照らせない（ID は層全体のハッシュ）。中の部品は読むたびにハッシュで確かめる。
     */
    private header(layerId: string): Promise<LayerHeader> {
        const info = own(this.repo.layers, layerId) ? this.repo.layers[layerId] : undefined;
        if (!info) { return Promise.reject(new Error(`層 ${layerId.slice(0, 7)} の置き場所が図の情報にありません`)); }
        const key = `${info.fileId}:${layerId}`;
        let p = this.headers.get(key);
        if (!p) {
            p = (async () => {
                const ck = `h:${key}`;
                const cached = await this.cache.get(ck);
                if (cached) {
                    try { return parseLayerHeader(cached); } catch { /* 壊れたキャッシュは読み直す */ }
                }
                const b = await this.drive.download(info.fileId, [0, info.headerLength - 1]);
                const parsed = parseLayerHeader(b);
                await this.cache.put(ck, b);
                return parsed;
            })();
            p.catch(() => this.headers.delete(key));
            this.headers.set(key, p);
        }
        return p;
    }

    async manifestOf(id: string): Promise<Manifest> {
        const c = this.commit(id);
        const m = await this.manifestAt(c.manifest);
        // 版の欄（大きさ・SHA-256）と目録が食い違えば、目録を信じない（取り出した中身はこの SHA-256 で確かめる）
        if (m.sha256 !== c.sha256 || m.size !== c.size) { throw new Error(`版 ${c.id.slice(0, 7)} の目録が版の情報と合いません`); }
        return m;
    }

    /**
     * 目録を読んで展開する。重ねた目録（format 2）は元の目録をここから読む（同じ元を何度も読まないよう、目録の場所ごとに覚える）。
     * たどる段の数は parseManifest が MAX_MANIFEST_DEPTH までに抑える。
     */
    private manifestAt(ref: ManifestRef, depthLeft = MAX_MANIFEST_DEPTH): Promise<Manifest> {
        const key = `${ref.hash}@${ref.layer}`;
        let p = this.manifests.get(key);
        if (!p) {
            p = (async () => {
                const b = await this.reader.get(ref.hash, ref.layer, ref.length);
                return parseManifest(b, ref.layer, (r) => this.manifestAt(r, depthLeft - 1), depthLeft);
            })();
            p.catch(() => this.manifests.delete(key));
            this.manifests.set(key, p);
        }
        return p;
    }

    commit(id: string): Commit {
        const c = own(this.repo.commits, id) ? this.repo.commits[id] : undefined;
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
            const c = own(this.repo.commits, id) ? this.repo.commits[id] : undefined;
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
            // 目録は最初の親の目録に重ねる（変わった部品だけを書く。設計 §4.3）
            const first = p.parents[0] && own(this.repo.commits, p.parents[0]) ? this.repo.commits[p.parents[0]] : undefined;
            const base = first ? { manifest: await this.manifestOf(first.id), ref: first.manifest } : undefined;
            const built = await buildLayer(d, idx, base);
            let layer: string;
            if (built.layerId && built.bytes) {
                layer = built.layerId;
                if (!own(this.repo.layers, layer)) {
                    const folder = await this.ensureFolder();
                    // 取り込みが途中で止まったあとのやり直しでは、同じ層がもう Drive にある。二重に作らない
                    // （読むときは中身をハッシュで確かめるので、同じ名前の別物を掴んでも黙って壊れはしない）
                    const existing = (await this.drive.find({ [LAYER_PROP]: layer, [TARGET_PROP]: this.file.id }, folder))
                        .find((x) => x.size === undefined || Number(x.size) === built.bytes!.length);
                    const f = existing ?? await this.drive.create({ name: `${layer}.vvl`, parent: folder, mimeType: LAYER_MIME, appProperties: { [LAYER_PROP]: layer, [TARGET_PROP]: this.file.id } }, built.bytes);
                    this.repo.layers[layer] = { fileId: f.id, headerLength: built.headerLength, bytes: built.bytes.length };
                    // 書いた層は手元にもある。次に読むときに Drive から読み直さない
                    await this.cache.put(`h:${f.id}:${layer}`, built.bytes.slice(0, built.headerLength));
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
        // 版の ID を決めてから、その版の中身を読む。今の中身を読むと、間に誰かが上書きしたとき、
        // 版の ID と中身が食い違って記録される（その版を記録済みと見なし、中身の版を取りこぼす）
        const revId = this.file.headRevisionId;
        const bytes = revId ? await this.drive.downloadRevision(this.file.id, revId) : await this.drive.download(this.file.id);
        const head = this.mainHead();
        const revs = await this.drive.listRevisions(this.file.id);
        const author = revs.find((r) => r.id === revId)?.author;
        const c = await this.addCommit({
            parents: head ? [head.id] : [], branch: MAIN, kind: 'record', message: message || '版を残す',
            author, bytes, driveRevisionId: revId,
        });
        await this.saveRepo([c.id]);
        return c;
    }

    private async ensureRecorded(): Promise<Commit | null> {
        return this.record('記録していなかった Drive の変更（上書きの前に自動で記録）');
    }

    async createBranch(name: string, at: string): Promise<void> {
        if (!validBranchName(name)) { throw new Error('ブランチの名前に使えない文字があります（~ ^ : ? * [ \\ と制御文字、60 文字まで）'); }
        if (own(this.repo.branches, name)) { throw new Error(`「${name}」というブランチはもうあります`); }
        this.commit(at);
        this.repo.branches[name] = at;
        await this.saveRepo([], [name]);
    }

    /** 手元のファイルを、ブランチの新しい版として上げる。本線なら Drive のファイルも差し替える */
    async commitFile(branch: string, bytes: Uint8Array, message: string): Promise<Commit> {
        if (!own(this.repo.branches, branch)) { throw new Error(`ブランチ「${branch}」がありません`); }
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
        // 記録してから差し替えるまでの間に、Drive の画面で誰かが上書きしていないかを、差し替える直前にもう一度見る。
        // Drive の更新には「この版のときだけ」という条件が付けられないので、この確認と差し替えの間の隙間は残る（§4.2）
        const now = await this.drive.getFile(this.file.id);
        if (now.headRevisionId !== head?.driveRevisionId) {
            throw new Error('いま Drive のファイルが変わりました（ほかの人が上書きした可能性があります）。もう一度試してください。');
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
        const bid = own(this.repo.branches, branch) ? this.repo.branches[branch] : undefined;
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

    /**
     * 版の中の部品の一覧と、それぞれを最後に変えた版（GitLab のファイルの一覧の「最後のコミット」）。
     * 最初の親を辿り、部品の SHA-256 が親と違う最初の版を探す。
     */
    async tree(id: string): Promise<TreeRow[]> {
        const m = await this.manifestOf(id);
        const labels = await labelParts(m, null, (s) => readSegment(s, this.reader));
        const pending = new Map(m.segments.map((x) => [x.name, x.sha256]));
        const last = new Map<string, Commit>();
        let cur = this.commit(id);
        for (let guard = 0; pending.size && guard < 100_000; guard++) {
            const p = cur.parents[0];
            if (!p || !own(this.repo.commits, p)) {
                for (const n of pending.keys()) { last.set(n, cur); }
                break;
            }
            const pm = new Map((await this.manifestOf(p)).segments.map((x) => [x.name, x.sha256]));
            for (const [n, sha] of pending) {
                if (pm.get(n) !== sha) { last.set(n, cur); pending.delete(n); }
            }
            cur = this.commit(p);
        }
        return m.segments.map((x) => ({ name: x.name, label: labels.get(x.name) ?? x.name, size: x.size, last: last.get(x.name) ?? cur }));
    }

    /**
     * この版を組み立てるのに読む層と、それぞれから読むバイト数（OverlayFS の「下の層・上の層」にあたる。新しい層が上）。
     * 層を作った版は、その層に目録を置いた版のうちいちばん古いもの。
     */
    async layerStack(id: string): Promise<LayerUse[]> {
        const m = await this.manifestOf(id);
        const use = new Map<string, number>();
        for (const seg of m.segments) { for (const [, layer, n] of seg.chunks) { use.set(layer, (use.get(layer) ?? 0) + n); } }
        const maker = new Map<string, Commit>();
        for (const c of Object.values(this.repo.commits)) {
            const prev = maker.get(c.manifest.layer);
            if (!prev || c.time < prev.time) { maker.set(c.manifest.layer, c); }
        }
        const out: LayerUse[] = [...use].map(([layerId, bytes]) => ({ layerId, bytes, by: maker.get(layerId) ?? null, layerBytes: own(this.repo.layers, layerId) ? this.repo.layers[layerId].bytes : 0 }));
        return out.sort((a, b) => (b.by?.time ?? '').localeCompare(a.by?.time ?? ''));
    }

    /**
     * Excel のセルの差分（設計 §5.1）。シートの XML が変わったものと、文字の表が変わったときはすべてのシートを比べる
     * （文字の表の中身だけが変わると、シートの XML は同じでも値が変わるため）。Excel でなければ空。
     */
    async cellDiff(id: string, base?: string): Promise<SheetDiff[]> {
        const c = this.commit(id);
        const b = base ?? c.parents[0];
        if (!b) { return []; }
        const after = await this.manifestOf(c.id);
        const before = await this.manifestOf(b);
        if (after.kind !== 'zip' && before.kind !== 'zip') { return []; }
        const read = (x: SegmentRef) => readSegment(x, this.reader);
        const sha = (m: Manifest) => new Map(m.segments.map((x) => [x.name, x.sha256]));
        const sa = sha(after);
        const sb = sha(before);
        const sheets = [...new Set([...sa.keys(), ...sb.keys()])].filter((n) => SHEET_PART.test(n));
        if (!sheets.length) { return []; }
        const sstChanged = sa.get(SST_PART) !== sb.get(SST_PART);
        const todo = sheets.filter((n) => sstChanged || sa.get(n) !== sb.get(n));
        if (!todo.length) { return []; }
        const sstOf = async (m: Manifest) => { const x = await readXml(m, SST_PART, read); return x ? parseSharedStrings(x) : []; };
        const [sstA, sstB] = await Promise.all([sstOf(after), sstOf(before)]);
        const labels = await labelParts(after, before, read);
        const out: SheetDiff[] = [];
        for (const part of todo) {
            const [xa, xb] = await Promise.all([sa.has(part) ? readXml(after, part, read) : null, sb.has(part) ? readXml(before, part, read) : null]);
            const d = diffSheet(xb !== null ? parseSheet(xb, sstB) : null, xa !== null ? parseSheet(xa, sstA) : null);
            // XML は変わらず値も変わらないシート（文字の表が変わったときに見ただけ）は出さない
            if (!d.changes.length && sa.get(part) === sb.get(part)) { continue; }
            out.push({ part, label: labels.get(part) ?? part, ...d });
        }
        return out;
    }

    /**
     * Word の本文・PowerPoint のスライドの差分。どちらでもなければ null。
     * 画像を同じ名前で差し替えたときも分かるように、本文の XML が同じでも、ほかの部品が変わっていれば読み直す。
     */
    async documentDiff(id: string, base?: string): Promise<DocumentDiff | null> {
        const c = this.commit(id);
        const b = base ?? c.parents[0];
        if (!b) { return null; }
        const after = await this.manifestOf(c.id);
        const before = await this.manifestOf(b);
        if (after.sha256 === before.sha256) { return null; }
        const read = (x: SegmentRef) => readSegment(x, this.reader);
        const has = (m: Manifest, n: string) => m.segments.some((x) => x.name === n);
        const hashes = (m: Manifest) => new Map(m.segments.map((x) => [x.name, x.sha256]));
        if (has(after, 'word/document.xml') || has(before, 'word/document.xml')) {
            const blocks = async (m: Manifest) => {
                const xml = await readXml(m, 'word/document.xml', read);
                if (!xml) { return []; }
                const r = await relations(m, 'word/_rels/document.xml.rels', 'word', read);
                return parseDocument(xml, { rels: new Map([...r].map(([k, v]) => [k, v.target])), partHash: hashes(m) });
            };
            const [ba, bb] = await Promise.all([blocks(before), blocks(after)]);
            return { kind: 'docx', changes: blockDiff(ba, bb), beforeBlocks: ba.length, afterBlocks: bb.length };
        }
        if (has(after, 'ppt/presentation.xml') || has(before, 'ppt/presentation.xml')) {
            const slides = async (m: Manifest): Promise<Slide[]> => {
                const out: Slide[] = [];
                const ph = hashes(m);
                let no = 0;
                for (const part of await slideOrder(m, read)) {
                    no++;
                    const xml = await readXml(m, part, read);
                    if (!xml) { continue; }
                    const ro = relsOf(part);
                    const rels = await relations(m, ro.rels, ro.base, read);
                    const notesPart = [...rels.values()].find((x) => x.type === 'notesSlide')?.target;
                    const notes = notesPart ? await readXml(m, notesPart, read) : null;
                    const blocks = parseSlide(xml, { rels, partHash: ph }, notes);
                    out.push({ no, part, title: slideTitle(blocks), blocks });
                }
                return out;
            };
            const [sa, sb] = await Promise.all([slides(before), slides(after)]);
            return { kind: 'pptx', slides: diffSlides(sa, sb), beforeSlides: sa.length, afterSlides: sb.length };
        }
        return null;
    }

    /** 音声のファイルか（名前の拡張子か MIME の型） */
    isAudio(): boolean {
        return isAudioFile(this.file.name, this.file.mimeType);
    }

    /**
     * 音声の差分（設計 §5.5）。音声のファイルでなければ・同じ中身なら null。デコードは画面が渡す（Web Audio。試験は WAV を読む）。
     * デコードできない形（その Chrome が読めないコーデック）は投げる。
     */
    async audioDiff(id: string, base: string | undefined, decode: AudioDecoder): Promise<AudioDiff | null> {
        if (!this.isAudio()) { return null; }
        const c = this.commit(id);
        const b = base ?? c.parents[0];
        if (!b || this.commit(b).sha256 === c.sha256) { return null; }
        const key = `${b}:${c.id}`;
        let p = this.audioDiffs.get(key);
        if (!p) {
            p = (async () => diffAudio(await this.materialize(b), await this.materialize(c.id), decode))();
            p.catch(() => this.audioDiffs.delete(key));
            this.audioDiffs.set(key, p);
        }
        return p;
    }

    /** 動画のファイルか（名前の拡張子か MIME の型。音声の MIME の .webm は音声として扱う） */
    isVideo(): boolean {
        return !this.isAudio() && isVideoFile(this.file.name, this.file.mimeType);
    }

    /**
     * 動画の差分（設計 §5.4）。動画のファイルでなければ・同じ中身なら null。コマの取り出しは画面が渡す（<video> と canvas）。
     * 開けない形（その Chrome が読めないコーデック）は投げる。onProgress は最初に作るときだけ呼ばれる。
     */
    async videoDiff(id: string, base: string | undefined, open: VideoOpener, decodeAudio?: AudioDecoder,
        onProgress?: (done: number, total: number) => void): Promise<VideoDiff | null> {
        if (!this.isVideo()) { return null; }
        const c = this.commit(id);
        const b = base ?? c.parents[0];
        if (!b || this.commit(b).sha256 === c.sha256) { return null; }
        const key = `${b}:${c.id}`;
        let p = this.videoDiffs.get(key);
        if (!p) {
            p = (async () => diffVideo(await this.materialize(b), await this.materialize(c.id), this.file.mimeType, open, decodeAudio, onProgress))();
            p.catch(() => this.videoDiffs.delete(key));
            this.videoDiffs.set(key, p);
        }
        return p;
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
