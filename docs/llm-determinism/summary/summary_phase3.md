| phase | condition | prompt | temperature | pairs | identical | match_rate | unique_outputs | div_pos_min | div_pos_median | margin_median | margin_max |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 3 | P3-gpu-shared | p1_fact | 0.0 | 100 | 100 | 1.0 | 1 |  |  |  |  |
| 3 | P3-gpu-shared | p1_fact | 0.7 | 100 | 100 | 1.0 | 1 |  |  |  |  |
| 3 | P3-gpu-shared | p2_story | 0.0 | 100 | 100 | 1.0 | 1 |  |  |  |  |
| 3 | P3-gpu-shared | p2_story | 0.7 | 100 | 100 | 1.0 | 1 |  |  |  |  |
| 3 | P3-gpu-shared | p3_code | 0.0 | 100 | 100 | 1.0 | 1 |  |  |  |  |
| 3 | P3-gpu-shared | p3_code | 0.7 | 100 | 100 | 1.0 | 1 |  |  |  |  |

分岐ペア数: 0


## 補足（Phase 3）

| condition | prompt | T | pairs | A=B text | A=B logprob | unique text | unique logprob | =P1 text | =P1 logprob | median sec |
|---|---|---|---|---|---|---|---|---|---|---|
| P3-gpu-shared | p1_fact | 0.0 | 100 | 100 | 100 | 1 | 1 | 200/200 | 200/200 | 2.23 |
| P3-gpu-shared | p1_fact | 0.7 | 100 | 100 | 100 | 1 | 1 | 200/200 | 200/200 | 2.22 |
| P3-gpu-shared | p2_story | 0.0 | 100 | 100 | 100 | 1 | 1 | 200/200 | 200/200 | 4.41 |
| P3-gpu-shared | p2_story | 0.7 | 100 | 100 | 100 | 1 | 1 | 200/200 | 200/200 | 2.05 |
| P3-gpu-shared | p3_code | 0.0 | 100 | 100 | 100 | 1 | 1 | 200/200 | 200/200 | 3.14 |
| P3-gpu-shared | p3_code | 0.7 | 100 | 100 | 100 | 1 | 1 | 200/200 | 200/200 | 2.57 |

send skew ms: median 1.55, max 32.30 / overlap: median 0.994, min 0.942

- GPU 1枚（RTX 5060 Ti）を vLLM 2コンテナで共有。両方とも `--max-num-seqs 1`、`--gpu-memory-utilization 0.3`。
- 1,200件すべてが Phase 1 GPU 経路の出力と、数値（logprob・top-5）まで同一。Phase 1 は `--gpu-memory-utilization 0.45` の別の起動だった。
- seed の対照確認（GPU・p1_fact・温度0.7、先頭64トークン）: seed=42 は一致、43 / 44 は不一致。
- 各コンテナのバッチは常に1件なので、バッチ構成の影響はこの Phase では試していない（Phase 4 で確認）。
