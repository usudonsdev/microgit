# 共有フォルダ版（Chrome 拡張）を Chrome ウェブストアに出す手順

| 項目 | 内容 |
|---|---|
| 書いた日 | 2026-12-15 |
| 対象 | `drive-extension/`（verEve フォルダ履歴 / verEve Folder History）0.1.0 |
| 状態 | **未登録**。コード・試験・ストアの説明文・画面写真・アイコン・プライバシーポリシーはそろった。運営者の作業（§1〜§4）と実機の確認（§5）が残る |
| 設計 | [drive-extension-design.md](./drive-extension-design.md)、形式 [drive-extension-format.md](./drive-extension-format.md) |
| 貼る文 | [drive-extension/store/listing-ja.md](../drive-extension/store/listing-ja.md)・[listing-en.md](../drive-extension/store/listing-en.md) |

印: 【運営者】は運営者が手で行うこと（アカウント・支払い・判断）。【確認】は登録の前に原文・実機で確かめること。このセッションでは、Chrome ウェブストアの文書（developer.chrome.com）に、ネットワークの都合で直接は届かず、検索の要約で確かめた。手順の画面の名前は変わりうるので、迷ったらダッシュボードの表示に従う。

---

## 0. 出す前のチェックリスト（短い版）

- [ ] §5 の実機の確認（少なくとも 5.1 の 1〜6）を済ませ、結果を §5 の表に書いた
- [ ] `drive-extension` で `npm ci && npm run lint && npm test && npm run e2e && npm run package` が通る（CI の `Drive extension (Chrome)` も緑）
- [ ] ダッシュボードの「テストの手順」に §3.4.1 の文を入れた。公開の範囲は「限定公開」（§3.5）
- [ ] 連絡先のメールの確認が済んでいる（§1）
- [ ] リポジトリの直下で `npm run check:versions` が通る
- [ ] `drive-extension/CHANGELOG.md` の版の見出しが、出す版と同じ
- [ ] このブランチが master にマージされ、プライバシーポリシーの URL が開ける
- [ ] デベロッパー アカウントの登録・確認が済んでいる（§1）
- [ ] zip・画像・文を登録して「審査に送信」した（§3）
- [ ] 公開されたら、タグ `drive-v<版>` を打ち、CHANGELOG の「未公開」を日付に直した（§4）

## 1. デベロッパー アカウント【運営者】

1. Chrome ウェブストアのデベロッパー ダッシュボード（https://chrome.google.com/webstore/devconsole ）に、出す人の Google アカウントで入る。【確認】個人のアカウントと、組織用（グループの発行者）のどちらで出すかを先に決める（あとで移すのは手間）。
2. 登録料を払う（一度だけ。2026-12 時点で 5 米ドルと理解している【確認】）。
3. 発行者の表示名、連絡先のメールを設定する。**連絡先のメールは確認（届いたメールのリンクを押す）を済ませないと、アイテムを公開できない**【確認】。審査の結果・ポリシーの連絡もこのメールに届くので、ふだん読むアドレスにする。表示名は「usudonsdev」など、リポジトリと同じ名前が分かりやすい。
4. 2 段階認証が要る（ストアの決まり【確認】）。
5. 【確認】「取引業者（トレーダー）」かどうかの申告（EU のデジタルサービス法）。無料で配る個人の OSS なら「取引業者ではない」の見込み。運営者が判断する。

## 2. 名前と商標の確認【運営者】【確認】

- 名前は商標を含まない「verEve フォルダ履歴 / verEve Folder History」にした（理由と根拠は [drive-extension-design.md](./drive-extension-design.md) §6）。
- 登録の前に、Chrome ウェブストアのブランドの決まり（https://developer.chrome.com/docs/webstore/branding ）と、プログラム ポリシー（https://developer.chrome.com/docs/webstore/program-policies ）の原文を読み、説明文の「パソコン版 Google ドライブ™」（Google の日本語の正式な製品名は「パソコン版 Google ドライブ」）の書き方と、末尾の帰属の文（「Google ドライブ および Google Drive は Google LLC の商標です。…承認したものではありません。」）が決まりに合うことを確かめる。
- ™ の付け方（決めたこと）: 短い説明・詳しい説明のそれぞれで、Google の商標を**最初に書くところにだけ** ™ を付け、2 回目からは付けない（Google のブランドの決まりの一般的な書き方。原文で違えば直す）。プライバシーポリシーと画面の中の文には付けない。
- verEve の名前そのもの（VS Code の拡張機能と同じ名前）を使うことは、運営者の決定（2026-10-26）の範囲内。

