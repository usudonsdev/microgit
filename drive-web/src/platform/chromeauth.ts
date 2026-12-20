/**
 * Chrome 拡張の中での Google へのサインイン（chrome.identity.launchWebAuthFlow。設計 §3）。
 *
 * なぜ launchWebAuthFlow か（getAuthToken ではなく）:
 *   - getAuthToken は Chrome にログインしているアカウントに固定される。Drive を別のアカウント（仕事用など）で使う人が多い。
 *     launchWebAuthFlow は Google の画面でアカウントを選べる
 *   - Edge など Chrome 以外の Chromium でも動く
 * OAuth のクライアントは「ウェブ アプリケーション」の種類で、承認済みのリダイレクト URI に
 * `https://<拡張機能の ID>.chromiumapp.org/` を入れる（docs/drive-web-setup.md §2）。シークレットは使わない（暗黙のフロー）。
 *
 * 権限は drive（全部）だけ（運営者の決定 2026-12-18。drive.file では、Drive の画面で開いているファイルを
 * 「アプリで開く」か Picker を通さずには読めず、どちらも Web のページが要るため）。
 * トークンはこの拡張の中だけで使い、Google の API にだけ送る（ほかのサーバーには送らない）。
 * トークンと「どのアカウントか」の手がかりは chrome.storage.session（メモリの上。ブラウザを閉じると消える）に置き、タブの間で使い回す。
 */

export const SCOPES = 'https://www.googleapis.com/auth/drive';

export interface ExtensionConfig {
    clientId: string;
}

/** 作るときに入れた設定（dist/config.json。scripts/build.mjs が VEREVE_CLIENT_ID から書く）。無ければ null（見本だけ動く） */
export async function loadConfig(): Promise<ExtensionConfig | null> {
    try {
        const r = await fetch(chrome.runtime.getURL('config.json'), { cache: 'no-store' });
        if (!r.ok) { return null; }
        const j = (await r.json()) as Partial<ExtensionConfig>;
        return typeof j.clientId === 'string' && j.clientId.endsWith('.apps.googleusercontent.com') ? { clientId: j.clientId } : null;
    } catch {
        return null;
    }
}

interface Stored { token: string; until: number; hint?: string }
const KEY = 'vereve.auth';

async function readStored(): Promise<Stored | null> {
    try {
        const v = (await chrome.storage.session.get(KEY))[KEY] as Stored | undefined;
        return v && typeof v.token === 'string' && typeof v.until === 'number' ? v : null;
    } catch {
        return null;
    }
}

/** 応答の URL（#access_token=...）を読む。state が合わなければ拒む（ほかの画面が作った応答を受け取らない） */
export function parseAuthResponse(url: string, state: string): { token: string; expiresIn: number } {
    const frag = new URLSearchParams(new URL(url).hash.slice(1));
    const err = frag.get('error') ?? new URL(url).searchParams.get('error');
    if (err) { throw new Error(err === 'access_denied' ? 'Google の画面で許可されませんでした' : `サインインできませんでした（${err}）`); }
    if (frag.get('state') !== state) { throw new Error('サインインの応答が、この拡張機能が出した問い合わせと合いません'); }
    const token = frag.get('access_token');
    if (!token) { throw new Error('サインインの応答にトークンがありません'); }
    const granted = (frag.get('scope') ?? SCOPES).split(' ');
    if (!granted.includes(SCOPES)) { throw new Error('Drive のファイルを読み書きする許可がありません（Google の画面で、すべての項目にチェックを入れてください）'); }
    return { token, expiresIn: Math.max(60, Number(frag.get('expires_in') ?? '3600')) };
}

/**
 * トークンを取る口。期限の 1 分前までは使い回す。forceNew で取り直す（401 のとき）。
 * 取り直しは、まず画面を出さずに（prompt=none）試し、だめなら Google の画面を出す。同時に何本呼ばれても 1 回だけ取りに行く。
 */
export function tokenSource(cfg: ExtensionConfig): (forceNew?: boolean) => Promise<string> {
    let pending: Promise<string> | null = null;
    return async (forceNew = false) => {
        if (!forceNew) {
            const s = await readStored();
            if (s && Date.now() < s.until) { return s.token; }
        }
        if (pending) { return pending; }
        pending = (async () => {
            const hint = (await readStored())?.hint;
            try {
                return await flow(cfg, false, hint);
            } catch {
                return await flow(cfg, true, hint);
            }
        })().finally(() => { pending = null; });
        return pending;
    };
}

async function flow(cfg: ExtensionConfig, interactive: boolean, hint?: string): Promise<string> {
    const state = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
    const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    u.searchParams.set('client_id', cfg.clientId);
    u.searchParams.set('response_type', 'token');
    u.searchParams.set('redirect_uri', chrome.identity.getRedirectURL());
    u.searchParams.set('scope', SCOPES);
    u.searchParams.set('state', state);
    u.searchParams.set('include_granted_scopes', 'false');
    if (!interactive) { u.searchParams.set('prompt', 'none'); }
    if (interactive && !hint) { u.searchParams.set('prompt', 'select_account'); }
    if (hint) { u.searchParams.set('login_hint', hint); }
    const res = await chrome.identity.launchWebAuthFlow({ url: u.toString(), interactive });
    if (!res) { throw new Error('サインインの画面が閉じられました'); }
    const { token, expiresIn } = parseAuthResponse(res, state);
    await chrome.storage.session.set({ [KEY]: { token, until: Date.now() + (expiresIn - 60) * 1000, hint } satisfies Stored });
    return token;
}

/** 次の取り直しで同じアカウントを選べるよう、手がかり（メール）を覚える。メールはこのブラウザのメモリの上にだけ置く */
export async function rememberAccount(email: string): Promise<void> {
    const s = await readStored();
    if (s) { await chrome.storage.session.set({ [KEY]: { ...s, hint: email } }); }
}

/** サインアウト（覚えたトークンを捨て、Google にも取り消しを頼む） */
export async function signOut(): Promise<void> {
    const s = await readStored();
    await chrome.storage.session.remove(KEY);
    if (s) { await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(s.token)}`, { method: 'POST' }).catch(() => undefined); }
}
