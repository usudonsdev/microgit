| phase | condition | prompt | temperature | pairs | identical | match_rate | unique_outputs | div_pos_min | div_pos_median | margin_median | margin_max |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 5 | P5-control-noload | p1_fact | 0.0 | 5 | 5 | 1.0 | 1 |  |  |  |  |
| 5 | P5-control-noload | p1_fact | 0.7 | 5 | 5 | 1.0 | 1 |  |  |  |  |
| 5 | P5-control-noload | p2_story | 0.0 | 5 | 5 | 1.0 | 1 |  |  |  |  |
| 5 | P5-control-noload | p2_story | 0.7 | 5 | 5 | 1.0 | 1 |  |  |  |  |
| 5 | P5-control-noload | p3_code | 0.0 | 5 | 5 | 1.0 | 1 |  |  |  |  |
| 5 | P5-control-noload | p3_code | 0.7 | 5 | 5 | 1.0 | 1 |  |  |  |  |
| 5 | P5-load-batching-invariant | p1_fact | 0.0 | 100 | 100 | 1.0 | 1 |  |  |  |  |
| 5 | P5-load-batching-invariant | p1_fact | 0.7 | 100 | 100 | 1.0 | 1 |  |  |  |  |
| 5 | P5-load-batching-invariant | p2_story | 0.0 | 100 | 100 | 1.0 | 1 |  |  |  |  |
| 5 | P5-load-batching-invariant | p2_story | 0.7 | 100 | 100 | 1.0 | 1 |  |  |  |  |
| 5 | P5-load-batching-invariant | p3_code | 0.0 | 100 | 100 | 1.0 | 1 |  |  |  |  |
| 5 | P5-load-batching-invariant | p3_code | 0.7 | 100 | 100 | 1.0 | 1 |  |  |  |  |

分岐ペア数: 0


## 補足（Phase 5）

表の「=P1」は、Phase 1 ではなく負荷なしの対照（P5-control-noload）との比較。

| condition | prompt | T | pairs | A=B text | A=B logprob | unique text | unique logprob | =P1 text | =P1 logprob | median sec |
|---|---|---|---|---|---|---|---|---|---|---|
| P5-load-batching-invariant | p1_fact | 0.0 | 100 | 100 | 100 | 1 | 1 | 200/200 | 200/200 | 4.78 |
| P5-load-batching-invariant | p1_fact | 0.7 | 100 | 100 | 100 | 1 | 1 | 200/200 | 200/200 | 4.79 |
| P5-load-batching-invariant | p2_story | 0.0 | 100 | 100 | 100 | 1 | 1 | 200/200 | 200/200 | 9.52 |
| P5-load-batching-invariant | p2_story | 0.7 | 100 | 100 | 100 | 1 | 1 | 200/200 | 200/200 | 9.54 |
| P5-load-batching-invariant | p3_code | 0.0 | 100 | 100 | 100 | 1 | 1 | 200/200 | 200/200 | 6.8 |
| P5-load-batching-invariant | p3_code | 0.7 | 100 | 100 | 100 | 1 | 1 | 200/200 | 200/200 | 6.43 |

send skew ms: median 1.54, max 5.50 / overlap: median 0.991, min 0.953

- `VLLM_BATCH_INVARIANT=1`。ほかの起動オプションと負荷（コンテナごとに並行4本）は 4b と同じ。処理中件数は 3〜5件で、約96%の時点で 5件。
- 負荷なしの対照は 30組すべて一致。計画書にある Phase 3 全体の再実行はしていない。
