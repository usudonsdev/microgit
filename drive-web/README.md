# verEve Drive 版（drive-web）— 開発者向け

Google ドライブの画面の「アプリで開く」から開き、ファイルの版を **層** で残し、GitLab のリポジトリの画面に寄せた画面（コミット・ブランチ・グラフ・比較）でブランチを見て、
前の版にさかのぼる Web のページ。サーバーは無く、計算はすべてブラウザの中。VS Code の拡張機能（リポジトリの直下）とは別の部品で、
版・変更履歴・タグ（`drive-web-v<版>`）も別に持つ。

- 設計（要件・決定・形・確かめていないこと）: [docs/drive-web-versioning-design.md](../docs/drive-web-versioning-design.md)
- 本物の Drive につなぐ準備（運営者）: [docs/drive-web-setup.md](../docs/drive-web-setup.md)
- 記事の材料（試したこと・測ったこと）: [docs/dev-log/binary-versioning/](../docs/dev-log/binary-versioning/)

## コマンド（このフォルダで。Node 22.18 以上）

| コマンド | すること |
|---|---|
| `npm ci` | 依存を入れる（esbuild・TypeScript・Playwright。動くときに使うものは無い） |
| `npm run build` | `dist/` を作る |
| `npm run serve` | 作って `http://localhost:8787/` で出す。`?demo=1` で見本（Excel）、`?demo=docx`・`?demo=pptx` で Word・PowerPoint の見本 |
| `npm run lint` | 型の確認と構成の確認（`innerHTML` などを使っていないか） |
| `npm test` | 単体試験（Node が `.ts` の型を取り除いてそのまま動かす。`test/unit/`） |
| `npm run e2e` | 見本を Chromium で通す（取り込み・部品とセルの差分・行の挿入・ブランチ・比較・採用・戻す・取り出し・Word の本文と PowerPoint のスライドの差分）。画面写真は `.e2e-shots/` |

## 配置

```
src/
  core/        画面にも Google にも依存しない中心の処理（Node で単体試験する）
    zip.ts       ZIP を部品の区間に分ける（展開しない。つなぐと元に戻る）
    cdc.ts       大きな部品を内容で区切る（TranslayFS のブロック単位のコピーアップに当たる）
    layers.ts    部品とチャンク → 目録と層。組み立て（SHA-256 で確かめる）・部品ごとの差分
    repo.ts      図の情報（コミット・ブランチ・層の置き場所）、同時に書いたときの混ぜ方
    layout.ts    Git Graph のような図の配置
    xlsx.ts      Excel のセルの差分（文字の表・共有の式・行の対応付け）
    docx.ts      Word の本文 → かたまり（段落・見出し・箇条書き・表の行・画像）
    pptx.ts      PowerPoint のスライド → かたまり、スライドの対応付け（変えた・足した・消した・動かした）
    textdiff.ts  かたまりの並びの差分と、かたまりの中の文字の差分
    seqdiff.ts   Myers の差分（行・かたまり・文字の対応付けで共有）
    xmlscan.ts   XML を正規表現で読むための小道具（DOMParser に頼らない。Node で試験するため）
    parts.ts     ZIP の部品の名前 → 利用者の名前（シート「経費」・スライド 3）
    engine.ts    1 つのファイルの履歴の操作（取り込む・記録・ブランチ・上げる・戻す・採用・取り出す・比べる）
    drive.ts     Drive の口。fakeDrive.ts はメモリの上の Drive（見本と試験）
  platform/    本物の Drive（gdrive.ts）、サインインと Picker（google.ts）、手元のキャッシュ（idbcache.ts）
  ui/          画面（dom.ts・icons.ts・graph.ts・view.ts）。GitLab のリポジトリの画面に寄せた構成（設計 §3.1）
  demo/        見本のファイル（Excel の予算表・Word の企画書・PowerPoint の提案資料を、それぞれ 4 回直した履歴）
  app.ts       入口（見本・「アプリで開く」・Picker）
```

## 守ること

- 権限は `drive.file` と `drive.install` だけ。`drive`（全部）を足さない（設計 §3）
- 文字列から HTML を作らない（`innerHTML` などは `scripts/static-checks.mjs` が止める）。ファイル名・説明・作者は他の人が書いたもの
- Drive のファイルを上書きする前に、記録していない Drive の変更を記録する（`engine.ts` の `ensureRecorded`）。外さない
- 組み立てた中身は SHA-256 を確かめてから使う・上げる（`layers.ts` の `materialize`）。外さない
- 層・目録・repo.json の形を変えるときは、設計 §4.2 を先に直し、`format` を上げる
- 配るもの（`src/`・`static/`・`package.json`・`scripts/build.mjs`）を変えたら `package.json` の版を上げ、`CHANGELOG.md` に書く（未公開の版なら、その版の見出しに書き足す）。リポジトリの直下で `npm run check:versions`
