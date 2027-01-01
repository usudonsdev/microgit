/**
 * Drive の口。本物（platform/gdrive.ts、Drive API v3）と、見本・試験用（core/fakeDrive.ts、メモリ）の 2 つがある。
 * 本物の権限は drive（全部。Chrome 拡張だけで動かすための運営者の決定 2026-12-18。docs/drive-web-versioning-design.md §3）。
 * そのぶん、探す場所はファイルの入っているフォルダの .vereve に絞る（engine.ts の loadRemote）。
 */

export interface DriveFile {
    id: string;
    name: string;
    mimeType: string;
    parents?: string[];
    headRevisionId?: string;
    size?: number;
    modifiedTime?: string;
    appProperties?: Record<string, string>;
    /** Drive の画面でこのファイルを開く URL */
    webViewLink?: string;
}

export interface DriveRevision {
    id: string;
    modifiedTime: string;
    author?: string;
    size?: number;
}

export interface Drive {
    /** サインインしている人の表示名（コミットの作者に入れる。メールは入れない） */
    me(): Promise<string>;
    getFile(id: string): Promise<DriveFile>;
    /** 中身を読む。range は [先頭, 末尾（含む）] */
    download(id: string, range?: [number, number]): Promise<Uint8Array>;
    /** Drive に残っている版（古い順） */
    listRevisions(id: string): Promise<DriveRevision[]>;
    downloadRevision(id: string, revisionId: string): Promise<Uint8Array>;
    /** 中身を差し替える（Drive に新しい版が積まれる）。名前・場所・共有の設定は変えない */
    updateContent(id: string, bytes: Uint8Array, mimeType: string): Promise<DriveFile>;
    /** appProperties が全部一致し、ゴミ箱に無いファイルを探す。parent を渡せばそのフォルダの直下だけ */
    find(appProperties: Record<string, string>, parent?: string): Promise<DriveFile[]>;
    /** 作る。bytes が無ければフォルダ */
    create(meta: { name: string; parent: string; mimeType: string; appProperties: Record<string, string> }, bytes?: Uint8Array): Promise<DriveFile>;
}

export const FOLDER_MIME = 'application/vnd.google-apps.folder';

/** Google の形式（ドキュメント・スプレッドシートなど）。中身を外から版として書き戻せないので、対象にしない（Q2） */
export function isGoogleNative(mimeType: string): boolean {
    return mimeType.startsWith('application/vnd.google-apps.');
}

export class DriveError extends Error {
    readonly status: number;
    constructor(message: string, status: number) {
        super(message);
        this.status = status;
    }
}
