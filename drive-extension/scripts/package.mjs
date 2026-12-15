#!/usr/bin/env node
/**
 * ストアに上げる zip を作り、読み直して確かめる（npm run package。先に npm run build が走る）。
 *
 * 確かめること（どれかが外れたら失敗。ストアの審査で止まる・権限が増える・試験用の仕掛けが混ざる、を出す前に止める）:
 *   - manifest: MV3・版が package.json と同じ・権限がちょうど storage / unlimitedStorage / alarms・
 *     host_permissions / content_scripts / web_accessible_resources / externally_connectable が無い・CSP が 'self' だけ
 *   - 名前と説明が _locales（ja・en）にあり、説明が 132 文字以内、名前が 75 文字以内
 *   - アイコン 16/32/48/128 が PNG で、その大きさ
 *   - 試験用の仕掛け（testhooks.js・__vereveTest・useOpfsFolder）と、ソースマップ・eval・new Function・外のスクリプトが無い
 *   - manifest と HTML が参照するファイルが全部ある
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZip, writeZip } from './zip.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// --dist <フォルダ> は確かめの仕組みそのものの試験用（例: dist-e2e を渡すと、試験用の仕掛けで失敗することを見る）
const di = process.argv.indexOf('--dist');
const DIST = path.join(ROOT, di > 0 ? process.argv[di + 1] : 'dist');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const OUT = path.join(ROOT, di > 0 ? `check-${path.basename(DIST)}.zip` : `vereve-drive-${pkg.version}.zip`);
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

if (!fs.existsSync(path.join(DIST, 'manifest.json'))) { console.error('dist が無い。npm run build を先に'); process.exit(1); }
const names = walk(DIST);
const zip = writeZip(names.map((n) => ({ name: n, data: fs.readFileSync(path.join(DIST, n)) })));
fs.writeFileSync(OUT, zip);

// ---- 読み直して確かめる ----
const entries = new Map(readZip(fs.readFileSync(OUT)).map((e) => [e.name, e.data]));
const text = (n) => entries.get(n)?.toString('utf8');
const m = JSON.parse(text('manifest.json'));

if (m.manifest_version !== 3) { ng('manifest_version が 3 でない'); }
if (m.version !== pkg.version) { ng(`manifest の版 ${m.version} が package.json の ${pkg.version} と違う`); }
const ALLOWED = ['alarms', 'storage', 'unlimitedStorage'];
if (JSON.stringify([...(m.permissions ?? [])].sort()) !== JSON.stringify(ALLOWED)) {
    ng(`権限が ${JSON.stringify(m.permissions)}。${JSON.stringify(ALLOWED)} だけにする（増やすなら docs/drive-extension-design.md と store/listing の説明も直す）`);
}
for (const k of ['host_permissions', 'optional_permissions', 'optional_host_permissions', 'content_scripts', 'web_accessible_resources', 'externally_connectable', 'oauth2', 'key', 'update_url']) {
    if (m[k] !== undefined) { ng(`manifest に ${k} がある`); }
}
const csp = m.content_security_policy?.extension_pages ?? '';
if (!/script-src 'self'(;|$)/.test(csp) || /unsafe|https?:|wasm/.test(csp)) { ng(`CSP が厳しくない: ${csp}`); }

for (const loc of ['ja', 'en']) {
    const msgs = JSON.parse(text(`_locales/${loc}/messages.json`) ?? '{}');
    const name = msgs.extName?.message ?? '';
    const desc = msgs.extDescription?.message ?? '';
    if (!name || [...name].length > 75) { ng(`_locales/${loc}: 名前が無いか 75 文字を超える`); }
    if (!desc || [...desc].length > 132) { ng(`_locales/${loc}: 説明が無いか 132 文字を超える（${[...desc].length} 文字）`); }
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

const referenced = [m.background?.service_worker, m.action?.default_popup, (m.options_page ?? '').split('#')[0], ...Object.values(m.action?.default_icon ?? {})].filter(Boolean);
for (const [n, d] of entries) {
    if (n.endsWith('.html')) {
        for (const mm of d.toString('utf8').matchAll(/(?:src|href)="([^"#:]+)"/g)) { referenced.push(mm[1]); }
    }
}
for (const r of referenced) { if (!entries.has(r)) { ng(`参照しているファイルが無い: ${r}`); } }

for (const [n, d] of entries) {
    if (n === 'testhooks.js' || n.endsWith('.map') || n.endsWith('.ts')) { ng(`入れてはいけないファイル: ${n}`); }
    if (!/\.(js|html|css|json)$/.test(n)) { continue; }
    const s = d.toString('utf8');
    for (const bad of ['__vereveTest', 'useOpfsFolder', 'vereve-test-shared']) { if (s.includes(bad)) { ng(`${n} に試験用の文字列「${bad}」がある`); } }
    if (/\beval\s*\(|new\s+Function\s*\(/.test(s)) { ng(`${n} に eval / new Function がある`); }
    if (/<script[^>]+src="https?:/i.test(s) || /import\s*\(\s*['"]https?:/.test(s)) { ng(`${n} が外のスクリプトを読む`); }
    if (n.endsWith('.js') && /\bclass MemVfs\b/.test(s)) { ng(`${n} に試験用の MemVfs が入っている`); }
}

if (errors.length) {
    for (const e of errors) { console.error(`NG: ${e}`); }
    process.exit(1);
}
console.log(`zip: ${path.relative(process.cwd(), OUT)}（${entries.size} ファイル、${(zip.length / 1024).toFixed(1)} KB）`);
for (const n of entries.keys()) { console.log(`  ${n}`); }
console.log('ストアに上げる zip の確認: OK');