## 3. 登録

### 3.1 zip を作る

```bash
cd drive-extension
npm ci
npm run lint
npm test
npm run e2e        # 画面写真は .e2e-shots/（git に入れない）に撮る
npm run e2e -- --store-screenshots   # ストア用の画面写真（store/screenshots/）を撮り直すときだけ
npm run package    # → drive-extension/vereve-drive-<版>.zip
```

`npm run package` は、権限・CSP・版・_locales・アイコン・試験用の仕掛けが無いこと、などを zip を読み直して確かめ、外れていたら失敗する（[drive-extension-design.md](./drive-extension-design.md) §8）。CI（`.github/workflows/drive-extension.yml`）の成果物の zip を使ってもよい（同じコミットなら、日付を固定しているので同じバイト列になる）。

### 3.2 新しいアイテムを作る

1. ダッシュボードで「新しいアイテム」→ zip を上げる。
2. 【確認】manifest の読み込みで警告が出ないこと。`options_page` は `options.html`（# の付かないふつうのファイル。開くと履歴の画面の設定 `app.html#settings` へ移る）。

### 3.3 ストアの掲載情報（Store listing）

| 欄 | 入れるもの |
|---|---|
| 説明（詳しい説明） | `store/listing-ja.md` の「詳しい説明」。英語の掲載を足すなら `listing-en.md` |
| カテゴリ | 仕事効率化 > ツール（Productivity > Tools）の見込み |
| 言語 | 日本語（英語を足す場合は、言語ごとに説明と画像を入れる） |
| アイコン | zip の中の 128px が使われる（`static/icons/icon128.png`）。ストアの「ストア アイコン」欄が別にあれば同じファイル |
| スクリーンショット | `store/screenshots/1-files.png`〜`5-setup.png`（1280×800、5 枚） |
| 小さなプロモーション タイル | `store/promo-440x280.png`（440×280）【確認】必須かどうか |
| 公式 URL・ホームページ | `https://github.com/usudonsdev/microgit`（任意） |
| サポートの URL | `https://github.com/usudonsdev/microgit/issues`（任意） |

### 3.4 プライバシーへの取り組み（Privacy practices）

`store/listing-ja.md` の「用途は 1 つ」「権限ごとの理由」「データの使用」をそのまま入れる。

- 単一用途（Single purpose）の説明
- 権限ごとの理由: `storage`・`unlimitedStorage`・`alarms`（ホストの権限は無し）
- リモートのコード: 「使っていない」
- データの使用: 「収集しない（どの種類にもチェックしない）」の見込み。**運営者が判断する**。迷う点は listing-ja.md に書いた（ファイルの内容を読むが、端末の外へは利用者が選んだフォルダにしか書かない）
- 3 つの宣誓にチェック
- プライバシーポリシーの URL: `https://github.com/usudonsdev/microgit/blob/master/drive-extension/store/privacy-policy.md`（master にマージされてから有効）

### 3.4.1 審査員向けのテスト手順（ダッシュボードの「テストの手順」欄。任意だが入れる）

審査の担当者は Drive for desktop を持っていないことが多い。拡張機能は、ふつうのローカルのフォルダだけで全部の記録・戻すを試せるので、そう書く。ログインの情報は要らない。

```
Google のアカウントや、パソコン版 Google ドライブは不要です。
1. 拡張機能を入れると「はじめの設定」のタブが開きます（開かなければツールバーのアイコン →「はじめの設定をする」）。
2. PC の名前に任意の文字を入れ、「次へ」。
3. 「フォルダを選ぶ」で、任意のローカルのフォルダ（例: デスクトップに作った空のフォルダ）を選び、Chrome の確認で編集（書き込み）を許可します。
4. チームの段では「今は共有しない（あとで設定）」を押します（チームを作って試す場合は「チームを作る」。フォルダの中に .microgit-history が作られます）。
5. そのフォルダにテキストファイルを保存し、1 分待つか、ツールバーのアイコンの「今すぐ確認」を押します。
6. ツールバーのアイコンの「履歴を見る」で開く画面に、そのファイルが出ます。ファイルを編集して保存し、もう一度 5 をすると、版が 2 つ並び、違いが色分けで出ます。
7. 古い版の「この版に戻す」で、ファイルの中身が戻ります。
画面は日本語です。ネットワークの通信はしません。
```

