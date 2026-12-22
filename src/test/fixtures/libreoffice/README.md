# LibreOffice が保存した見本

`src/test/unit/realFiles.test.ts` が使う。openpyxl・python-docx・python-pptx で作ったファイルを、LibreOffice 24.2（Linux、`soffice --headless --convert-to`）で保存し直したもの（2026-12-22）。

- `base.*`：元、`edit.*`：少し変えたもの、`resaved.*`：`base.*` を LibreOffice でもう一度保存しただけのもの（中身は変えていない）
- 個人の情報は入っていない。Microsoft Office の実機で保存したものではない
- xlsx の `base`・`edit` は 2 回保存し直したもの、`resaved` は 3 回目。1 回目の保存では LibreOffice がグラフに既定の設定を書き足すので、`base` を 1 回目にすると「見た目の設定が変わった」が出る（引き受けた制限）
