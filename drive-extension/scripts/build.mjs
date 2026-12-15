#!/usr/bin/env node
/**
 * 拡張機能を組み立てる。
 *   node scripts/build.mjs               → dist/      （ストアに出すもの。試験用の仕掛けを入れない）
 *   node scripts/build.mjs --test-hooks  → dist-e2e/  （E2E 用。testhooks.js を足し、app.html から読む）
 *
 * なぜ試験用を別のフォルダに出すか: ストアの zip に試験用の仕掛け（OPFS のフォルダを「共有フォルダ」として差し込む）が
 * 紛れ込まないようにするため。scripts/package.mjs は dist/ だけを zip にし、仕掛けの文字列が無いことも確かめる。
 *
 * 縮めない（minify しない）: Chrome ウェブストアの審査で読みやすいように。ソースマップも入れない。
 */
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testHooks = process.argv.includes('--test-hooks');
const OUT = path.join(ROOT, testHooks ? 'dist-e2e' : 'dist');

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'static/manifest.json'), 'utf8'));
if (manifest.version !== pkg.version) {
    console.error(`manifest.json の版（${manifest.version}）が package.json（${pkg.version}）と違う。両方を同じ値にする（docs/versioning.md）`);
    process.exit(1);
}

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const entryPoints = { background: 'src/background.ts', popup: 'src/popup.ts', app: 'src/app.ts', options: 'src/options.ts' };
if (testHooks) { entryPoints.testhooks = 'src/testhooks.ts'; }
await build({
    absWorkingDir: ROOT,
    entryPoints,
    outdir: OUT,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'chrome122',
    minify: false,
    sourcemap: false,
    legalComments: 'none',
    charset: 'utf8',
    logLevel: 'warning',
    define: { __TEST_HOOKS__: String(testHooks) },
});

/** static/ の中身をそのまま写す（HTML だけは試験用の差し込み口を置き換える） */
function copyDir(src, dest) {
    fs.mkdirSync(dest, { recursive: true });
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, e.name);
        const d = path.join(dest, e.name);
        if (e.isDirectory()) { copyDir(s, d); continue; }
        if (e.name.endsWith('.html')) {
            const html = fs.readFileSync(s, 'utf8').replace('<!--TEST_HOOKS-->', testHooks ? '<script src="testhooks.js" type="module"></script>' : '');
            fs.writeFileSync(d, html);
        } else {
            fs.copyFileSync(s, d);
        }
    }
}
copyDir(path.join(ROOT, 'static'), OUT);
fs.copyFileSync(path.join(ROOT, '..', 'LICENCE.md'), path.join(OUT, 'LICENCE.md'));
console.log(`組み立てた: ${path.relative(process.cwd(), OUT) || OUT}（版 ${pkg.version}${testHooks ? '・試験用の仕掛けあり' : ''}）`);
