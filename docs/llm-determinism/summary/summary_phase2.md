| phase | condition | prompt | temperature | pairs | identical | match_rate | unique_outputs | div_pos_min | div_pos_median | margin_median | margin_max |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2 | P2-cpu-2containers | p1_fact | 0.0 | 100 | 100 | 1.0 | 1 |  |  |  |  |
| 2 | P2-cpu-2containers | p1_fact | 0.7 | 100 | 100 | 1.0 | 1 |  |  |  |  |
| 2 | P2-cpu-2containers | p2_story | 0.0 | 100 | 100 | 1.0 | 1 |  |  |  |  |
| 2 | P2-cpu-2containers | p2_story | 0.7 | 100 | 100 | 1.0 | 1 |  |  |  |  |
| 2 | P2-cpu-2containers | p3_code | 0.0 | 100 | 100 | 1.0 | 1 |  |  |  |  |
| 2 | P2-cpu-2containers | p3_code | 0.7 | 100 | 100 | 1.0 | 1 |  |  |  |  |

分岐ペア数: 0


## 補足（Phase 2）

- CPU 経路（llama.cpp）。同じイメージ・モデル・起動オプションの2コンテナ。A は CPU 0-3、B は CPU 4-7 に固定。
- 600組・1,200件。A と B で、テキスト・トークン列・logprob・top-5 候補の値がすべて同一。
- 1,200件すべてが Phase 1 CPU 経路の出力とも（数値まで）同一。
- 送信時刻のずれ: 中央値 1.56 ms、最大 6.23 ms。両方が同時に処理中だった時間の割合: 中央値 99.8%、最小 92.7%（クライアント側の時刻から計算）。
- 別GPUでの比較は、GPU が1枚のため未実施。
