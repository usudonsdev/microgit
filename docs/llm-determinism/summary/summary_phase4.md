| phase | condition | prompt | temperature | pairs | identical | match_rate | unique_outputs | div_pos_min | div_pos_median | margin_median | margin_max |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 4 | P4a-load-seqs1 | p1_fact | 0.0 | 100 | 100 | 1.0 | 1 |  |  |  |  |
| 4 | P4a-load-seqs1 | p1_fact | 0.7 | 100 | 100 | 1.0 | 1 |  |  |  |  |
| 4 | P4a-load-seqs1 | p2_story | 0.0 | 100 | 100 | 1.0 | 1 |  |  |  |  |
| 4 | P4a-load-seqs1 | p2_story | 0.7 | 100 | 100 | 1.0 | 1 |  |  |  |  |
| 4 | P4a-load-seqs1 | p3_code | 0.0 | 100 | 100 | 1.0 | 1 |  |  |  |  |
| 4 | P4a-load-seqs1 | p3_code | 0.7 | 100 | 100 | 1.0 | 1 |  |  |  |  |
| 4 | P4b-control-noload | p1_fact | 0.0 | 5 | 5 | 1.0 | 1 |  |  |  |  |
| 4 | P4b-control-noload | p1_fact | 0.7 | 5 | 5 | 1.0 | 1 |  |  |  |  |
| 4 | P4b-control-noload | p2_story | 0.0 | 5 | 5 | 1.0 | 1 |  |  |  |  |
| 4 | P4b-control-noload | p2_story | 0.7 | 5 | 5 | 1.0 | 1 |  |  |  |  |
| 4 | P4b-control-noload | p3_code | 0.0 | 5 | 5 | 1.0 | 1 |  |  |  |  |
| 4 | P4b-control-noload | p3_code | 0.7 | 5 | 5 | 1.0 | 1 |  |  |  |  |
| 4 | P4b-load-batching | p1_fact | 0.0 | 100 | 29 | 0.29 | 30 | 6 | 38 | 0.0 | 0.25 |
| 4 | P4b-load-batching | p1_fact | 0.7 | 100 | 2 | 0.02 | 105 | 29 | 56 | 0.375 | 2.375 |
| 4 | P4b-load-batching | p2_story | 0.0 | 100 | 10 | 0.1 | 53 | 140 | 140 | 0.0 | 0.125 |
| 4 | P4b-load-batching | p2_story | 0.7 | 100 | 7 | 0.07 | 121 | 26 | 43 | 0.5 | 6.75 |
| 4 | P4b-load-batching | p3_code | 0.0 | 100 | 26 | 0.26 | 35 | 31 | 132 | 0.125 | 0.25 |
| 4 | P4b-load-batching | p3_code | 0.7 | 100 | 10 | 0.1 | 35 | 19 | 197 | 0.25 | 1.25 |

分岐ペア数: 516

