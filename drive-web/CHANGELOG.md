# 変更履歴（verEve Drive 版 / drive-web）

版の決まりは [docs/versioning.md](../docs/versioning.md)。設計は [docs/drive-web-versioning-design.md](../docs/drive-web-versioning-design.md)。

## [0.1.0] - 未公開

試作 0（設計 §6）。

### Added
- Drive の画面の「アプリで開く」から開く入口（`state` を読む）と、Google Picker でファイルを選ぶ入口。権限は `drive.file` と `drive.install` だけ
- 版を **層** で持つ: ファイルを部品（Office の ZIP の中の部品、それ以外はファイル全体）とチャンク（1 MB を超える部品は内容で区切る）に分け、版ごとに新しく要ったものだけを 1 つの層のファイルにして、同じフォルダの `.vereve/` に置く。組み立てたファイルはバイト単位で元と同じ（SHA-256 で確かめる）
- Drive に残っている版（ふつう 30 日分）の取り込み、Drive の今の版の記録
- ブランチ（作る・手元のファイルを上げる・本線に採用する）。Drive のファイルはいつも本線の最新
- 前の版に戻す（Drive に新しい版として上げる。今の中身は残る）。上書きの前に、記録していない Drive の変更を自動で記録する
- Git Graph のような図、版の詳しい説明、部品ごとの差分（Excel はシートの名前、PowerPoint はスライドの番号で出す）、取り出し（ダウンロード）
- 層の合計と、Drive の版で丸ごと持つ場合の容量の比べ
- 見本（`?demo=1`。メモリの上の Drive。Google につながない）
