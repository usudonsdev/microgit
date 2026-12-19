#!/usr/bin/env node
/**
 * Chrome ウェブストアに上げる zip を作り、読み直して確かめる（npm run package。先に build --store が走る）。
 * 出来るもの: drive-web/vereve-file-history-<版>.zip
 *
 * 確かめること（どれかが外れたら失敗。審査で止まる・権限が黙って増える・設定の無いものを出す、を出す前に止める）:
 *   - manifest: MV3・版が package.json と同じ・権限がちょうど identity / storage / activeTab・
 *     content script は drive.google.com と docs.google.com だけ・host_permissions / web_accessible_resources /
 *     externally_connectable / oauth2 / key / update_url が無い・CSP の script-src が 'self' だけ
 *   - 名前と説明が _locales（ja・en）にあり、説明が 132 文字以内、名前が 75 文字以内
 *   - アイコン 16/32/48/128 が PNG で、その大きさ
 *   - ソースマップ・eval・new Function・外から読むスクリプトが無い（リモートのコードを使わない）
 *   - manifest と HTML が参照するファイルが全部ある
 *   - --require-config: config.json（OAuth のクライアント ID）が入っている（リリースの CI が付ける）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZip, writeZip } from './zip.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const OUT = path.join(ROOT, `vereve-file-history-${pkg.version}.zip`);
const requireConfig = process.argv.includes('--require-config');
const errors = [];
const ng = (m) => errors.push(m);

function walk(dir, base = '') {
    const out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const rel = base ? `${base}/${e.name}` : e.name;
        if (e.isDirectory()) { out.push(...walk(path.join(dir, e.name), rel)); } else { out.push(rel); }
    }
    return out.sort();
}

if (!fs.existsSync(path.join(DIST, 'manifest.json'))) { console.error('dist が無い。npm run build -- --store を先に'); process.exit(1); }
const names = walk(DIST);
fs.writeFileSync(OUT, writeZip(names.map((n) => ({ name: n, data: fs.readFileSync(path.join(DIST, n)) }))));

// ---- 読み直して確かめる ----
const entries = new Map(readZip(fs.readFileSync(OUT)).map((e) => [e.name, e.data]));
const text = (n) => entries.get(n)?.toString('utf8');
const m = JSON.parse(text('manifest.json'));

if (m.manifest_version !== 3) { ng('manifest_version が 3 でない'); }
if (m.version !== pkg.version) { ng(`manifest の版 ${m.version} が package.json の ${pkg.version} と違う`); }
const ALLOWED = ['activeTab', 'identity', 'storage'];
if (JSON.stringify([...(m.permissions ?? [])].sort()) !== JSON.stringify(ALLOWED)) {
    ng(`権限が ${JSON.stringify(m.permissions)}。${JSON.stringify(ALLOWED)} だけにする（増やすなら設計 §3 と store/listing-ja.md の理由も直す）`);
}
const MATCHES = ['https://docs.google.com/*', 'https://drive.google.com/*'];
const cs = m.content_scripts ?? [];
if (cs.length !== 1 || JSON.stringify([...cs[0].matches].sort()) !== JSON.stringify(MATCHES) || JSON.stringify(cs[0].js) !== '["content.js"]' || cs[0].css || cs[0].all_frames) {
    ng(`content_scripts が想定と違う: ${JSON.stringify(cs)}`);
}
for (const k of ['host_permissions', 'optional_permissions', 'optional_host_permissions', 'web_accessible_resources', 'externally_connectable', 'oauth2', 'key', 'update_url']) {
    if (m[k] !== undefined) { ng(`manifest に ${k} がある`); }
}
const csp = m.content_security_policy?.extension_pages ?? '';
const scriptSrc = csp.split(';').map((x) => x.trim()).find((x) => x.startsWith('script-src')) ?? '';
if (scriptSrc !== "script-src 'self'" || /unsafe/.test(csp) || !/object-src 'none'/.test(csp)) { ng(`CSP が厳しくない: ${csp}`); }

for (const loc of ['ja', 'en']) {
    const msgs = JSON.parse(text(`_locales/${loc}/messages.json`) ?? '{}');
    const name = msgs.extName?.message ?? '';
    const desc = msgs.extDescription?.message ?? '';
    if (!name || [...name].length > 75) { ng(`_locales/${loc}: 名前が無いか 75 文字を超える`); }
    if (!desc || [...desc].length > 132) { ng(`_locales/${loc}: 説明が無いか 132 文字を超える（${[...desc].length} 文字）`); }
    if (!msgs.actionTitle?.message) { ng(`_locales/${loc}: actionTitle が無い`); }
}
if (!entries.has(`_locales/${m.default_locale}/messages.json`)) { ng('default_locale の messages.json が無い'); }

function pngSize(buf) {
    if (!buf || buf.readUInt32BE(0) !== 0x89504e47) { return null; }
    return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}
for (const [size, file] of Object.entries(m.icons ?? {})) {
    const s = pngSize(entries.get(file));
    if (!s || s[0] !== Number(size) || s[1] !== Number(size)) { ng(`アイコン ${file} が ${size}x${size} の PNG でない`); }
}
if (!m.icons?.['128']) { ng('128px のアイコンが無い'); }

const referenced = [m.background?.service_worker, ...cs.flatMap((c) => c.js ?? []), ...Object.values(m.action?.default_icon ?? {}), 'app.html'].filter(Boolean);
for (const [n, d] of entries) {
    if (n.endsWith('.html')) {
        for (const mm of d.toString('utf8').matchAll(/(?:src|href)="([^"#:]+)"/g)) { referenced.push(mm[1]); }
        if (/<script[^>]+src="https?:/i.test(d.toString('utf8'))) { ng(`${n} が外のスクリプトを読む`); }
    }
}
for (const r of referenced) { if (!entries.has(r)) { ng(`参照しているファイル ${r} が zip に無い`); } }

for (const [n, d] of entries) {
    if (n.endsWith('.map')) { ng(`ソースマップ ${n} が入っている`); }
    if (n.endsWith('.js')) {
        const s = d.toString('utf8');
        if (/\beval\s*\(|new Function\s*\(/.test(s)) { ng(`${n} に eval / new Function がある`); }
        if (/importScripts\s*\(|createElement\(\s*["']script["']\)/.test(s)) { ng(`${n} がスクリプトを読み込む`); }
        if (/sourceMappingURL/.test(s)) { ng(`${n} にソースマップの参照がある`); }
    }
}

const hasConfig = entries.has('config.json');
if (hasConfig) {
    const c = JSON.parse(text('config.json'));
    if (Object.keys(c).join() !== 'clientId' || !/\.apps\.googleusercontent\.com$/.test(c.clientId)) { ng('config.json の形が違う（clientId だけ）'); }
} else if (requireConfig) {
    ng('config.json が無い（VEREVE_CLIENT_ID を付けて作る）');
}

if (errors.length) {
    console.error(`ストア用の zip の確認で ${errors.length} 件の問題:\n- ${errors.join('\n- ')}`);
    process.exit(1);
}
console.log(`${path.basename(OUT)}（${entries.size} ファイル・${fs.statSync(OUT).size} B）: OK${hasConfig ? '' : '（Google につなぐ設定なし。ストアには出せない）'}`);
