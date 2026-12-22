# ストアと審査に出す文（下書き）

Chrome ウェブストアの登録と、Google の OAuth の確認（制限付きスコープ `drive`）に出す文の下書き。
手順は [docs/drive-web-setup.md](../../docs/drive-web-setup.md)。拡張の権限・扱うデータを変えたら、ここも同じ変更で直す
（`scripts/package.mjs` が権限の増減で失敗するので、そのとき一緒に直す）。

| ファイル | 出す先 |
|---|---|
| `listing-ja.md` | ウェブストアの「ストアの掲載情報」「プライバシーへの取り組み」 |
| `privacy-ja.md` | プライバシーポリシーの元の文。公開したのは https://kotobabench.com/vereve/drive/privacy/ （その URL を同意画面とストアに書く。紹介のページは https://kotobabench.com/vereve/drive/ ） |
| `scope-justification-ja.md` | OAuth の確認で「なぜこのスコープが要るか」 |
| `scope-justification-en.md` | 同じ中身の英語（申請の欄に貼る。審査は英語で読まれる） |
| `demo-video-script-ja.md` | OAuth の確認に出すデモ動画の撮り方（順番・見せる点・英語の字幕） |

【確認】の付いたところは、原文（Google の規約・画面）で確かめていない。出す前に運営者が確かめる。
Google ドライブ™ は Google LLC の商標。名前とアイコンに Google のロゴ・名前を使わない。
