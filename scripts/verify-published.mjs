#!/usr/bin/env node
/**
 * 公開した版が、ストアから CI で作った VSIX とバイト単位で同じものとして配られているかを確かめる（release.yml の最後）。
 *
 * 使い方: node scripts/verify-published.mjs --vsix-json dist/vsix.json --store marketplace|openvsx
 *            [--extension usudonsdev.vereve] [--version 6.0.0] [--timeout-min 30] [--interval-sec 30]
 *            [--marketplace-url https://marketplace.visualstudio.com] [--openvsx-url https://open-vsx.org]
 *
 * なぜ: 5.x の公開では、ストアから配られる VSIX を落として vsix.json の sha256 と手で照らしていた（docs/release.md §3.1）。
 * 公開を CI にしたので、同じ確かめを自動にする。ストアは受け取ったあと検査（Marketplace の検証）をしてから配るので、
 * 決まった時間まで間を置いて繰り返し問い合わせる。時間内にすべての target が一致しなければ失敗にする。
 *
 * - Marketplace: extensionquery（POST /_apis/public/gallery/extensionquery）で版ごとの target とファイルの URL を得る。
 *   ExcludeNonValidated を付けるので、検証が済んで配られている版だけが見える。中身が gzip で返ったら展開してから比べる
 *   （5.0.0 のときは vspackage を展開して一致を確かめた。docs/release.md §3.1）。
 * - Open VSX: GET /api/<ns>/<name>/<target>/<version>（universal は /api/<ns>/<name>/<version>）の files.download。
 *
 * 外へ出るのは公開の API への GET・POST だけで、鍵は使わない。scripts/test/verify-published.test.mjs が偽のストアで試す。
 */
import { createHash } from 'crypto';
import fs from 'fs';
import { gunzipSync } from 'zlib';

function arg(name, def) {
    const i = process.argv.indexOf(name);
    return i >= 0 ? process.argv[i + 1] : def;
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** gzip（先頭が 1f 8b）なら展開する。VSIX（zip）は 50 4b で始まるので取り違えない。 */
function maybeGunzip(buf) {
    return buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf;
}

async function getBytes(url) {
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok) { throw new Error(`GET ${url}: HTTP ${res.status}`); }
    return Buffer.from(await res.arrayBuffer());
}

/** Marketplace から、version の target → VSIX の URL を返す（まだ見えなければ空の Map）。 */
async function marketplaceAssets(base, extensionId, version) {
    // flags: IncludeVersions(1) | IncludeFiles(2) | IncludeVersionProperties(16) | ExcludeNonValidated(32) = 51
    const body = { filters: [{ criteria: [{ filterType: 7, value: extensionId }] }], flags: 51 };
    const res = await fetch(`${base.replace(/\/$/, '')}/_apis/public/gallery/extensionquery`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json;api-version=7.2-preview.1' },
        body: JSON.stringify(body),
    });
    if (!res.ok) { throw new Error(`extensionquery: HTTP ${res.status}`); }
    const json = await res.json();
    const ext = json?.results?.[0]?.extensions?.[0];
    const out = new Map();
    for (const v of ext?.versions ?? []) {
        if (v.version !== version) { continue; }
        const file = (v.files ?? []).find((f) => f.assetType === 'Microsoft.VisualStudio.Services.VSIXPackage');
        if (file?.source) { out.set(v.targetPlatform ?? 'universal', file.source); }
    }
    return out;
}

/** Open VSX から target の VSIX の URL を返す（まだ無ければ undefined）。 */
async function openVsxAsset(base, extensionId, version, target) {
    const [ns, name] = extensionId.split('.');
    const b = base.replace(/\/$/, '');
    const url = target === 'universal' ? `${b}/api/${ns}/${name}/${version}` : `${b}/api/${ns}/${name}/${target}/${version}`;
    const res = await fetch(url);
    if (res.status === 404) { return undefined; }
    if (!res.ok) { throw new Error(`GET ${url}: HTTP ${res.status}`); }
    const json = await res.json();
    if (json.error) { return undefined; }
    return json?.files?.download;
}

export async function verifyOnce({ store, expected, extensionId, version, marketplaceUrl, openvsxUrl }) {
    const results = [];
    const mp = store === 'marketplace' ? await marketplaceAssets(marketplaceUrl, extensionId, version) : undefined;
    for (const e of expected) {
        const url = store === 'marketplace' ? mp.get(e.target) : await openVsxAsset(openvsxUrl, extensionId, version, e.target);
        if (!url) { results.push({ target: e.target, ok: false, why: 'まだ見えない' }); continue; }
        const got = sha256(maybeGunzip(await getBytes(url)));
        results.push({ target: e.target, ok: got === e.sha256, why: got === e.sha256 ? '一致' : `sha256 が違う: ${got}（期待 ${e.sha256}）`, mismatch: got !== e.sha256 });
    }
    return results;
}

async function main() {
    const store = arg('--store');
    if (store !== 'marketplace' && store !== 'openvsx') { throw new Error('--store は marketplace か openvsx'); }
    const vsixJson = JSON.parse(fs.readFileSync(arg('--vsix-json', 'dist/vsix.json'), 'utf8'));
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const extensionId = arg('--extension', `${pkg.publisher}.${pkg.name}`);
    const version = arg('--version', pkg.version);
    const timeoutMs = Number(arg('--timeout-min', '30')) * 60_000;
    const intervalMs = Number(arg('--interval-sec', '30')) * 1000;
    const opts = {
        store, extensionId, version,
        expected: vsixJson.map((r) => ({ target: r.target, sha256: r.sha256 })),
        marketplaceUrl: arg('--marketplace-url', 'https://marketplace.visualstudio.com'),
        openvsxUrl: arg('--openvsx-url', 'https://open-vsx.org'),
    };
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        let results;
        try {
            results = await verifyOnce(opts);
        } catch (e) {
            results = [{ target: '*', ok: false, why: `問い合わせの失敗: ${e.message}` }];
        }
        console.table(results.map(({ target, ok, why }) => ({ target, ok, why })));
        // 中身が違うのは待っても直らない（ストアに別の VSIX が上がっている）。すぐ失敗にする
        if (results.some((r) => r.mismatch)) { throw new Error(`${store}: 配られている VSIX が CI で作ったものと違う`); }
        if (results.every((r) => r.ok)) { console.log(`${store}: ${extensionId}@${version} の ${results.length} 個の VSIX がすべて一致`); return; }
        if (Date.now() + intervalMs > deadline) { throw new Error(`${store}: ${timeoutMs / 60000} 分待っても、すべての target が見えなかった`); }
        await sleep(intervalMs);
    }
}

if (import.meta.url === `file://${process.argv[1]}`) {
    main().catch((e) => { console.error(e.message); process.exit(1); });
}
