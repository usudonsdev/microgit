/**
 * Google へのサインイン（Google Identity Services のトークン）と、ファイル・フォルダを選ぶ画面（Google Picker）。
 *
 * 使う権限（docs/drive-web-versioning-design.md §3）:
 *   drive.file    このアプリで開いた・作ったファイルだけ。Drive の画面の「アプリで開く」から開くと、そのファイルが許される
 *   drive.install 「アプリで開く」にこのアプリを出す（Drive UI integration）
 * 広い権限（drive）は使わない。
 *
 * 設定（config.json。運営者が置く。リポジトリには入れない。秘密ではないが、プロジェクトごとの値なので）:
 *   { "clientId": "....apps.googleusercontent.com", "apiKey": "...", "appId": "<プロジェクト番号>" }
 *   apiKey と appId は Picker のため（「アプリで開く」だけで使うなら無くても動く）。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

export interface AppConfig {
    clientId: string;
    apiKey?: string;
    appId?: string;
}

export const SCOPES = 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.install';

declare const google: any;
declare const gapi: any;

const loaded = new Map<string, Promise<void>>();
function loadScript(src: string): Promise<void> {
    let p = loaded.get(src);
    if (!p) {
        p = new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = src;
            s.async = true;
            s.onload = () => resolve();
            s.onerror = () => reject(new Error(`${src} を読み込めませんでした（ネットワークか、拡張機能による遮断）`));
            document.head.append(s);
        });
        loaded.set(src, p);
    }
    return p;
}

export async function loadConfig(): Promise<AppConfig | null> {
    try {
        const r = await fetch('config.json', { cache: 'no-store' });
        if (!r.ok) { return null; }
        const j = (await r.json()) as AppConfig;
        return typeof j.clientId === 'string' && j.clientId.endsWith('.apps.googleusercontent.com') ? j : null;
    } catch {
        return null;
    }
}

/** トークンを取る口。期限の 1 分前までは使い回す。forceNew で取り直す（401 のとき） */
export function tokenSource(cfg: AppConfig, loginHint?: string): (forceNew?: boolean) => Promise<string> {
    let token: { value: string; until: number } | null = null;
    let client: any = null;
    let waiting: { resolve: (t: string) => void; reject: (e: Error) => void } | null = null;
    // 取りに行っている最中のトークン。同時に何本も呼ばれても、窓を 1 回だけ開き、全員が同じ結果を待つ
    // （1 つの waiting に上書きすると、先に呼んだほうが永久に返らない）
    let pending: Promise<string> | null = null;
    return async (forceNew = false) => {
        if (token && !forceNew && Date.now() < token.until) { return token.value; }
        if (pending) { return pending; }
        pending = request().finally(() => { pending = null; });
        return pending;
    };
    async function request(): Promise<string> {
        await loadScript('https://accounts.google.com/gsi/client');
        if (!client) {
            client = google.accounts.oauth2.initTokenClient({
                client_id: cfg.clientId,
                scope: SCOPES,
                ...(loginHint ? { login_hint: loginHint } : {}),
                callback: (r: { access_token?: string; expires_in?: number; error?: string; error_description?: string }) => {
                    const w = waiting;
                    waiting = null;
                    if (!w) { return; }
                    if (r.error || !r.access_token) { w.reject(new Error(`サインインできませんでした（${r.error_description ?? r.error ?? '不明'}）`)); return; }
                    token = { value: r.access_token, until: Date.now() + Math.max(60, (r.expires_in ?? 3600) - 60) * 1000 };
                    w.resolve(r.access_token);
                },
                error_callback: (e: { type?: string }) => {
                    const w = waiting;
                    waiting = null;
                    w?.reject(new Error(e.type === 'popup_closed' ? 'サインインの画面が閉じられました' : `サインインできませんでした（${e.type ?? '不明'}）`));
                },
            });
        }
        return new Promise<string>((resolve, reject) => {
            waiting = { resolve, reject };
            client.requestAccessToken({ prompt: token ? '' : undefined });
        });
    }
}

export interface DriveOpenState {
    action: 'open' | 'create';
    ids: string[];
    userId?: string;
}

/** Drive の画面の「アプリで開く」が付ける state（URL エンコードした JSON）を読む */
export function parseDriveState(search: string): DriveOpenState | null {
    const raw = new URLSearchParams(search).get('state');
    if (!raw) { return null; }
    try {
        const j = JSON.parse(raw) as { action?: string; ids?: unknown; exportIds?: unknown; userId?: string };
        const ids = Array.isArray(j.ids) ? j.ids : Array.isArray(j.exportIds) ? j.exportIds : [];
        if (j.action !== 'open' && j.action !== 'create') { return null; }
        return { action: j.action, ids: ids.filter((x): x is string => typeof x === 'string' && /^[\w-]{10,}$/.test(x)), userId: j.userId };
    } catch {
        return null;
    }
}

/** Picker でファイル（folder なら フォルダ）を選ぶ。選んだものは drive.file でこのアプリに許される */
export async function pick(cfg: AppConfig, token: string, folder: boolean): Promise<string | null> {
    if (!cfg.apiKey || !cfg.appId) { throw new Error('ファイルを選ぶ画面を使うには、設定（config.json）に apiKey と appId が要ります'); }
    await loadScript('https://apis.google.com/js/api.js');
    await new Promise<void>((resolve, reject) => gapi.load('picker', { callback: resolve, onerror: () => reject(new Error('ファイルを選ぶ画面を読み込めませんでした')) }));
    return new Promise((resolve) => {
        const view = folder
            ? new google.picker.DocsView(google.picker.ViewId.FOLDERS).setSelectFolderEnabled(true).setIncludeFolders(true)
            : new google.picker.DocsView(google.picker.ViewId.DOCS).setIncludeFolders(true);
        const p = new google.picker.PickerBuilder()
            .addView(view)
            .enableFeature(google.picker.Feature.SUPPORT_DRIVES)
            .setOAuthToken(token)
            .setDeveloperKey(cfg.apiKey)
            .setAppId(cfg.appId)
            .setTitle(folder ? '履歴を置くフォルダ（ファイルの入っているフォルダ）を選んでください' : '履歴を見るファイルを選んでください')
            .setCallback((d: any) => {
                if (d.action === google.picker.Action.PICKED) { resolve(d.docs?.[0]?.id ?? null); }
                if (d.action === google.picker.Action.CANCEL) { resolve(null); }
            })
            .build();
        p.setVisible(true);
    });
}
