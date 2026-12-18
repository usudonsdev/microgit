// dist/ に、配る形（index.html・style.css・app.js）を作る。config.json は入れない（置く場所ごとに運営者が置く）。
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({
    entryPoints: [join(root, 'src/app.ts')],
    bundle: true, format: 'esm', target: 'chrome120', outfile: join(out, 'app.js'),
    minify: true, sourcemap: true, legalComments: 'none', charset: 'utf8',
});
for (const f of ['index.html', 'style.css']) { cpSync(join(root, 'static', f), join(out, f)); }
console.log('dist/ を作りました');
