/**
 * メモリの上の Drive（見本の画面と試験のため）。Drive API の振る舞いのうち、この試作が頼るところだけをまねる:
 *   - 中身を差し替えると版が積まれ、headRevisionId が変わる
 *   - appProperties で探せる（ゴミ箱は無い）
 *   - Range で一部だけ読める
 * 本物との違いは docs/drive-web-versioning-design.md §9（見本で確かめられないこと）。
 */
import { DriveError, FOLDER_MIME, type Drive, type DriveFile, type DriveRevision } from './drive.ts';

interface FakeEntry {
    file: DriveFile;
    revisions: { id: string; modifiedTime: string; author: string; bytes: Uint8Array }[];
}

export class FakeDrive implements Drive {
    readonly entries = new Map<string, FakeEntry>();
    user: string;
    private seq = 0;
    /** 時刻を進める（見本の版に日付を付けるため）。null なら今の時刻 */
    clock: (() => Date) | null = null;
    /** 呼び出しの回数（試験で、層の頭だけを読んでいるかを見る） */
    readonly calls: { method: string; id: string; range?: [number, number] }[] = [];

    constructor(user = 'あなた') {
        this.user = user;
    }

    private now(): string {
        return (this.clock ? this.clock() : new Date()).toISOString();
    }

    private nextId(prefix: string): string {
        this.seq++;
        return `${prefix}${this.seq.toString().padStart(6, '0')}`;
    }

    private entry(id: string): FakeEntry {
        const e = this.entries.get(id);
        if (!e) { throw new DriveError(`ファイルが見つかりません（${id}）`, 404); }
        return e;
    }

    /** 見本用: フォルダを作る */
    addFolder(name: string, parent?: string): DriveFile {
        const file: DriveFile = { id: this.nextId('folder'), name, mimeType: FOLDER_MIME, parents: parent ? [parent] : [], appProperties: {} };
        this.entries.set(file.id, { file, revisions: [] });
        return file;
    }

    /** 見本用: 誰かが Drive の画面でファイルを上げた・上書きした */
    putAs(author: string, idOrNew: string | { name: string; parent: string; mimeType: string }, bytes: Uint8Array): DriveFile {
        const saved = this.user;
        this.user = author;
        try {
            if (typeof idOrNew === 'string') { this.addRevision(this.entry(idOrNew), bytes); return { ...this.entry(idOrNew).file }; }
            const file: DriveFile = { id: this.nextId('file'), name: idOrNew.name, mimeType: idOrNew.mimeType, parents: [idOrNew.parent], appProperties: {}, webViewLink: '#' };
            const e = { file, revisions: [] };
            this.entries.set(file.id, e);
            this.addRevision(e, bytes);
            return { ...file };
        } finally {
            this.user = saved;
        }
    }

    private addRevision(e: FakeEntry, bytes: Uint8Array): void {
        const rev = { id: this.nextId('rev'), modifiedTime: this.now(), author: this.user, bytes: bytes.slice() };
        e.revisions.push(rev);
        e.file.headRevisionId = rev.id;
        e.file.size = bytes.length;
        e.file.modifiedTime = rev.modifiedTime;
    }

    async me(): Promise<string> { return this.user; }

    async getFile(id: string): Promise<DriveFile> {
        this.calls.push({ method: 'getFile', id });
        return { ...this.entry(id).file };
    }

    async download(id: string, range?: [number, number]): Promise<Uint8Array> {
        this.calls.push({ method: 'download', id, range });
        const e = this.entry(id);
        const head = e.revisions[e.revisions.length - 1];
        if (!head) { throw new DriveError('中身がありません', 400); }
        return range ? head.bytes.slice(range[0], range[1] + 1) : head.bytes.slice();
    }

    async listRevisions(id: string): Promise<DriveRevision[]> {
        this.calls.push({ method: 'listRevisions', id });
        return this.entry(id).revisions.map((r) => ({ id: r.id, modifiedTime: r.modifiedTime, author: r.author, size: r.bytes.length }));
    }

    async downloadRevision(id: string, revisionId: string): Promise<Uint8Array> {
        this.calls.push({ method: 'downloadRevision', id });
        const r = this.entry(id).revisions.find((x) => x.id === revisionId);
        if (!r) { throw new DriveError('版が見つかりません（消えた可能性があります）', 404); }
        return r.bytes.slice();
    }

    async updateContent(id: string, bytes: Uint8Array): Promise<DriveFile> {
        this.calls.push({ method: 'updateContent', id });
        const e = this.entry(id);
        this.addRevision(e, bytes);
        return { ...e.file };
    }

    async find(appProperties: Record<string, string>, parent?: string): Promise<DriveFile[]> {
        this.calls.push({ method: 'find', id: parent ?? '' });
        const out: DriveFile[] = [];
        for (const e of this.entries.values()) {
            const ap = e.file.appProperties ?? {};
            if (Object.entries(appProperties).every(([k, v]) => ap[k] === v) && (!parent || e.file.parents?.includes(parent))) {
                out.push({ ...e.file });
            }
        }
        return out.sort((a, b) => (a.id < b.id ? -1 : 1));
    }

    async create(meta: { name: string; parent: string; mimeType: string; appProperties: Record<string, string> }, bytes?: Uint8Array): Promise<DriveFile> {
        this.calls.push({ method: 'create', id: meta.parent });
        this.entry(meta.parent);
        const file: DriveFile = { id: this.nextId(bytes ? 'file' : 'folder'), name: meta.name, mimeType: meta.mimeType, parents: [meta.parent], appProperties: { ...meta.appProperties } };
        const e: FakeEntry = { file, revisions: [] };
        this.entries.set(file.id, e);
        if (bytes) { this.addRevision(e, bytes); }
        return { ...file };
    }
}
