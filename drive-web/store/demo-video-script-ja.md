# OAuth の確認に出すデモ動画の台本【運営者が撮る】

Google の OAuth の確認（制限付きスコープ `drive`）で出す動画。YouTube に「限定公開」で上げ、URL を申請の欄に貼る。
3〜5 分、音声は無くてよい（字幕か画面の文字で足りる）【確認: 求められる長さ・言語】。画面の言語は英語にしておくと審査の人に伝わりやすい
（Chrome の言語を英語にすると、拡張の名前と画面は `_locales/en` の英語になる）。

## 用意

- 審査に出すのと同じ版の拡張（`VEREVE_CLIENT_ID` を入れてビルドしたもの。ID がストアのアイテム ID と同じであること。setup §4）
- Google アカウント 2 つ（A と B）。どちらも同意画面の「テストユーザー」に入れておく
- A の Drive にフォルダを 1 つ作り、B と編集者で共有する。中に見本の Excel（`drive-web` のデモと同じような作り物）を置き、Drive の上で 2〜3 回書き換えて版を作っておく
- 録画は画面全体（アドレスバーが写るように）。個人のメールアドレスが写る所は、後でぼかすか、見せてよいアカウントを使う

## 撮る順（1 本で続けて）

| # | 画面 | 見せること | 審査で見られる点 |
|---|---|---|---|
| 1 | `chrome://extensions` | 拡張が入っていて、ID が見える | ストアの拡張と同じもの |
| 2 | A で Drive を開き、Excel を選ぶ | 右下に「verEve の履歴」のボタンが出る。押す | 利用者の操作から始まる |
| 3 | Google の同意画面 | **アドレスバーの `client_id=…` を拡大**、アプリ名、求めるスコープ（Drive の全部）を見せて「許可」 | クライアント ID・アプリ名・スコープが申請と同じ |
| 4 | 拡張の画面 | 「Drive に残っている版を取り込む」。グラフに版が並ぶ | `revisions` を読む理由 |
| 5 | Drive に戻る | 同じフォルダに `.vereve` フォルダができている | 書き込みの理由・書く場所が限られる |
| 6 | 拡張の画面 | ブランチを作る、説明を付けて版を残す | 書き込みの理由 |
| 7 | B に切り替え（別のプロフィール）、同じ Excel で「verEve の履歴」 | **A が作った履歴が B にも見える** | `drive.file` で足りない理由 1（共同作業の履歴） |
| 8 | 拡張の画面 | 2 つの版を比べ、セルの差分を見せる | アプリの中心の機能 |
| 9 | 拡張の画面 | 前の版に「戻す」。Drive のファイルが戻り、戻したことも版に残る | 書き込みの理由 |
| 10 | 拡張の画面 | 「サインアウト」 | トークンの取り消し |

## 字幕に入れる文（英語）

1. "verEve File History keeps versions and branches of a Drive file. It has no server; everything runs in the browser."
3. "The app requests only the Drive scope. The client ID in the address bar matches the one in this verification request."
5. "History is stored in a .vereve folder next to the file, so collaborators who share the folder see the same history."
7. "A second account opens the same file and sees history written by the first account. drive.file cannot read these files."
9. "Restoring writes the old version back to the same file. The restore itself is recorded as a new version."
