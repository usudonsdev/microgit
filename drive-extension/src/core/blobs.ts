/**
 * 内容アドレス型の置き場（チャンクと目録）。ローカルの保存場所（OPFS）と共有フォルダの両方で同じ並びを使う:
 *   chunks/<ハッシュの先頭 2 文字>/<ハッシュ>
 *
 * 不変条件（設計 §5）: 一度書いたチャンクは変えない。同じ名前なら同じ中身なので、誰が何度書いても害がない。
 */
import { Chunker, CHUNKER_ID, DEFAULT_CHUNKER, type ChunkerParams } from './cdc.js';
import { isHash, randomHex, sha256 } from './hash.js';
import { CHUNK_DUP_RE, FORMAT_VERSION, chunkPath, encodeJson, validateManifest, type FileManifest } from './model.js';
import { joinPath, readBlobChunks, renameOrCopy, type RenameOutcome, type Vfs } from './vfs.js';

export class BlobStore {
    /**
     * tmpTag: 一時名に入れる印（共有フォルダでは端末 ID の先頭）。なぜ: 途中で止まって残った一時名のうち、
     * 自分のものだけを後で片付けるため（他の端末の一時名は消さない。不変条件 I2）。
     */
    constructor(readonly vfs: Vfs, readonly base = '', readonly tmpTag = '') { }

    pathOf(hash: string): string {
        return joinPath(this.base, chunkPath(hash));
    }

    async size(hash: string): Promise<number | null> {
        const s = await this.vfs.stat(this.pathOf(hash));
        return s ? s.size : null;
    }

    async has(hash: string): Promise<boolean> {
        return (await this.size(hash)) !== null;
    }

    /**
     * 書く。atomic を true にすると、同じフォルダに一時名で書いてから改名する（共有フォルダ用。
     * 書きかけのファイルが正しい名前で見えないように。設計 §4「書きかけのファイルが見える」）。
     */
    async put(hash: string, data: Uint8Array, atomic = false): Promise<RenameOutcome | null> {
        const p = this.pathOf(hash);
        if (!atomic) { await this.vfs.write(p, data); return null; }
        const dir = p.slice(0, p.lastIndexOf('/'));
        const tmp = `${this.tmpPrefix()}${randomHex(8)}`;
        await this.vfs.write(joinPath(dir, tmp), data);
        // 改名（move）が使えなければ写しで代える（vfs.ts の renameOrCopy。読み手はハッシュを確かめる）
        return renameOrCopy(this.vfs, dir, tmp, hash);
    }

    /** 一時名の頭（.tmp-<印>-）。印が無ければ .tmp- */
    tmpPrefix(): string { return this.tmpTag ? `.tmp-${this.tmpTag}-` : '.tmp-'; }

    /** そのハッシュが入るフォルダ（chunks/<hh>） */
    dirOf(hash: string): string { const p = this.pathOf(hash); return p.slice(0, p.lastIndexOf('/')); }

    async get(hash: string): Promise<Uint8Array> {
        return this.vfs.read(this.pathOf(hash));
    }

    /**
     * 読んでハッシュを確かめる。正しい名前のファイルが無いか壊れていれば、Drive の競合コピー（「<hash> (1)」）も試す。
     * どれも合わなければ null（呼び出し側は「保留」にする）。
     * corrupt には、ハッシュが合わなかったファイルのパスを足す（画面に「壊れたチャンク」として数える）。
     */
    async getVerified(hash: string, corrupt?: string[], maxBytes?: number): Promise<Uint8Array | null> {
        const p = this.pathOf(hash);
        const dir = p.slice(0, p.lastIndexOf('/'));
        const tryRead = async (name: string): Promise<Uint8Array | null> => {
            let data: Uint8Array;
            try {
                // 大きさの上限（目録など、小さいはずのもの）を超えるなら読まない（細工された巨大なファイルでメモリを使わせない）
                if (maxBytes !== undefined) {
                    const st = await this.vfs.stat(joinPath(dir, name));
                    if (!st) { return null; }
                    if (st.size > maxBytes) { corrupt?.push(joinPath(dir, name)); return null; }
                }
                data = await this.vfs.read(joinPath(dir, name));
            } catch {
                return null;
            }
            if (await sha256(data) === hash) { return data; }
            corrupt?.push(joinPath(dir, name));
            return null;
        };
        const exact = await tryRead(hash);
        if (exact) { return exact; }
        // 正しい名前で読めなかったときだけ、フォルダを一覧して競合コピーを探す（毎回一覧すると遅いため）
        for (const e of (await this.vfs.list(dir)) ?? []) {
            const m = e.kind === 'file' ? CHUNK_DUP_RE.exec(e.name) : null;
            if (m && m[1] === hash) {
                const d = await tryRead(e.name);
                if (d) { return d; }
            }
        }
        return null;
    }
}

export interface IngestResult {
    file: string;
    manifest: FileManifest;
    /** 新しく書いたチャンクの数（ログと試験用） */
    newChunks: number;
}

/**
 * ファイルの中身をチャンクに分けて置き場へ入れ、目録を作る。目録も置き場へ入れる。
 * なぜ目録を置き場に入れるか: 目録も内容で名付けられるので、チャンクと同じ規則（不変・重複しても害なし）で運べる。
 */
export async function ingest(blob: Blob, store: BlobStore, params: ChunkerParams = DEFAULT_CHUNKER): Promise<IngestResult> {
    const chunker = new Chunker(params);
    const list: [string, number][] = [];
    let newChunks = 0;
    let size = 0;
    const take = async (parts: Uint8Array[]) => {
        for (const c of parts) {
            const h = await sha256(c);
            if (!(await store.has(h))) { await store.put(h, c); newChunks++; }
            list.push([h, c.byteLength]);
            size += c.byteLength;
        }
    };
    for await (const part of readBlobChunks(blob)) { await take(chunker.push(part)); }
    await take(chunker.flush());
    const manifest: FileManifest = { format: FORMAT_VERSION, type: 'vereve.file', size, chunker: CHUNKER_ID, chunks: list };
    const bytes = encodeJson(manifest);
    const file = await sha256(bytes);
    if (!(await store.has(file))) { await store.put(file, bytes); newChunks++; }
    return { file, manifest, newChunks };
}

/** 目録の大きさの上限。目録は 1 チャンク 80 バイトほどなので、4 MB なら 5 万チャンク（約 6 GB のファイル）まで足りる */
export const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;

export async function readManifest(store: BlobStore, file: string, verify = true): Promise<FileManifest | null> {
    const bytes = verify ? await store.getVerified(file, undefined, MAX_MANIFEST_BYTES) : await store.get(file).catch(() => null);
    if (!bytes) { return null; }
    let m: unknown;
    try { m = JSON.parse(new TextDecoder().decode(bytes)); } catch { return null; }
    return validateManifest(m) ? null : m as FileManifest;
}

/** 版（目録のハッシュ）から、ファイルの中身を組み立てる。チャンクごとにハッシュを確かめる */
export async function assemble(store: BlobStore, file: string): Promise<Blob> {
    if (!isHash(file)) { throw new Error('版の名前が正しくない'); }
    const m = await readManifest(store, file);
    if (!m) { throw new Error('版の目録が無いか、壊れている'); }
    const parts: Uint8Array<ArrayBuffer>[] = [];
    for (const [h] of m.chunks) {
        const d = await store.getVerified(h);
        if (!d) { throw new Error('版のチャンクが無いか、壊れている'); }
        parts.push(d as Uint8Array<ArrayBuffer>);
    }
    return new Blob(parts);
}
