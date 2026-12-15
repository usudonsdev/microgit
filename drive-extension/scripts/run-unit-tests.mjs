#!/usr/bin/env node
/**
 * 単体テストを流す。test/unit/*.test.ts を esbuild で .test-out/ に束ね、node --test で走らせる。
 * なぜ束ねるか: CI の Node 20 は TypeScript をそのまま読めない（型を外す機能が無い）。tsc で出すより速く、
 * 拡張機能の本体と同じ esbuild で変換するので、本体と同じ形のコードを試せる。
 */
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, '.test-out');
fs.rmSync(OUT, { recursive: true, force: true });
const entries = fs.readdirSync(path.join(ROOT, 'test/unit')).filter((f) => f.endsWith('.test.ts')).map((f) => path.join(ROOT, 'test/unit', f));
await build({
    entryPoints: entries, outdir: OUT, bundle: true, platform: 'node', format: 'esm', target: 'node20',
    outExtension: { '.js': '.mjs' }, sourcemap: 'inline', logLevel: 'warning',
});
const files = fs.readdirSync(OUT).filter((f) => f.endsWith('.test.mjs')).map((f) => path.join(OUT, f));
try {
    execFileSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
} catch {
    process.exit(1);
}
