#!/usr/bin/env node
/**
 * Chrome ウェブストアへ zip を上げ、審査に出す（リリースの CI の chrome-web-store ジョブから呼ぶ）。
 *
 *   node scripts/cws-publish.mjs --zip <zip> --version <版> [--no-publish] [--target default|trustedTesters]
 *
 * 環境変数（どれも GitHub の Environment chrome-web-store の Secret / 変数。リポジトリには書かない）:
 *   CWS_ITEM_ID        ストアのアイテム ID（32 文字の a〜p）
 *   CWS_CLIENT_ID      ストア API 用の OAuth クライアント（デスクトップ）の ID
 *   CWS_CLIENT_SECRET  同じクライアントのシークレット
 *   CWS_REFRESH_TOKEN  スコープ https://www.googleapis.com/auth/chromewebstore で取ったリフレッシュトークン
 *
 * 使う API は Chrome Web Store API v1.1（items の upload・get・publish）。
 * 【確認】2026-12-18 時点で v2（chromewebstore.googleapis.com/v2/publishers/…/items/…:upload・:publish）があることは
 * 検索で分かったが、v1.1 の廃止の有無と日付は原文（developer.chrome.com。この環境から読めない）で確かめていない。
 * v1.1 が止まったら、このファイルの URL と応答の読み方だけを v2 に替える（docs/drive-web-setup.md §6）。
 *
 * 出すのは「審査に出す」まで。公開されるのは審査が通ったあと（ストアが決める）。
 * 同じ版を 2 度上げるとストアが断る（版は上げ直す）。
 */
import fs from 'node:fs';

const API = 'https://www.googleapis.com/chromewebstore/v1.1/items';
const UPLOAD = 'https://www.googleapis.com/upload/chromewebstore/v1.1/items';
const TOKEN = 'https://oauth2.googleapis.com/token';

/** 引数を読む。足りない・形が違うものは投げる。 */
export function parseArgs(argv, env) {
    const get = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
    const zip = get('--zip');
    const version = get('--version');
    const target = get('--target') ?? 'default';
    if (!zip || !version) { throw new Error('--zip と --version が要る'); }
    if (!/^\d+\.\d+\.\d+$/.test(version)) { throw new Error(`版の形が違う: ${version}`); }
    if (!['default', 'trustedTesters'].includes(target)) { throw new Error(`--target は default か trustedTesters: ${target}`); }
    const itemId = env.CWS_ITEM_ID ?? '';
    if (!/^[a-p]{32}$/.test(itemId)) { throw new Error('CWS_ITEM_ID が無いか、形が違う（32 文字の a〜p）'); }
    for (const k of ['CWS_CLIENT_ID', 'CWS_CLIENT_SECRET', 'CWS_REFRESH_TOKEN']) {
        if (!env[k]) { throw new Error(`${k} が無い`); }
    }
    return { zip, version, target, itemId, publish: !argv.includes('--no-publish') };
}

async function json(res, what) {
    const body = await res.text();
    let data;
    try { data = JSON.parse(body); } catch { data = undefined; }
    if (!res.ok) {
        // 応答にトークンは入らないが、念のため長さを切って出す
        throw new Error(`${what}: HTTP ${res.status} ${body.slice(0, 500)}`);
    }
    if (data === undefined) { throw new Error(`${what}: JSON でない応答`); }
    return data;
}

/** アップロードの応答の失敗の理由を、人が読める 1 行にする。 */
export function describeItemError(data) {
    const errs = data?.itemError ?? [];
    return errs.map((e) => `${e.error_code ?? '?'}: ${e.error_detail ?? ''}`).join(' / ') || JSON.stringify(data).slice(0, 500);
}

/**
 * 上げて、版を確かめて、審査に出す。fetch と待ち方は試験で差し替える。
 * 返り値は { uploaded, published, status }。
 */
export async function run(opts, env, { fetch = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console.log } = {}) {
    const tok = await json(await fetch(TOKEN, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            client_id: env.CWS_CLIENT_ID,
            client_secret: env.CWS_CLIENT_SECRET,
            refresh_token: env.CWS_REFRESH_TOKEN,
            grant_type: 'refresh_token',
        }).toString(),
    }), 'アクセストークンの取得');
    if (!tok.access_token) { throw new Error('アクセストークンが返らない'); }
    const auth = { authorization: `Bearer ${tok.access_token}`, 'x-goog-api-version': '2' };

    const zip = fs.readFileSync(opts.zip);
    log(`上げる: ${opts.zip}（${zip.length} B）→ アイテム ${opts.itemId}`);
    let up = await json(await fetch(`${UPLOAD}/${opts.itemId}`, { method: 'PUT', headers: auth, body: zip }), 'アップロード');

    // 処理中なら、下書きの状態を何度か読み直す（大きくない zip なのでふつうはすぐ終わる）
    for (let i = 0; up.uploadState === 'IN_PROGRESS' && i < 30; i++) {
        await sleep(10_000);
        up = await json(await fetch(`${API}/${opts.itemId}?projection=DRAFT`, { headers: auth }), '下書きの状態');
    }
    if (up.uploadState !== 'SUCCESS') {
        throw new Error(`アップロードが通らない（${up.uploadState}）: ${describeItemError(up)}`);
    }

    // ストアの下書きの版が、出したい版と同じか（違う zip を審査に出さない）
    const draft = await json(await fetch(`${API}/${opts.itemId}?projection=DRAFT`, { headers: auth }), '下書きの読み直し');
    if (draft.crxVersion && draft.crxVersion !== opts.version) {
        throw new Error(`ストアの下書きの版 ${draft.crxVersion} が ${opts.version} と違う`);
    }
    log(`アップロード OK（下書きの版 ${draft.crxVersion ?? '不明'}）`);
    if (!opts.publish) { return { uploaded: true, published: false, status: [] }; }

    const q = opts.target === 'trustedTesters' ? '?publishTarget=trustedTesters' : '';
    const pub = await json(await fetch(`${API}/${opts.itemId}/publish${q}`, { method: 'POST', headers: { ...auth, 'content-length': '0' } }), '審査に出す');
    const status = pub.status ?? [];
    // OK（すぐ出る）か ITEM_PENDING_REVIEW（審査待ち）なら成功。それ以外は理由を出して止める
    const fine = status.length > 0 && status.every((s) => s === 'OK' || s === 'ITEM_PENDING_REVIEW');
    if (!fine) {
        throw new Error(`審査に出せない: ${JSON.stringify(status)} ${JSON.stringify(pub.statusDetail ?? [])}`);
    }
    log(`審査に出した: ${status.join(', ')}`);
    return { uploaded: true, published: true, status };
}

if (import.meta.url === `file://${process.argv[1]}`) {
    try {
        const opts = parseArgs(process.argv.slice(2), process.env);
        await run(opts, process.env);
    } catch (e) {
        console.error(`::error::${e.message}`);
        process.exit(1);
    }
}