Testing instructions (English, if the dashboard asks in English):

```
No Google account or Google Drive for desktop is needed.
1. After install, the setup tab opens (or click the toolbar icon, then "はじめの設定をする" / start setup).
2. Enter any PC name and click "次へ" (Next).
3. Click "フォルダを選ぶ" (Choose folder), pick any local folder (e.g. an empty folder on the desktop) and allow Chrome to edit it.
4. On the team step click "今は共有しない（あとで設定）" (Not now).
5. Save a text file into that folder, then wait 1 minute or click "今すぐ確認" (Check now) in the toolbar popup.
6. The file appears in the history page (toolbar icon, then "履歴を見る" / view history). Edit and save it again, repeat step 5: two versions are listed and the diff is shown.
7. Click "この版に戻す" (Restore this version) on the older version; the file content is restored.
The UI is Japanese. The extension makes no network requests.
```

### 3.5 配布

- 公開の範囲: **最初の登録は「限定公開」（Unlisted。リンクを知っている人だけが入れられ、ストアの検索には出ない）を勧める**。§5 の実機の確認の多くは本物の Drive for desktop が要り、まだ済んでいない。チームで試してから「公開」に変える（変えるのに審査はふつう要らない【確認】）。【運営者】
- 地域: すべての地域（日本語の画面なので、日本だけにする選択もある）。【運営者】
- 価格: 無料。

### 3.6 審査に送信

- 審査は数日〜数週間かかることがある【確認】。新しい発行者の最初のアイテムは長めのことがある。
- 審査で聞かれやすいこと（事前に説明文で答えてある）:
  - `unlimitedStorage` を使う理由 → 全部の版を PC に持つため
  - File System Access でフォルダを読み書きする理由 → 単一用途の中心。利用者が選んだフォルダだけ
  - 「Google ドライブ」の言葉 → 互換を示すだけ・帰属を書いた・名前とロゴに使っていない
- 却下されたら、理由のメールに従って直し、版を上げて出し直す（同じ版の番号は使い直せない）。

## 4. 公開したあと【運営者】

1. `drive-extension/CHANGELOG.md` の `## [0.1.0] - 未公開…` を公開日に直す。
2. 公開した zip を作ったコミットに、注釈つきのタグ `drive-v0.1.0` を打って push する（`git tag -a drive-v0.1.0 <コミット> -m "verEve フォルダ履歴 0.1.0"`）。クラウドのセッションからはタグを push できなかった（[versioning.md](./versioning.md) §4 の注記）ので、手元で行う。
3. README の Chrome 拡張の節に、ストアのページの URL を足す。
4. 次の変更からは、版を上げてから出す（[versioning.md](./versioning.md)）。ストアの説明文だけの変更は、版を上げずにダッシュボードで直す。

## 5. 実機で確かめること（登録の前に、少なくとも 5.1 を）

E2E は、本物のフォルダを選ぶ画面・本物のローカルのフォルダの許可・本物の Drive の同期を、試験用の仕掛け（OPFS のフォルダと、中身の写し）で置き換えている（[drive-extension-design.md](./drive-extension-design.md) §8）。次は実機でしか確かめられない。結果をこの表の「結果」に書き、設計の文書の【未検証】を直す。

### 5.1 1 台で（Windows と macOS の Chrome、それぞれ）

