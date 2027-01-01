#!/usr/bin/env node
// Zenn の記事を正本にして、Qiita の同じ記事を書き換える。
// なぜ: 同じ記事を Zenn と Qiita の両方に出しているので、直すたびに 2 か所を手で合わせると食い違うため。
// 使い方:
//   node scripts/zenn-to-qiita.mjs [--publish] [スラッグ ...]
//   スラッグを省くと qiita/items.json に載っている記事すべて。--publish が無ければ変換結果を qiita/out/ に書くだけ（API は呼ばない）。
//   --publish のときは環境変数 QIITA_TOKEN（Qiita の個人用アクセストークン、スコープ write_qiita）が要る。
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const map = JSON.parse(readFileSync(join(root, 'qiita/items.json'), 'utf8'));
const args = process.argv.slice(2);
const publish = args.includes('--publish');
const wanted = args.filter((a) => !a.startsWith('--'));
const slugs = (wanted.length ? wanted : Object.keys(map)).filter((s) => !s.startsWith('_'));

// 画像は GitHub に置いたものを URL で読ませる（Qiita へのアップロードは API に無いため）。
// Actions の中では今のリポジトリ名、手元では元の名前を使う。
const repo = process.env.GITHUB_REPOSITORY || 'usudonsdev/microgit';
const branch = process.env.QIITA_IMAGE_BRANCH || 'master';
const rawBase = `https://raw.githubusercontent.com/${repo}/${branch}/images/`;

export function convert(zenn, slug) {
  const fm = zenn.match(/^---\n([\s\S]*?)\n---\n/);
  if (!fm) throw new Error(`${slug}: front matter がありません`);
  const title = (fm[1].match(/^title:\s*"(.*)"\s*$/m) || [])[1];
  if (!title) throw new Error(`${slug}: title が読めません`);
  let body = zenn.slice(fm[0].length);
  // Zenn だけの書き方を Qiita の書き方に直す
  body = body.replaceAll('](/images/', `](${rawBase}`);
  body = body.replace(/(\]\([^)\s]+) =\d*x\d*\)/g, '$1)'); // 画像の大きさの指定（=480x）は Qiita に無い
  body = body.replace(/^:::details (.*)$/gm, '<details><summary>$1</summary>\n');
  body = body.replace(/^:::$/gm, '\n</details>');
  const head = `この記事は Zenn に投稿した記事と同じ内容です。\nhttps://zenn.dev/usudonsdev/articles/${slug}\n\n`;
  return { title, body: head + body.replace(/^\n+/, '') };
}

async function patch(id, item) {
  const res = await fetch(`https://qiita.com/api/v2/items/${id}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${process.env.QIITA_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(item),
  });
  if (!res.ok) throw new Error(`Qiita ${id}: HTTP ${res.status} ${await res.text()}`);
  return (await res.json()).url;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (publish && !process.env.QIITA_TOKEN) {
    console.error('QIITA_TOKEN がありません');
    process.exit(1);
  }
  let failed = false;
  for (const slug of slugs) {
    const entry = map[slug];
    if (!entry) { console.error(`${slug}: qiita/items.json にありません`); failed = true; continue; }
    const path = join(root, 'articles', `${slug}.md`);
    if (!existsSync(path)) { console.error(`${slug}: ${path} がありません`); failed = true; continue; }
    const { title, body } = convert(readFileSync(path, 'utf8'), slug);
    mkdirSync(join(root, 'qiita/out'), { recursive: true });
    writeFileSync(join(root, 'qiita/out', `${slug}.md`), body);
    if (!publish) { console.log(`${slug}: qiita/out/${slug}.md に書きました（API は呼んでいません）`); continue; }
    // private は送らない（公開済みの記事を限定共有に戻すことは API でできず、送ると失敗するため）
    const tags = entry.tags.map((name) => ({ name, versions: [] }));
    try {
      console.log(`${slug}: 更新しました ${await patch(entry.qiita_id, { title, body, tags })}`);
    } catch (e) { console.error(String(e)); failed = true; }
  }
  process.exit(failed ? 1 : 0);
}
