# verEve Drive 版（drive-web）— 開発者向け

Google ドライブの画面から開き、ファイルの版を **層** で残し、GitLab のリポジトリの画面に寄せた画面（コミット・ブランチ・グラフ・比較）でブランチを見て、
前の版にさかのぼる **Chrome 拡張「verEve ファイル履歴」**（MV3。Chrome ウェブストアで公開する）。サーバーも置き場所も無く、計算はすべてブラウザの中。VS Code の拡張機能（リポジトリの直下）とは別の部品で、
版・変更履歴・タグ（`drive-web-v<版>`）も別に持つ。

- 設計（要件・決定・形・確かめていないこと）: [docs/drive-web-versioning-design.md](../docs/drive-web-versioning-design.md)
- 公開の準備（OAuth・ウェブストア・CI の変数。運営者）: [docs/drive-web-setup.md](../docs/drive-web-setup.md)
- ストアと審査に出す文の下書き: [store/](store/)
- 記事の材料（試したこと・測ったこと）: [docs/dev-log/binary-versioning/](../docs/dev-log/binary-versioning/)

## コマンド（このフォルダで。Node 22.18 以上）

| コマンド | すること |
|---|---|
| `npm ci` | 依存を入れる（esbuild・TypeScript・Playwright。動くときに使うものは無い） |
| `npm run build` | `dist/`（拡張の中身）を作る。環境変数 `VEREVE_CLIENT_ID`（OAuth のクライアント ID → `dist/config.json`）、`VEREVE_EXTENSION_KEY`（手元で拡張の ID を固定する manifest の `key`） |
| `npm run package` | ストアに出す zip（`vereve-file-history-<版>.zip`。`key` を入れない）を作り、読み直して権限・CSP・リモートのコードの無いことなどを確かめる。`-- --require-config` でクライアント ID 入りを必須にする |
| `npm run lint` | 型の確認と構成の確認（`innerHTML` などを使っていないか） |
| `npm test` | 単体試験（Node が `.ts` の型を取り除いてそのまま動かす。`test/unit/`） |
| `npm run e2e` | 拡張を Chromium に読み込み、入口（URL を貼る・Drive の画面のボタン）と見本を通す（取り込み・部品とセルの差分・行の挿入・ブランチ・比較・採用・戻す・取り出し・Word の本文と PowerPoint のスライドの差分・音声の区間とタグ・動画の場面と音の区間）。画面写真は `.e2e-shots/` |

試すとき: `npm run build` のあと、Chrome の `chrome://extensions` →「デベロッパー モード」→「パッケージ化されていない拡張機能を読み込む」→ `dist/`。
拡張のボタンかアドレス `chrome-extension://<ID>/app.html?demo=1` で見本（Excel）、`?demo=docx`・`?demo=pptx`・`?demo=audio`・`?demo=video` で Word・PowerPoint・音声・動画の見本。
本物の Drive につなぐには `VEREVE_CLIENT_ID` と、OAuth のクライアントに登録した ID に合わせる `VEREVE_EXTENSION_KEY` が要る（docs/drive-web-setup.md §4）。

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
    audio.ts     音声の差分（帯域ごとの強さ → 時間の対応付け → 足した・消した・変えた・音量だけの区間）。WAV はここで読める
    audiotags.ts 音声のタグ（ID3v2・ID3v1・WAV の INFO・FLAC の Vorbis コメント）
    video.ts     動画の差分（コマを 16×9 の絵にする → 時間の対応付け → 足した・消した・変えた場面と見本の絵。音の区間も）
    timealign.ts 時間の列どうしの対応付け（音声と動画が共有。Needleman–Wunsch と区間へのまとめ）
    textdiff.ts  かたまりの並びの差分と、かたまりの中の文字の差分
    seqdiff.ts   Myers の差分（行・かたまり・文字の対応付けで共有）
    xmlscan.ts   XML を正規表現で読むための小道具（DOMParser に頼らない。Node で試験するため）
    parts.ts     ZIP の部品の名前 → 利用者の名前（シート「経費」・スライド 3）
    engine.ts    1 つのファイルの履歴の操作（取り込む・記録・ブランチ・上げる・戻す・採用・取り出す・比べる）
    drive.ts     Drive の口。fakeDrive.ts はメモリの上の Drive（見本と試験）
  platform/    本物の Drive（gdrive.ts）、サインイン（chromeauth.ts。launchWebAuthFlow）、手元のキャッシュ（idbcache.ts）、音声を読む口（audiodecode.ts。Web Audio）、動画のコマを取る口（videoframes.ts。<video> と canvas）
  ui/          画面（dom.ts・icons.ts・graph.ts・view.ts）。GitLab のリポジトリの画面に寄せた構成（設計 §3.1）
  demo/        見本のファイル（Excel の予算表・Word の企画書・PowerPoint の提案資料・音声の曲・動画を、それぞれ 4 回直した履歴。動画は static/demo/ の webm を scripts/make-demo-video.sh で作る）
    driveurl.ts  Drive・Docs の URL からファイルの ID を取る
  app.ts       拡張の画面（app.html）の入口（見本・?id=・URL を貼る）
  background.ts  拡張のボタン・content script からの「開いて」を受けて app.html を開く
  content.ts   Drive の画面の右下の「verEve の履歴」ボタン（Shadow DOM。選んだ行の data-id か URL から ID を取る）
static/        manifest.json（版はビルドで入る）・app.html・style.css・アイコン・_locales（ja・en）
scripts/       build.mjs・package.mjs（ストアの zip と検査）・cws-publish.mjs（ウェブストアに上げる。リリースの CI）・static-checks.mjs
```

## 守ること

- OAuth のスコープは `drive` だけ、拡張の権限は `identity`・`storage`・`activeTab` だけ（設計 §3.0）。増やすなら設計と `store/` の理由・プライバシーポリシーも同じ変更で直す（`scripts/package.mjs` が止める）
- リモートのコードを使わない（外のスクリプト・`eval`・ソースマップを入れない。MV3 とストアの審査）。トークンは `chrome.storage.session` だけに置く
- OAuth のクライアント ID・拡張の key はリポジトリに書かない（ビルドの環境変数）
- 文字列から HTML を作らない（`innerHTML` などは `scripts/static-checks.mjs` が止める）。ファイル名・説明・作者は他の人が書いたもの
- Drive のファイルを上書きする前に、記録していない Drive の変更を記録する（`engine.ts` の `ensureRecorded`）。外さない
- 組み立てた中身は SHA-256 を確かめてから使う・上げる（`layers.ts` の `materialize`）。外さない
- 層・目録・repo.json の形を変えるときは、設計 §4.2 を先に直し、`format` を上げる
- 配るもの（`src/`・`static/`・`package.json`・`scripts/build.mjs`・`scripts/zip.mjs`）を変えたら `package.json` の版を上げ、`CHANGELOG.md` に書く（未公開の版なら、その版の見出しに書き足す）。リポジトリの直下で `npm run check:versions`
