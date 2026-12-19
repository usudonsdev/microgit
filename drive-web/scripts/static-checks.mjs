// 文字列から HTML を作るもの・リモートのコードを動かすものを src/ に入れない（他の人が書いたファイル名・説明を画面に出すため）
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const BAD = [/\.innerHTML\b/, /\.outerHTML\b/, /insertAdjacentHTML/, /document\.write/, /\beval\s*\(/, /new Function\s*\(/];
const errors = [];
function walk(d) {
    for (const f of readdirSync(d)) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) { walk(p); continue; }
        if (!p.endsWith('.ts')) { continue; }
        readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
            for (const b of BAD) { if (b.test(line)) { errors.push(`${p.slice(root.length + 1)}:${i + 1}: ${b} は使わない`); } }
        });
    }
}
walk(join(root, 'src'));
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
console.log('構成の確認: OK');
