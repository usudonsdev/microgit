# verEve フォルダ履歴（共有フォルダ版の Chrome 拡張）— 開発者向け

パソコン版 Google ドライブ（Google Drive for desktop）で同期しているフォルダを約 1 分ごとに確かめ、変わったファイルの版をこの PC に残し、明示の操作でチームと共有する Chrome 拡張機能。VS Code の拡張機能（リポジトリの直下）とは別の部品で、版・変更履歴・タグ（`drive-v<版>`）も別に持つ。

- 設計（なぜこの形か・却下した案・Chrome の制約）: [docs/drive-extension-design.md](../docs/drive-extension-design.md)
- 共有フォルダに置く履歴の形式: [docs/drive-extension-format.md](../docs/drive-extension-format.md)
- 元の設計（非エンジニア向けの共有）: [docs/non-engineer-drive-sharing-design.md](../docs/non-engineer-drive-sharing-design.md)
- ストアに出す手順・実機で確かめること: [docs/drive-extension-release.md](../docs/drive-extension-release.md)
- 版の決まり: [docs/versioning.md](../docs/versioning.md)

## コマンド（このフォルダで）

| コマンド | すること |
|---|---|
| `npm ci` | 依存を入れる（Node 20 以上） |
| `npm run build` | `dist/` にストア用を作る（試験用の仕掛けは入らない） |
| `npm run build:e2e` | `dist-e2e/` に試験用の仕掛け（`src/testhooks.ts`）入りを作る |
| `npm run lint` | 型の確認・ESLint・構成の確認（`scripts/static-checks.mjs`） |
| `npm test` | 単体試験（`test/unit/`。メモリ上のフォルダ `MemVfs` で中心の処理を試す） |
| `npm run e2e` | Playwright で Chromium に拡張機能を読み込み、2 つのプロファイルで記録・共有・取り込み・戻すを通す。画面写真は `.e2e-shots/`（git に入れない）に撮る。ストア用の画面写真（`store/screenshots/`）を撮り直すのは `npm run e2e -- --store-screenshots` のときだけ。`node test/e2e/run.mjs --headed` で画面を出す、`--no-alarm` で 30 秒待つ段を飛ばす |
| `npm run package` | `vereve-drive-<版>.zip` を作り、読み直して権限・CSP・版・試験用の仕掛けが無いことなどを確かめる |
| `npm run icons` | `store/icon.svg` から `static/icons/*.png` と `store/promo-440x280.png` を描き直す（Playwright を使う） |

E2E とアイコンには Playwright の Chromium が要る。入っていなければ `npx playwright install chromium`（CI は `--with-deps`）。入っている場所が既定でなければ `PLAYWRIGHT_BROWSERS_PATH` を渡す。拡張機能は新しいヘッドレス（`channel: 'chromium'`）でしか動かない。

## 手で試す

1. `npm run build`
2. Chrome で `chrome://extensions` → デベロッパー モード → 「パッケージ化されていない拡張機能を読み込む」→ `drive-extension/dist`
3. 「はじめの設定」が開くので、パソコン版 Google ドライブの中の共有フォルダ（なければ普通のフォルダ）を選ぶ

## 配置

```
src/
  core/        画面にも Chrome にも依存しない中心の処理（Node で単体試験する）
    vfs.ts       フォルダの読み書きの口（本番は HandleVfs、試験は MemVfs）
    engine.ts    確認（scan）・共有に出す（publish）・取り込む（fetch）・戻す（restore）
    cdc.ts       内容で区切るチャンク分け（Gear、FastCDC 風）
    blobs.ts     チャンクの保存と、ハッシュで確かめる読み出し
    model.ts     記録・目録の形と検査（形式は docs/drive-extension-format.md）
    ignore.ts    一時ファイルなどを除く決まり
    diff.ts text.ts  文字の差分・文字コードの判定
  platform/    Chrome の API に合わせる層（File System Access・OPFS・IndexedDB・chrome.storage）
  ui/          画面（はじめの設定・ファイル一覧・タイムライン・共有・設定）
  background.ts  service worker（chrome.alarms で定期の確認）
  popup.ts app.ts  ポップアップと全画面
  options.ts     オプションの入口（options.html → app.html#settings へ移るだけ）
  testhooks.ts   E2E だけで使う仕掛け（ストア用には入らない。package.mjs が確かめる）
static/        manifest.json・_locales・HTML・CSS・アイコン
scripts/       build・単体試験の実行・zip・ストア用 zip の確認・構成の確認・アイコン描画
test/unit/     単体試験  test/e2e/run.mjs  E2E
store/         ストアの説明文（日本語・英語）・プライバシーポリシー・画面写真・プロモーション画像
```

## 守ること

- 権限は `storage`・`unlimitedStorage`・`alarms` だけ。ホストの権限・コンテンツ スクリプト・OAuth・外部への通信を足さない（足すなら設計の文書を先に直す。ストアの審査とプライバシーポリシーにも響く）
- `innerHTML` などで文字列から HTML を作らない（ESLint で止める）。リモートのコード・`eval` を使わない
- 共有フォルダへは「仮の名前で書いて、確かめてから名前を変える」を崩さない（docs/drive-extension-design.md §5）。改名が使えないときの写し（`renameOrCopy`）は、読み手がハッシュで確かめることが前提（§4.5）
- `src/` に `.js` を置かない（esbuild が `.ts` の代わりに古い `.js` を束ねる。`scripts/static-checks.mjs` が止める）
- 戻す（restore）は、今の中身が記録できているとき（ディスクの大きさと更新時刻が索引と一致）だけ書く。この確かめを外さない（設計 §5）
- 配るもの（`src/`・`static/`・`package.json`・`scripts/build.mjs`）を変えたら、`package.json` と `static/manifest.json` の版を一緒に上げ、`CHANGELOG.md` に書く。リポジトリの直下で `npm run check:versions` が通ること
