# Zenn・Qiita の新しい記事を X に投稿する仕組み

運営者の依頼（2026-12-18）：「Zenn と Qiita の記事を書いたときに Twitter にツイートするパイプラインを作りたい」。

- ワークフロー: [.github/workflows/tweet-articles.yml](../.github/workflows/tweet-articles.yml)
- スクリプト: [scripts/tweet-new-articles.mjs](../scripts/tweet-new-articles.mjs)（依存なし、Node 20）
- テスト: `node --test scripts/test/tweet-new-articles.test.mjs`
- 拡張機能の配布物ではない（`.github/**`・`scripts/**`・`docs/**` は `.vscodeignore` で除外）ので、版は上げない。

## 流れ

1. 30 分ごと（`17,47 * * * *`）に GitHub Actions が動く。手動（workflow_dispatch、`dry_run` あり）でも動かせる。
2. `https://zenn.dev/<ZENN_USER>/feed`（RSS 2.0）と `https://qiita.com/<QIITA_USER>/feed`（Atom）を読む。
3. ブランチ `bot/tweeted-articles` の `tweeted.json`（投稿済み URL の一覧）に無く、公開から `MAX_AGE_HOURS`（既定 72 時間）以内の記事を、古い順に最大 `MAX_POSTS_PER_RUN`（既定 3）本投稿する。
4. 投稿に成功するたびに `tweeted.json` に書き、最後に（失敗があっても）`bot/tweeted-articles` に push する。

文面の既定は次のとおり。題が長くて 280（日本語は 1 字 2、URL は 23 で数える）を超えるときは題の末尾を「…」で切る。

```
Zennに記事を書きました📝

<題>
<URL>
```

## 準備（運営者がやること）

1. X の開発者ポータルでアプリを作り、**User authentication settings で App permissions を Read and write にする**。そのあとで Access Token / Secret を発行する（Read のまま発行した鍵では投稿できない。権限を変えたら再発行が要る）。X API の料金体系（投稿数の上限・従量課金）は変わりやすいので、ポータルで今の条件を確かめること。
2. リポジトリの Settings → Secrets and variables → Actions に、Secrets として次の 4 つを登録する。
   - `X_API_KEY`（API Key / Consumer Key）
   - `X_API_SECRET`（API Key Secret）
   - `X_ACCESS_TOKEN`
   - `X_ACCESS_TOKEN_SECRET`
3. 任意で Variables を設定する（無ければ既定値）。
   - `ZENN_USER` / `QIITA_USER`（既定 `usudonsdev`。Variables を空にしても既定値になる。片方の媒体を止めたいときはワークフローでその環境変数を空文字にする）
   - `TWEET_TEMPLATE`（`{site}` `{title}` `{url}` を置き換える。改行はそのまま入れる）
   - `MAX_AGE_HOURS`、`MAX_POSTS_PER_RUN`
4. ワークフローを master に入れる（schedule は既定ブランチのものだけが動く）。
5. 最初の 1 回は「種まき」になる：`bot/tweeted-articles` が無いので、そのときフィードにある記事を全部「投稿済み」として記録し、**何も投稿しない**。過去記事を一斉に投稿しないため。手動実行（dry_run なし）で先に済ませておくとよい。
6. 文面を確かめたいときは手動実行で `dry_run` にチェックを入れる（投稿も記録もしない）。

ある記事を投稿し直したいときは、`bot/tweeted-articles` の `tweeted.json` からその URL を消す（公開から `MAX_AGE_HOURS` を過ぎていれば投稿されない）。

## 設計判断

### フィードを定期的に読む（採用）

- Zenn も Qiita も、利用者ごとのフィードが認証なしで読める。同じ仕組みで両方を扱える。
- 「公開された」ことを公開先が知っている状態で判定できる。Zenn は GitHub 連携で `articles/` を push してから反映まで少し遅れるが、フィードに出た時点で URL が有効なので、リンク切れの投稿にならない。
- Qiita の記事はこのリポジトリに無い（Qiita のサイトで直接書いている）ので、リポジトリの変化では拾えない。

### 却下した案

- **`articles/` への push で `published: true` への変化を見て投稿する**：Zenn にしか効かず、Zenn 側の反映より先に投稿してリンクが 404 になりうる。予約公開（`published_at`）も扱えない。
- **IFTTT・Zapier などの外部サービスの RSS→X 連携**：設定がリポジトリに残らず、後続のエージェントが読めない。無料枠や X 連携の可否も変わりやすい。
- **状態を持たず「前回の実行から今回までに公開された記事」を投稿する**：GitHub Actions の schedule は遅延・欠落が普通にあり、取りこぼしや二重投稿になる。
- **状態を master のファイルにコミットする**：30 分ごとの実行のたびに master の履歴が汚れ、CI（ci.yml は master への push で走る）も動く。ブランチ保護があると push できない。→ 履歴だけの別ブランチ `bot/tweeted-articles` にした。
- **状態を actions/cache に置く**：7 日使わないと消え、消えたら種まきに戻るだけなので害は小さいが、中身を人が見て直せない。

### 二重投稿・大量投稿を防ぐ不変条件

- 状態ファイルが無いときは投稿しない（種まき）。状態ブランチを消すと種まきからやり直しになる。
- 成功した投稿はすぐ記録し、記録の push はジョブが失敗しても行う（`if: always()`）。投稿は成功したが push が失敗した場合だけ、次の回に二重投稿しうる（既知の制限）。
- `concurrency` で 1 本ずつ走らせる。
- `MAX_AGE_HOURS` より古い記事は、記録に無くても投稿しない（状態が壊れたときの保険）。
- 1 回の投稿は `MAX_POSTS_PER_RUN` 本まで。残りは次の回。
- URL はクエリ・ハッシュを落として比べる。記事を更新しても URL は変わらないので、再投稿されない。

### 既知の制限・未確認

- フィードは新しい順に 20 本前後しか載らない。1 回の空白の間に 20 本以上出すと古い分を取りこぼす（実際には起きない想定）。
- X API への実際の投稿はまだ試していない（鍵が無い）。署名（OAuth 1.0a、HMAC-SHA1、JSON 本文は署名に含めない）は仕様どおりに書いたが、初回の本番で確かめること。失敗するとジョブが赤くなり、記録は付かないので次の回に再挑戦する。
- Zenn のフィードには本（books）・スクラップは出ない。記事だけ。
- 2026-12-18 時点で、種まきの dry run では Zenn 12 本・Qiita 1 本を読めた。
