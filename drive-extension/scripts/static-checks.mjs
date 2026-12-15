#!/usr/bin/env node
/**
 * ESLint では書きにくい、構成の決まりを確かめる（npm run lint の最後に走る）。
 *   - 拡張機能の本体（src/。testhooks.ts を除く）が node: のモジュールや memvfs を読まない（ブラウザで動かない・試験用が混ざる）
 *   - static/manifest.json の版が package.json と同じ
 *   - core/ がブラウザ・chrome の API に触れない（Node の単体テストで動かすため。境界は platform/）
 *   - src/ に .js が無い（esbuild が .ts の代わりに古い .js を束ねてしまうため）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const errors = [];
function walk(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}
// src/ に .js を置かない: esbuild は「./x.js」の import で、x.ts より実在する x.js を先に使う。
// 古い .js が残ると、.ts を直しても束に入らない（2026-12-15 に src/core/*.js が紛れ込んでいたのを見つけた）
for (const f of walk(path.join(ROOT, 'src')).filter((x) => /\.(js|mjs|cjs)(\.map)?$/.test(x))) {
    errors.push(`${path.relative(ROOT, f).split(path.sep).join('/')}: src/ に .js がある（.ts の代わりに束に入る。消す）`);
}
for (const f of walk(path.join(ROOT, 'src')).filter((x) => x.endsWith('.ts'))) {
    const rel = path.relative(ROOT, f).split(path.sep).join('/');
    const s = fs.readFileSync(f, 'utf8');
    const imports = [...s.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
    if (imports.some((i) => i.startsWith('node:'))) { errors.push(`${rel}: node: のモジュールを読んでいる`); }
    if (rel !== 'src/core/memvfs.ts' && imports.some((i) => i.endsWith('memvfs.js'))) { errors.push(`${rel}: 試験用の memvfs を読んでいる`); }
    if (rel.startsWith('src/core/')) {
        const code = s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
        if (/\bchrome\.|\bindexedDB\b|\bnavigator\.|\bdocument\.|\bwindow\./.test(code)) { errors.push(`${rel}: core がブラウザの API に触れている（platform/ に置く）`); }
        if (imports.some((i) => i.includes('/platform/') || i.includes('/ui/'))) { errors.push(`${rel}: core が platform / ui を読んでいる`); }
    }
}
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const man = JSON.parse(fs.readFileSync(path.join(ROOT, 'static/manifest.json'), 'utf8'));
if (pkg.version !== man.version) { errors.push(`manifest.json の版 ${man.version} が package.json の ${pkg.version} と違う`); }
if (errors.length) { for (const e of errors) { console.error(`NG: ${e}`); } process.exit(1); }
console.log('構成の確認: OK');