| phase | condition | prompt | T | trial | 分岐位置 | margin | 基準側トークン | 相手側トークン |
|---|---|---|---|---|---|---|---|---|
| 4 | P4b-load-batching | p1_fact | 0.0 | 1 | 134 | 0.0000 | `'HTTPS'` | `'一方'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 3 | 26 | 0.1250 | `'HTTP'` | `'1'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 4 | 26 | 0.2500 | `'HTTP'` | `'1'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 5 | 26 | 0.0000 | `'1'` | `'HTTP'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 6 | 26 | 0.1250 | `'HTTP'` | `'1'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 7 | 134 | 0.0000 | `'HTTPS'` | `'一方'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 8 | 134 | 0.0000 | `'HTTPS'` | `'一方'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 9 | 38 | 0.0625 | `'1'` | `'ウェ'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 10 | 6 | 0.0000 | `'通信'` | `'ブラ'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 11 | 134 | 0.0000 | `'HTTPS'` | `'一方'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 12 | 71 | 0.0000 | `'内容'` | `'コンテンツ'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 13 | 6 | 0.0000 | `'通信'` | `'ブラ'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 15 | 6 | 0.0000 | `'通信'` | `'ブラ'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 16 | 6 | 0.0000 | `'通信'` | `'ブラ'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 18 | 26 | 0.2500 | `'HTTP'` | `'1'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 19 | 71 | 0.0000 | `'内容'` | `'コンテンツ'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 20 | 6 | 0.1250 | `'ブラ'` | `'通信'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 21 | 6 | 0.0000 | `'通信'` | `'ブラ'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 25 | 71 | 0.0625 | `'コンテンツ'` | `'内容'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 26 | 26 | 0.1250 | `'HTTP'` | `'1'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 27 | 134 | 0.0000 | `'HTTPS'` | `'一方'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 28 | 26 | 0.1250 | `'HTTP'` | `'1'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 29 | 26 | 0.0000 | `'1'` | `'HTTP'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 30 | 26 | 0.0000 | `'1'` | `'HTTP'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 31 | 38 | 0.0625 | `'1'` | `'ウェ'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 32 | 24 | 0.0000 | `'と'` | `'です'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 33 | 71 | 0.1250 | `'コンテンツ'` | `'内容'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 35 | 26 | 0.0000 | `'1'` | `'HTTP'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 37 | 38 | 0.0625 | `'1'` | `'ウェ'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 38 | 6 | 0.0000 | `'通信'` | `'ブラ'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 40 | 81 | 0.0000 | `'送'` | `'形式'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 41 | 71 | 0.0000 | `'内容'` | `'コンテンツ'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 42 | 134 | 0.1250 | `'一方'` | `'HTTPS'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 44 | 81 | 0.0000 | `'送'` | `'形式'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 46 | 148 | 0.1250 | `'と'` | `'の'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 48 | 6 | 0.0625 | `'ブラ'` | `'通信'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 49 | 6 | 0.0625 | `'ブラ'` | `'通信'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 50 | 134 | 0.1250 | `'一方'` | `'HTTPS'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 51 | 26 | 0.0000 | `'1'` | `'HTTP'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 54 | 6 | 0.1250 | `'ブラ'` | `'通信'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 55 | 6 | 0.0625 | `'ブラ'` | `'通信'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 56 | 24 | 0.1250 | `'です'` | `'と'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 57 | 134 | 0.0000 | `'HTTPS'` | `'一方'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 58 | 71 | 0.0625 | `'コンテンツ'` | `'内容'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 59 | 134 | 0.1250 | `'一方'` | `'HTTPS'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 60 | 26 | 0.0000 | `'1'` | `'HTTP'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 61 | 148 | 0.1250 | `'と'` | `'の'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 64 | 81 | 0.1875 | `'形式'` | `'送'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 67 | 134 | 0.0000 | `'HTTPS'` | `'一方'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 69 | 134 | 0.1250 | `'一方'` | `'HTTPS'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 70 | 6 | 0.0000 | `'通信'` | `'ブラ'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 71 | 134 | 0.0000 | `'HTTPS'` | `'一方'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 72 | 134 | 0.0000 | `'HTTPS'` | `'一方'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 73 | 6 | 0.0625 | `'ブラ'` | `'通信'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 75 | 6 | 0.1250 | `'ブラ'` | `'通信'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 76 | 26 | 0.0000 | `'1'` | `'HTTP'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 78 | 134 | 0.1250 | `'一方'` | `'HTTPS'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 79 | 148 | 0.1250 | `'と'` | `'の'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 81 | 6 | 0.0625 | `'ブラ'` | `'通信'` |
| 4 | P4b-load-batching | p1_fact | 0.0 | 83 | 6 | 0.0000 | `'通信'` | `'ブラ'` |

（ほか 456 件は divergences.csv を参照）

## 補足（Phase 4）

### 4a: --max-num-seqs 1 ＋負荷（コンテナごとに並行1本）

| condition | prompt | T | pairs | A=B text | A=B logprob | unique text | unique logprob | =P1 text | =P1 logprob | median sec |
|---|---|---|---|---|---|---|---|---|---|---|
| P4a-load-seqs1 | p1_fact | 0.0 | 100 | 100 | 100 | 1 | 1 | 200/200 | 200/200 | 3.7 |
| P4a-load-seqs1 | p1_fact | 0.7 | 100 | 100 | 100 | 1 | 1 | 200/200 | 200/200 | 3.76 |
| P4a-load-seqs1 | p2_story | 0.0 | 100 | 100 | 100 | 1 | 1 | 200/200 | 200/200 | 6.04 |
| P4a-load-seqs1 | p2_story | 0.7 | 100 | 100 | 100 | 1 | 1 | 200/200 | 200/200 | 3.67 |
| P4a-load-seqs1 | p3_code | 0.0 | 100 | 100 | 100 | 1 | 1 | 200/200 | 200/200 | 4.77 |
| P4a-load-seqs1 | p3_code | 0.7 | 100 | 100 | 100 | 1 | 1 | 200/200 | 200/200 | 4.34 |

send skew ms: median 1.82, max 20.37 / overlap: median 0.784, min 0.415

### 4b: --max-num-seqs 256（vLLM の既定値を明示）＋負荷（コンテナごとに並行4本）

