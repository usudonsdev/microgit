# Drive 版（drive-web）を本物の Google ドライブにつなぐ準備【運営者】

2026-12-18。設計は [drive-web-versioning-design.md](./drive-web-versioning-design.md)。ここは運営者が手で行うこと。
【確認】は、Google の画面の名前・手順を原文で確かめていないところ（画面は変わりやすい）。秘密（クライアントのシークレットなど）は
このアプリでは使わない（ブラウザだけで動くため、シークレットを持たない OAuth のクライアントにする）。

## 0. 何が要るか

| もの | 何のため | 費用 |
|---|---|---|
| 置き場所（HTTPS の固定の URL） | ページ（`drive-web/dist/` と `config.json`）を置く。「アプリで開く」の行き先と、サインインの許可元になる | 静的なファイルだけ。無料の枠で足りる見込み |
| Google Cloud のプロジェクト | Drive API・Picker API・OAuth のクライアント・Drive UI integration | Drive API と Picker API の呼び出しは無料の見込み【確認】 |

サーバーは要らない。利用者のファイルの中身は、利用者のブラウザと Google の間だけを通る（開発者の置き場所には届かない）。

## 1. 置き場所を決める

ページは静的なファイルだけ（`npm run build` で `drive-web/dist/` にできる `index.html`・`app.js`・`style.css` と、§3 の `config.json`）。

候補（運営者が決める）:

- kotobabench.com のサブドメイン（ほかのサイトと同じ Amplify。例 `drive.kotobabench.com`）
- GitHub Pages（このリポジトリは非公開なので、非公開のリポジトリから Pages を出すには有料のプランが要る【確認】）
- そのほかの静的ホスティング

決めたら、その URL の origin（例 `https://drive.kotobabench.com`）を §2 で使う。
**CSP**: `static/index.html` の `<meta http-equiv="Content-Security-Policy">` が、Google のサインイン・Picker・Drive API だけを許している。置き場所の側でヘッダーの CSP を付けるなら、同じ中身にする。

**ほかのページの枠（iframe）に入れさせない**: CSP の `frame-ancestors` は `<meta>` では効かない（ブラウザが無視する）。置き場所のサーバーの応答ヘッダーに `Content-Security-Policy: frame-ancestors 'none'`（と、古いブラウザ向けに `X-Frame-Options: DENY`）を付ける。付けられない置き場所でも、画面は枠の中だと動かずに案内を出す（`src/app.ts` の `framed()`）が、ヘッダーが本筋。見えない枠の上で「戻す」「採用」を押させる攻撃（クリックジャッキング）を防ぐため。

## 2. Google Cloud の設定

1. Google Cloud コンソールでプロジェクトを作る（例「vereve-drive」）。**プロジェクト番号**を控える（`config.json` の `appId`）
2. 「API とサービス」→「ライブラリ」で **Google Drive API** と **Google Picker API** を有効にする
3. 「OAuth 同意画面」（「Google Auth Platform」【確認】）:
   - ユーザーの種類: Workspace の組織の中だけで使うなら「内部」（審査が要らない）。組織の外の人にも使ってもらうなら「外部」
   - スコープ: `.../auth/drive.file` と `.../auth/drive.install` だけ。`drive`（全部）は足さない（制限付きスコープで、審査とセキュリティ評価が要る）
   - 「外部」で公開するときは、アプリのホームページ・プライバシーポリシーの URL と、ブランドの確認が要る【確認】。`drive.file` は審査の重いスコープではない見込み【確認】
4. 「認証情報」→「OAuth クライアント ID を作成」→ 種類「ウェブ アプリケーション」
   - 承認済みの JavaScript 生成元: §1 の origin と、手元で試すための `http://localhost:8787`
   - リダイレクト URI は要らない（トークンをポップアップで受け取る方式）
   - できた**クライアント ID**（`….apps.googleusercontent.com`）を控える。シークレットは使わない（どこにも書かない）
5. 「認証情報」→「API キーを作成」（Picker のため）
   - アプリケーションの制限: HTTP リファラー（§1 の origin と `http://localhost:8787`）
   - API の制限: Google Picker API だけ
6. **Drive UI integration**: 「API とサービス」→ Google Drive API →「Drive UI の統合」【確認: 画面の名前】
   - アプリの名前「verEve」、短い説明・アイコン
   - **Open URL**: §1 の URL（末尾の `/` まで。Drive が `?state=...` を付けて開く）
   - 既定の MIME タイプ・拡張子: `xlsx` `xlsm` `docx` `pptx` `pdf` `png` `jpg` `mp4` `mov` `mp3` `m4a` `wav` など（後で足せる）
   - 「複数のファイルを開く」は使わない
   - 「アプリで開く」に出るのは、利用者がこのアプリを一度許可したあと（`drive.install` のスコープ）。組織の全員に出すには、
     Google Workspace Marketplace に組織の中だけの掲載（非公開のリスト）をして、管理者が入れる方法がある【確認】

参考: [Configure a Drive UI integration](https://developers.google.com/drive/v3/web/enable-sdk)、
[Integrate with Drive UI's "Open with"](https://developers.google.com/drive/integrate-open)、
[Choose Google Drive API scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)

## 3. config.json を置く

`dist/` と同じ場所に置く（リポジトリには入れない。`.gitignore` 済み）。秘密ではないが、プロジェクトごとの値なので置き場所ごとに置く。

```json
{ "clientId": "1234567890-xxxx.apps.googleusercontent.com", "apiKey": "AIza...", "appId": "1234567890" }
```

手元で試すとき: `cd drive-web && npm run build` のあと `dist/config.json` に置き、`node scripts/serve.mjs`（`http://localhost:8787/`）。
`npm run build`・`npm run serve` は `dist/` を作り直すので、そのあとに置き直す。

## 4. 本物で最初に確かめること（設計 §9）

Google のアカウントを 2 つ（A・B）用意し、共有ドライブ（または共有フォルダ）に、2 人とも編集できる Excel のファイルを置く。

| # | 手順 | 見ること |
|---|---|---|
| U-4 | A が Drive の画面でファイルを右クリック →「アプリで開く」→ verEve | 開けるか。開けなければ、画面の URL の `state=` の中身を控える |
| U-2 | A が「Drive に残っている版を取り込む」 | 同じフォルダに `.vereve` ができるか。「フォルダを選んでください」と出たら、選んで続けられるか |
| U-3 | A が古い版を選んで「取り出す」 | 取り出せるか（大きいファイルなら、ブラウザの開発者ツールの Network で `Range` の要求に 206 が返るか） |
| U-1 | B が同じファイルを「アプリで開く」 | **A が作った図（版の一覧）が見えるか**。見えなければ、この設計の前提が崩れる（設計 §9 の手へ） |
| U-5 | A が Excel でシート 1 枚だけ直して保存 → verEve で「Drive の今の版を記録」 | 図の右端の層の大きさ（+○ KB）。ファイル全体に近ければ、Excel が変えていない部品も圧縮し直している |
| U-6 | B が Drive の画面でファイルを開いたまま、A が「この版に戻す」 | B の画面がどうなるか |

結果は設計 §9 の表の「結果」と、`docs/dev-log/binary-versioning/` に書く（記事の材料）。
