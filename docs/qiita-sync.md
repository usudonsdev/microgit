# Zenn の記事を Qiita にも反映する

- **正本は Zenn の記事**（`articles/<スラッグ>.md`）。Qiita の記事は手で直さない（次の反映で上書きされる）
- master に `articles/`・`images/`・`qiita/items.json` の変更が入ると、Actions の `qiita-sync` が `qiita/items.json` に載っている記事をすべて Qiita の API で書き換える
- 決めたこと（2026-12-18、運営者の依頼「両方に変更を適用するパイプライン」）
  - 変換は `scripts/zenn-to-qiita.mjs`。Zenn だけの書き方を直す：画像の `/images/…` を GitHub の raw の URL に、`=480x` の大きさ指定を外す、`:::details` を `<details>` に。先頭に Zenn へのリンクを足す
  - 画像は Qiita にアップロードしない（API に画像のアップロードが無い）。GitHub 上の `images/` を URL で読ませる。**リポジトリを非公開にすると Qiita の画像が出なくなる**
  - 新しい記事を Qiita に**作る**のは自動にしない（公開は運営者が決めるため）。最初の 1 回は手か API で作り、その ID を `qiita/items.json` に足す
  - `private` は送らない。公開済みの記事を API で限定共有に戻すことはできないため

## 前提（運営者がやること）

- リポジトリのシークレット `QIITA_TOKEN` に、Qiita の個人用アクセストークン（スコープ `write_qiita`）を入れる。GitHub の Settings → Secrets and variables → Actions → New repository secret

## 手元で確かめる

- `node scripts/zenn-to-qiita.mjs` … 変換結果を `qiita/out/<スラッグ>.md` に書くだけ（API は呼ばない。`qiita/out/` は Git に入れない）
- `QIITA_TOKEN=… node scripts/zenn-to-qiita.mjs --publish [スラッグ]` … 実際に書き換える

## 記事を足すとき

1. Qiita に記事を作る（`node scripts/zenn-to-qiita.mjs <スラッグ>` の出力を貼る）
2. Qiita の記事の URL の末尾の ID とタグ（5 個まで）を `qiita/items.json` に足して master に入れる
