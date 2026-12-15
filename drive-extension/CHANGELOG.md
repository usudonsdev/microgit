# 変更履歴（verEve フォルダ履歴・Chrome 拡張）

共有フォルダ版の Chrome 拡張（`drive-extension/`）の変更履歴。版の決まりは [docs/versioning.md](../docs/versioning.md)（部品「drive」、タグ `drive-v<版>`）。VS Code 拡張の変更履歴はリポジトリの直下の [CHANGELOG.md](../CHANGELOG.md)。

## [0.1.0] - 未公開（2026-12-15 に実装。Chrome ウェブストアへの登録はまだ）

最初の版。設計は [docs/non-engineer-drive-sharing-design.md](../docs/non-engineer-drive-sharing-design.md) と [docs/drive-extension-design.md](../docs/drive-extension-design.md)、形式は [docs/drive-extension-format.md](../docs/drive-extension-format.md)。

### Added
- 選んだフォルダ（Google ドライブ パソコン版で同期している共有フォルダ、またはふつうのフォルダ）を、約 1 分ごと（設定で 30 秒〜60 分）に確かめ、中身が変わったファイルをこの PC（Chrome の拡張機能の保存場所。OPFS と IndexedDB）に記録する。履歴の画面を開いている間は、フォルダの変化を見張ってすぐに記録する（Chrome に FileSystemObserver があるとき）
- 内容で切れ目を決めるチャンク分割（最小 32 KiB・目安 128 KiB・最大 512 KiB）と SHA-256 で、同じ中身を 2 回置かない
- 「共有に出す」: まだ共有していない記録を、共有フォルダの `.microgit-history/` に、チャンク → 確かめ → 記録（一時名で書いて改名）の順で書く
- 「共有から取り込む」: チームの人の記録のうち、中身（チャンク）が全部届いてハッシュが合うものだけを取り込む。足りなければ「同期待ち」にする。Drive の競合コピー（`… (1)`）を扱う
- Drive が運んできたチームの人の版を、この PC の保存として記録し直さない
- チームの目印（`team.json`）。チームが違う・形式が新しいフォルダには書かない
- ファイルごとの版の並び（自分の系列とチームの人の系列）、文字のファイルの違いの表示（UTF-8・Shift_JIS）、版のダウンロード、前の版に戻す（戻す前の状態も記録し、「元に戻す」ができる）
- はじめの設定（PC の名前・フォルダ・チーム）、設定（間隔・大きさの上限・記録しないファイル）、保存場所の使用量、書き出し、全部消す
- ツールバーのバッジ: まだ共有していない記録の数。フォルダの許可が切れたら「!」