| condition | prompt | T | pairs | A=B text | A=B logprob | unique text | unique logprob | =P1 text | =P1 logprob | median sec |
|---|---|---|---|---|---|---|---|---|---|---|
| P4b-load-batching | p1_fact | 0.0 | 100 | 29 | 0 | 30 | 200 | 10/200 | 0/200 | 2.15 |
| P4b-load-batching | p1_fact | 0.7 | 100 | 2 | 0 | 105 | 200 | 17/200 | 0/200 | 2.17 |
| P4b-load-batching | p2_story | 0.0 | 100 | 10 | 0 | 53 | 200 | 59/200 | 0/200 | 4.28 |
| P4b-load-batching | p2_story | 0.7 | 100 | 7 | 0 | 121 | 200 | 33/200 | 0/200 | 2.35 |
| P4b-load-batching | p3_code | 0.0 | 100 | 26 | 0 | 35 | 200 | 92/200 | 0/200 | 3.06 |
| P4b-load-batching | p3_code | 0.7 | 100 | 10 | 0 | 35 | 200 | 3/200 | 0/200 | 2.73 |

send skew ms: median 1.63, max 4.19 / overlap: median 0.984, min 0.283

### 4b の分岐点の詳細

### 温度 0.0

- 一致 65/300 組、分岐 235 組
- 分岐点の1位と2位の差（A・B の大きい方）: 中央値 0.1250、90%点 0.1250、最大 0.2500
- 差が 0.251 以下: 分岐点 235/235、全トークン位置では 5.9%
- A と B が互いの上位2つから選んでいた分岐: 231/235
- 分岐前の、選ばれたトークンの logprob のずれ: 中央値 0.00035、99%点 0.0833

| プロンプト | 位置 | 組数 | 直前の文字列 | A / B の例 | 差 |
|---|---|---|---|---|---|
| p2_story | 140 | 62 | `'。猫の行動と感情'` | `'を'` / `'は'` | 0.125〜0.125 |
| p3_code | 132 | 33 | `'\n```\n\nこの関数'` | `'は'` / `'の'` | 0.125〜0.125 |
| p1_fact | 6 | 18 | `'HTTPとHTTPSは、Web'` | `'通信'` / `'ブラ'` | 0.062〜0.125 |
| p1_fact | 134 | 16 | `'プロトコルです。\n\n'` | `'HTTPS'` / `'一方'` | 0.125〜0.250 |
| p1_fact | 26 | 15 | `'基本的な構造です。\n\n'` | `'HTTP'` / `'1'` | 0.125〜0.250 |
| p2_story | 161 | 11 | `'理解し、物語の'` | `'内容'` / `'進行'` | 0.062〜0.125 |

### 温度 0.7

- 一致 19/300 組、分岐 281 組
- 分岐点の1位と2位の差（A・B の大きい方）: 中央値 0.3750、90%点 3.2500、最大 7.3750
- 差が 0.251 以下: 分岐点 77/281、全トークン位置では 11.3%
- A と B が互いの上位2つから選んでいた分岐: 126/281
- 分岐前の、選ばれたトークンの logprob のずれ: 中央値 0.00019、99%点 0.1049

| プロンプト | 位置 | 組数 | 直前の文字列 | A / B の例 | 差 |
|---|---|---|---|---|---|
| p1_fact | 56 | 38 | `'. **安全性の基準'` | `'：'` / `'**'` | 0.375〜0.500 |
| p3_code | 197 | 38 | `'_series)\n\n# 主関数'` | `'の'` / `'を'` | 0.250〜0.375 |
| p2_story | 26 | 30 | `'猫の家」\n\n猫の'` | `'家'` / `'猫'` | 3.188〜3.312 |
| p2_story | 43 | 29 | `'。猫はいつも、家'` | `'の中'` / `'の中で'` | 0.250〜0.375 |
| p3_code | 226 | 21 | `'onacci`関数は、'` | `'フィ'` / `'n'` | 0.250〜0.500 |
| p3_code | 19 | 20 | `'の示範コードは以下の'` | `'よう'` / `'通り'` | 0.750〜0.750 |

### 条件と読み方

- 4b の処理中件数（2秒ごとの記録）: 各コンテナとも 3〜5件、約87%の時点で 5件。4a は約99%の時点で 1件。
- 負荷リクエストのエラーは 4a・4b とも 0 件。
- 対照（P4b-control-noload）: 4b と同じ起動のまま負荷なしで 30組。すべて A=B、Phase 1 とも数値まで一致。設定変更だけでは割れない。
- 4a と 4b では、同時処理の可否に加えて負荷の本数（1本と4本）も違う。
- 1件の例外なく、4b の 1,200件は logprob の並びがすべて互いに異なる（文章が一致した組も含む）。
- 数値のずれが計算順序や計算の分け方から来ることは、ここでは直接確かめていない。
