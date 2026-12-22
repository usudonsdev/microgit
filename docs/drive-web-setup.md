# Drive 版（Chrome 拡張「verEve ファイル履歴」）を公開する準備【運営者】

2026-12-18（同日、Web のページから Chrome 拡張に変えた。設計 [drive-web-versioning-design.md](./drive-web-versioning-design.md) §3.0）。
ここは運営者が手で行うこと。【確認】は、Google の画面の名前・手順・条件を原文で確かめていないところ
（developer.chrome.com・developers.google.com・support.google.com はこの作業の環境から読めなかった。検索の結果だけで書いた）。

**リポジトリに書かないもの**: Web ストア API のクライアントのシークレット・リフレッシュトークン（GitHub の Environment の Secret だけに置く）、
拡張の秘密鍵（`key` を作った .pem）、アカウントのメール・支払いの情報。
OAuth の**クライアント ID** は秘密ではない（拡張の中に入って誰でも読める）が、プロジェクトごとの値なのでリポジトリには入れず、ビルドのときに入れる。

## 0. 何が要るか

| もの | 何のため | 費用 |
|---|---|---|
| Chrome ウェブストアのデベロッパー登録 | 拡張を出す | 1 回だけの登録料（5 ドル【確認】） |
| Google Cloud のプロジェクト | Drive API・OAuth の同意画面とクライアント・Web ストア API | Drive API の呼び出しは無料の見込み【確認】 |
| 公式サイト（kotobabench.com）の 2 ページ | 紹介（ホームページ）とプライバシーポリシー。OAuth の審査とストアの登録に URL が要る | 既存のサイトに足すだけ（2026-12-22 に作成。PR usudonsdev/portfolio_hub#112、マージで公開） |
| OAuth の確認（制限付きスコープ `drive`） | 誰でもサインインできるようにする | 審査は無料。CASA（セキュリティ評価）は要らない見込み【確認】（設計 §9 U-10） |

サーバーは持たない。利用者のファイルの中身は、利用者のブラウザと Google の間だけを通る。

## 1. Chrome ウェブストアにアイテムを作る（ID を先に決めるため）

OAuth のリダイレクト先（`https://<拡張の ID>.chromiumapp.org/`）が拡張の ID で決まるので、最初に ID を固定する。

