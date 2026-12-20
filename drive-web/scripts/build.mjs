// dist/ に Chrome 拡張（MV3）の形を作る。dist/ を chrome://extensions の「パッケージ化されていない拡張機能を読み込む」で読み込める。
//
// 環境変数（どれも秘密ではない。リポジトリに書かないのは、Google Cloud のプロジェクトごとの値だから）:
//   VEREVE_CLIENT_ID       OAuth のクライアント ID（….apps.googleusercontent.com）。dist/config.json に入る。
//                          無ければ config.json を作らない（見本だけ動く。本物の Drive は「設定が入っていません」と出す）
//   VEREVE_EXTENSION_KEY   開発用: manifest の key（公開鍵）。手元で読み込んだときの拡張機能の ID を、ストアの ID と同じにする
//                          （OAuth のリダイレクト URI が ID で決まるため）。--store のときは入れない（ストアは key を受け付けない）
// --store: ストアに上げる形（key を入れない）。npm run package が使う
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist');
const store = process.argv.includes('--store');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const common = { bundle: true, target: 'chrome122', minify: true, legalComments: 'none', charset: 'utf8', sourcemap: false };
await build({ ...common, entryPoints: [join(root, 'src/app.ts')], format: 'esm', outfile: join(out, 'app.js') });
await build({ ...common, entryPoints: [join(root, 'src/background.ts')], format: 'iife', outfile: join(out, 'background.js') });
await build({ ...common, entryPoints: [join(root, 'src/content.ts')], format: 'iife', outfile: join(out, 'content.js') });

for (const f of ['app.html', 'style.css', 'icons', '_locales', 'demo']) { cpSync(join(root, 'static', f), join(out, f), { recursive: true }); }

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(join(root, 'static/manifest.json'), 'utf8'));
manifest.version = pkg.version;
const key = process.env.VEREVE_EXTENSION_KEY?.trim();
if (key && !store) { manifest.key = key; }
writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

const clientId = process.env.VEREVE_CLIENT_ID?.trim();
if (clientId) {
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId)) { console.error('VEREVE_CLIENT_ID の形が違います（….apps.googleusercontent.com）'); process.exit(1); }
    writeFileSync(join(out, 'config.json'), `${JSON.stringify({ clientId })}\n`);
}
console.log(`dist/ を作りました（版 ${pkg.version}${clientId ? '' : '・Google につなぐ設定なし（見本だけ）'}${store ? '・ストア用' : key ? '・開発用の key あり' : ''}）`);
