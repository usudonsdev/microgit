/**
 * 本物の Drive（Drive API v3 を fetch で呼ぶ）。トークンは platform/chromeauth.ts が chrome.identity で取る（権限は drive）。
 *
 * 【未確認・本物で最初に確かめる】（docs/drive-web-versioning-design.md §9）:
 *   U-3 版（revisions）と層（files）の alt=media の読み出しで Range が効くか（効かなければ全体が返る。下で見分ける）
 */
import { DriveError, type Drive, type DriveFile, type DriveRevision } from '../core/drive.ts';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FILE_FIELDS = 'id,name,mimeType,parents,headRevisionId,size,modifiedTime,appProperties,webViewLink';

export type TokenSource = (forceNew?: boolean) => Promise<string>;

function q(s: string): string {
    return `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

export class GoogleDrive implements Drive {
    private readonly token: TokenSource;
    constructor(token: TokenSource) {
        this.token = token;
    }

    /**
     * 401 なら 1 回だけトークンを取り直す。429 は少し待って 3 回まで。
     * 5xx は、何度送っても同じ結果になる呼び出し（GET・PUT の再開アップロード）だけやり直す。
     * POST（作る）と PATCH は、Drive の側で済んでいて返事だけ落ちたことがありうるため、やり直すと二重に作る。
     */
    private async call(url: string, init: RequestInit = {}): Promise<Response> {
        let force = false;
        for (let attempt = 0; ; attempt++) {
            const headers = new Headers(init.headers);
            headers.set('Authorization', `Bearer ${await this.token(force)}`);
            const res = await fetch(url, { ...init, headers });
            if (res.ok) { return res; }
            if (res.status === 401 && !force) { force = true; continue; }
            const idempotent = (init.method ?? 'GET') === 'GET' || init.method === 'PUT';
            if ((res.status === 429 || (res.status >= 500 && idempotent)) && attempt < 3) {
                await new Promise((r) => setTimeout(r, 500 * 2 ** attempt + Math.random() * 300));
                continue;
            }
            let msg = `${res.status}`;
            try {
                const j = (await res.json()) as { error?: { message?: string } };
                if (j.error?.message) { msg += ` ${j.error.message}`; }
            } catch { /* 本文が JSON でない */ }
            throw new DriveError(`Drive の呼び出しに失敗しました（${msg}）`, res.status);
        }
    }

    async me(): Promise<string> {
        const r = await this.call(`${API}/about?fields=user(displayName)`);
        const j = (await r.json()) as { user?: { displayName?: string } };
        return j.user?.displayName || '（名前なし）';
    }

    /** サインインしているアカウントのメール（次のサインインで同じアカウントを選ぶ手がかり。履歴には入れない） */
    async emailAddress(): Promise<string> {
        const r = await this.call(`${API}/about?fields=user(emailAddress)`);
        const j = (await r.json()) as { user?: { emailAddress?: string } };
        if (!j.user?.emailAddress) { throw new Error('メールが分かりません'); }
        return j.user.emailAddress;
    }

    async getFile(id: string): Promise<DriveFile> {
        const r = await this.call(`${API}/files/${encodeURIComponent(id)}?fields=${FILE_FIELDS}&supportsAllDrives=true`);
        const j = (await r.json()) as DriveFile & { size?: string | number };
        return { ...j, size: j.size === undefined ? undefined : Number(j.size) };
    }

    private async media(url: string, range?: [number, number]): Promise<Uint8Array> {
        const r = await this.call(url, range ? { headers: { Range: `bytes=${range[0]}-${range[1]}` } } : {});
        const b = new Uint8Array(await r.arrayBuffer());
        // U-3: Range が効かずに全体が返ったら、ここで切り出す
        if (range && r.status === 200 && b.length > range[1] - range[0] + 1) { return b.slice(range[0], range[1] + 1); }
        return b;
    }

    download(id: string, range?: [number, number]): Promise<Uint8Array> {
        return this.media(`${API}/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, range);
    }

    async listRevisions(id: string): Promise<DriveRevision[]> {
        const out: DriveRevision[] = [];
        let page: string | undefined;
        do {
            const u = `${API}/files/${encodeURIComponent(id)}/revisions?pageSize=200&fields=nextPageToken,revisions(id,modifiedTime,size,lastModifyingUser(displayName))${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`;
            const j = (await (await this.call(u)).json()) as { nextPageToken?: string; revisions?: { id: string; modifiedTime: string; size?: string; lastModifyingUser?: { displayName?: string } }[] };
            for (const r of j.revisions ?? []) {
                out.push({ id: r.id, modifiedTime: r.modifiedTime, size: r.size ? Number(r.size) : undefined, author: r.lastModifyingUser?.displayName });
            }
            page = j.nextPageToken;
        } while (page);
        return out.sort((a, b) => a.modifiedTime.localeCompare(b.modifiedTime));
    }

    downloadRevision(id: string, revisionId: string): Promise<Uint8Array> {
        return this.media(`${API}/files/${encodeURIComponent(id)}/revisions/${encodeURIComponent(revisionId)}?alt=media`);
    }

    /** 再開できるアップロード（大きさを問わず同じ手順。5 MB を超えると単純なアップロードは使えないため） */
    private async resumable(method: 'POST' | 'PATCH', url: string, meta: object, bytes: Uint8Array, mimeType: string): Promise<DriveFile> {
        const start = await this.call(url, {
            method,
            headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': mimeType, 'X-Upload-Content-Length': String(bytes.length) },
            body: JSON.stringify(meta),
        });
        const loc = start.headers.get('Location');
        if (!loc) { throw new DriveError('アップロードの開始に失敗しました（Location がありません）', 0); }
        const r = await this.call(loc, { method: 'PUT', headers: { 'Content-Type': mimeType }, body: bytes as Uint8Array<ArrayBuffer> });
        const j = (await r.json()) as DriveFile & { size?: string | number };
        return { ...j, size: j.size === undefined ? undefined : Number(j.size) };
    }

    updateContent(id: string, bytes: Uint8Array, mimeType: string): Promise<DriveFile> {
        return this.resumable('PATCH', `${UPLOAD}/files/${encodeURIComponent(id)}?uploadType=resumable&supportsAllDrives=true&fields=${FILE_FIELDS}`, {}, bytes, mimeType);
    }

    async find(appProperties: Record<string, string>, parent?: string): Promise<DriveFile[]> {
        const parts = Object.entries(appProperties).map(([k, v]) => `appProperties has { key=${q(k)} and value=${q(v)} }`);
        parts.push('trashed = false');
        if (parent) { parts.push(`${q(parent)} in parents`); }
        const out: DriveFile[] = [];
        let page: string | undefined;
        do {
            const u = `${API}/files?q=${encodeURIComponent(parts.join(' and '))}&fields=nextPageToken,files(${FILE_FIELDS},createdTime)&orderBy=createdTime&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true&corpora=allDrives${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`;
            const j = (await (await this.call(u)).json()) as { nextPageToken?: string; files?: DriveFile[] };
            out.push(...(j.files ?? []));
            page = j.nextPageToken;
        } while (page);
        return out;
    }

    async create(meta: { name: string; parent: string; mimeType: string; appProperties: Record<string, string> }, bytes?: Uint8Array): Promise<DriveFile> {
        const body = { name: meta.name, parents: [meta.parent], mimeType: meta.mimeType, appProperties: meta.appProperties };
        if (!bytes) {
            const r = await this.call(`${API}/files?supportsAllDrives=true&fields=${FILE_FIELDS}`, {
                method: 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: JSON.stringify(body),
            });
            return (await r.json()) as DriveFile;
        }
        return this.resumable('POST', `${UPLOAD}/files?uploadType=resumable&supportsAllDrives=true&fields=${FILE_FIELDS}`, body, bytes, meta.mimeType);
    }
}