1. [Chrome ウェブストア デベロッパー ダッシュボード](https://chrome.google.com/webstore/devconsole) で登録する（2 段階認証が要る【確認】）
2. CI の成果物か手元の `npm run package` の zip（クライアント ID の無いもの。最初は 0.4.0）を「新しいアイテム」として**下書きのまま**上げる。
   掲載用の画像は `npm run store-shots`（`drive-web/.store-shots/` に 1280×800 の 5 枚と 440×280 のタイル）
   → **アイテム ID**（32 文字の a〜p）が決まる。これが本番の拡張の ID
3. 手元で同じ ID で試すには、ダッシュボードの「パッケージ」→「公開鍵を表示」【確認】の鍵を、手元の環境変数
   `VEREVE_EXTENSION_KEY` に入れてビルドする（manifest の `key` に入る。`npm run package` の zip には入れない）。
   リポジトリ・CI には書かない（手元のシェルだけ）

## 2. Google Cloud の設定

1. プロジェクトを作る（例「vereve-file-history」）
2. 「API とサービス」→「ライブラリ」で **Google Drive API** と **Chrome Web Store API** を有効にする
3. 「OAuth 同意画面」（「Google Auth Platform」→「ブランディング」「対象」「データアクセス」【確認】）
   - 対象: **外部**。公開の状態は、審査が通るまで「テスト」（テストユーザーに登録した人だけがサインインできる）
   - アプリ名「verEve ファイル履歴」、サポートのメール、ロゴ（`drive-web/static/icons/icon128.png`）
   - アプリのホームページ: `https://kotobabench.com/vereve/drive/`。プライバシーポリシー: `https://kotobabench.com/vereve/drive/privacy/`
     （portfolio_hub の `site/vereve/drive/`。PR usudonsdev/portfolio_hub#112 のマージで公開。元の文は `drive-web/store/privacy-ja.md`）
   - 承認済みドメイン: `kotobabench.com`
   - スコープ: `https://www.googleapis.com/auth/drive` だけ（`openid`・`email` も足さない。アカウントの見分けは Drive API の `about` で取る）
4. 「認証情報」→「OAuth クライアント ID を作成」→ 種類「**ウェブ アプリケーション**」（「Chrome 拡張機能」の種類は `getAuthToken` 用で、この拡張は使わない）
   - 承認済みのリダイレクト URI: `https://<§1 のアイテム ID>.chromiumapp.org/`
   - JavaScript 生成元は要らない。シークレットは使わない（どこにも書かない）
   - できた**クライアント ID**（`….apps.googleusercontent.com`）を §5 の変数に入れる

## 3. 制限付きスコープの審査（OAuth の確認）

`drive`（全部）は制限付きスコープ。誰でもサインインできるようにするには、同意画面の「アプリを公開」→ 確認の申請が要る。
出すもの（下書きは `drive-web/store/`）:

- **なぜ `drive.file` で足りないか**（`drive-web/store/scope-justification-en.md` を申請の欄に貼る。日本語の元は `scope-justification-ja.md`）
- **デモの動画**（YouTube の限定公開など。撮る順と字幕は `drive-web/store/demo-video-script-ja.md`）: 同意画面でスコープを許すところ → Drive の画面のボタン → 履歴の図 → 差分 → 前の版に戻す、を 1 本で。
  OAuth のクライアント ID が画面のアドレスバーに見える場面を入れる【確認: 求められる映し方】
- ホームページ・プライバシーポリシーの URL（§2）。プライバシーポリシーに「Google API から受け取ったデータの使い方は Google API Services User Data Policy（Limited Use を含む）に従う」と書く
- CASA: 検索で見た限り「制限付きスコープのデータをサーバーに保存・送信する場合」に要る。この拡張はサーバーを持たないので要らない見込み。
  求められたら費用（年 500〜4,500 ドルの見込み）を決めてから進める【確認】

審査が通るまで: 同意画面の「テストユーザー」に足した人（100 人まで【確認】）だけが使える。ストアに先に出す場合は、ストアの説明に「いまは招待した人だけ」と書くか、§6 の `trustedTesters` で出す。

## 4. 手元で試す

```sh
cd drive-web
npm ci
VEREVE_CLIENT_ID=<§2 のクライアント ID> VEREVE_EXTENSION_KEY=<§1 の公開鍵> npm run build
```

Chrome の `chrome://extensions` →「デベロッパー モード」→「パッケージ化されていない拡張機能を読み込む」→ `drive-web/dist/`。
拡張の ID が §1 のアイテム ID と同じになっていること（違えばサインインがリダイレクトの不一致で断られる）。

## 5. GitHub の設定（リリースの CI。`.github/workflows/drive-web-release.yml`）

| 種類 | 名前 | 中身 |
|---|---|---|
| リポジトリの変数 | `VEREVE_CLIENT_ID` | §2 の OAuth クライアント ID |
| Environment `chrome-web-store` | Required reviewers | 運営者（承認するまで審査に出さない） |
| 同 Environment の変数 | `CWS_ITEM_ID` | §1 のアイテム ID |
| 同 Environment の Secret | `CWS_CLIENT_ID`・`CWS_CLIENT_SECRET` | Web ストア API 用の OAuth クライアント（種類「デスクトップ アプリ」。§2 のものとは別に作る） |
| 同 Environment の Secret | `CWS_REFRESH_TOKEN` | 上のクライアントで、スコープ `https://www.googleapis.com/auth/chromewebstore` を許して得たリフレッシュトークン【確認: 取り方は Chrome の「Use the Chrome Web Store API」】 |

Environment を作らずに動かすと GitHub が保護なしで作るので、CI は Required reviewers が無ければ止まる（`ALLOW_UNPROTECTED_PUBLISH=true` で外せるが使わない）。

## 6. 出す（版ごと）

1. `drive-web/package.json` の版と `drive-web/CHANGELOG.md` の見出しを合わせ、main（master）に入れる
2. タグ `drive-web-v<版>` を push（クラウドのセッションからはタグを push できない。手元で）
3. CI: 版の確認 → 試験 → クライアント ID 入りの zip → 拡張を入れた E2E → GitHub Release の下書き → **承認待ち**
4. 承認の前に §7 を確かめて承認 → ストアに上げて審査に出る（`scripts/cws-publish.mjs`）→ GitHub Release を公開
5. ストアの審査が通ったら公開される（数日かかることがある）。CHANGELOG の版に公開日を入れ、公式サイトの紹介を直す

- 練習: Actions の画面から `dry_run=true` で動かすと、ストアに触らず zip まで作る
- 上げるだけ: `upload_only=true`（ストアの画面で見てから手で審査に出す）
- **初回（0.1.0）**: ストアの「ストアの掲載情報」「プライバシーへの取り組み」（単一用途・権限ごとの理由・データの扱いの申告）は API では出せないので、
  ダッシュボードで先に埋める（文は `drive-web/store/listing-ja.md`）。埋めていないと審査に出すところで断られる
- 使う API は Chrome Web Store API v1.1。v2 があることは分かっているが、v1.1 の廃止の有無は原文で確かめていない【確認】。
  止まったら `drive-web/scripts/cws-publish.mjs` の URL を v2 に替える

## 7. 承認の前に確かめること（本物の Drive。設計 §9）

Google のアカウントを 2 つ（A・B）用意し、共有フォルダに、2 人とも編集できる Excel・Word・PowerPoint のファイルを置く。
CI の成果物の zip を展開して「パッケージ化されていない拡張機能」として読み込む（ID を合わせるには §4 のように手元でビルドする）。

| # | 手順 | 見ること |
|---|---|---|
| U-8 | A が拡張を開いてサインイン。いったん閉じてもう一度 | 同意画面に「Drive のすべてのファイル」が出る。2 回目は画面が出ずに入れるか |
| U-9 | A が Drive の一覧でファイルを 1 つ選ぶ／ファイルをプレビューで開く／Office のファイルを Docs の画面で開く | 右下に「verEve の履歴」が出るか。Drive のアップロードの窓と重ならないか。押すとそのファイルが開くか |
| — | A が「Drive に残っている版を取り込む」 | 同じフォルダに `.vereve` ができるか |
| U-3 | A が古い版を選んで「取り出す」 | 取り出せるか（開発者ツールの Network で `Range` の要求に 206 が返るか） |
| — | B が同じファイルを開く | **A が作った図が見えるか** |
| U-5 | A が Excel でシート 1 枚だけ直して保存 → 「Drive の今の版を記録」 | 図の右端の層の大きさ（+○ KB）がファイル全体より十分小さいか |
| U-6 | B が Drive の画面でファイルを開いたまま、A が「この版に戻す」 | B の画面がどうなるか |

結果は設計 §9 の表の「結果」と、`docs/dev-log/binary-versioning/` に書く（記事の材料）。