| # | 確かめること | 手順 | 期待 | 結果 |
|---|---|---|---|---|
| 1 | 拡張機能を読み込める | `chrome://extensions` → デベロッパー モード → 「パッケージ化されていない拡張機能を読み込む」で `drive-extension/dist` | エラーが出ない。「はじめの設定」が開く | 未 |
| 2 | Drive for desktop のフォルダを選べる | はじめの設定で、`G:\共有ドライブ\<チーム>`（Windows）・`~/Library/CloudStorage/GoogleDrive-…/共有ドライブ/<チーム>`（macOS）の中のフォルダを選ぶ。ドライブのルート（`G:\`）も試す | 中のフォルダは選べ、「書き込めます」と出る。ルートを選べるかを記録する | 未 |
| 3 | 保存が記録される | Word・Excel で保存し、1〜2 分待つ。メモ帳で保存する | 一時ファイル（`~$…`）が一覧に出ず、版が増える | 未 |
| 4 | 許可がブラウザの再起動で残るか | Chrome を完全に終了して起動し直し、ツールバーのアイコンを見る | 「!」が出るか出ないかを記録する。出たら、ポップアップの「フォルダへのアクセスを許可する」で 1 回で戻るか、履歴の画面が開くか | 未 |
| 5 | 前の版に戻す | Word で開いていない状態で戻す。開いている状態でも試す | 閉じていれば戻る。開いているときの振る舞い（失敗の文が出るか）を記録する | 未 |
| 6 | `.crswap` の扱い | 戻したあと、Drive の Web 画面で共有フォルダに `.crswap` が残っていないか | 残らない | 未 |
| 7 | 大きいフォルダ | 数千ファイル・数 GB のフォルダで、最初の確認と 2 回目の確認の時間 | 2 回目は数秒（読むのは変わったファイルだけ） | 未 |
| 8 | 改名（`move()`）がローカルのフォルダで使えるか | チームを作って共有に出したあと、設定の「困ったとき」の診断の行を見る | 「改名（move）が使えました」なら §4.5 の【未検証】を直す。「写しで書いた」と出ても共有と取り込みは動く（読み手はハッシュで確かめる）が、出た文（失敗の名前）を記録する | 未 |
| 9 | 戻すときに今の中身を守る（H1） | 設定の大きさの上限を 1 MB にし、記録済みのファイルを 1 MB より大きくしてから前の版に戻す。Word で開いたまま保存を続けているファイルも試す | 「大きさの上限を超えているので記録できません」「保存の途中か…読めません」と出て、ファイルが変わらない | 未 |
| 10 | フォルダを選び直しても前の履歴が漏れない（H2） | フォルダ A で記録・共有に出す → 設定の「フォルダを選び直す」で別のチームのフォルダ B を選んで参加 → 共有に出す | B の `.microgit-history/log/` の記録に、A のファイルの名前が出てこない | 未 |
| 11 | Mac の濁点の名前（M2） | Mac で「が.txt」のような名前のファイルを記録し、Windows の人が取り込んで、Drive が本文を運んだあと Mac で前の版に戻す | 同じ名前のファイルが 2 つにならない。Drive が運んだ本文を自分の保存として記録しない | 未 |

### 5.2 2 台で（元の設計 §6 の 1〜3・5・6）

| # | 確かめること（元の設計 §6） | 期待 | 結果 |
|---|---|---|---|
| 1 | Drive for desktop が `.microgit-history`（先頭がドット）を同期するか（§6 の 1） | 同期される。されなければ、フォルダの名前を変える設計（形式の版を上げる）が要る | 未 |
| 2 | 2 台で共有に出したときの、チャンクと記録の届く順序・遅れ・重複（§6 の 2） | 記録が先に届いても「同期待ち」になり、後で取り込める。`… (1)` の重複が出ても取り込める | 未 |
| 3 | ストリーミング（オンライン専用）とミラーリングでの違い（§6 の 3） | ストリーミングでも、取り込みのときにファイルが読み込まれて取り込める。読めなければ「同期待ち」 | 未 |
| 4 | 閲覧者の権限の人が共有に出したとき（§6 の 5） | はじめの設定の「書き込めるか」で止まる。止まらなければ、共有に出すで失敗の文が出る | 未 |
| 5 | 履歴のフォルダを誤って消したとき（§6 の 6） | 「履歴のフォルダが見つかりません」と出て、書き込まない。チームを作り直したあと、共有に出すと全部出し直せる（別のチームになるので、全員が参加し直す） | 未 |
| 6 | Drive が本文を運んだとき、自分の保存にしない | 取り込んでから本文が届いた場合は記録が増えない。本文が先なら記録が増え、「同じ内容が他の系列にも」が付く | 未 |
| 7 | Office の文書での節約（§6 の 4） | 小さな編集で、共有に出すときに書く部品の数を記録する（Office の文書は中身が ZIP なので、節約は小さい見込み） | 未 |

## 6. 既知の制限（説明文に書いたもの）

- Chrome が動いている間だけ記録する。確かめは約 1 分ごと（最短 30 秒、`chrome.alarms` の最小）。
- パソコン版の Chrome（Chromium 系）だけ。Firefox・Safari・スマートフォン・Chromebook は対象外（File System Access が要り、Drive for desktop も無い）。
- チームで共有するにはパソコン版 Google ドライブが要る。
- フォルダの許可が切れると、許可し直すまで記録が止まる。
- 拡張機能を削除すると、この PC の履歴が消える。
- 画面は日本語だけ（英語の掲載文には、そう書いた）。
