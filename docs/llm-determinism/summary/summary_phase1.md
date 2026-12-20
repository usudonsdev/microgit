| phase | condition | prompt | temperature | pairs | identical | match_rate | unique_outputs | div_pos_min | div_pos_median | margin_median | margin_max |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | P1-cpu-llamacpp | p1_fact | 0.0 | 99 | 99 | 1.0 | 1 |  |  |  |  |
| 1 | P1-cpu-llamacpp | p1_fact | 0.7 | 99 | 99 | 1.0 | 1 |  |  |  |  |
| 1 | P1-cpu-llamacpp | p2_story | 0.0 | 99 | 99 | 1.0 | 1 |  |  |  |  |
| 1 | P1-cpu-llamacpp | p2_story | 0.7 | 99 | 99 | 1.0 | 1 |  |  |  |  |
| 1 | P1-cpu-llamacpp | p3_code | 0.0 | 99 | 99 | 1.0 | 1 |  |  |  |  |
| 1 | P1-cpu-llamacpp | p3_code | 0.7 | 99 | 99 | 1.0 | 1 |  |  |  |  |
| 1 | P1-gpu-vllm | p1_fact | 0.0 | 99 | 99 | 1.0 | 1 |  |  |  |  |
| 1 | P1-gpu-vllm | p1_fact | 0.7 | 99 | 99 | 1.0 | 1 |  |  |  |  |
| 1 | P1-gpu-vllm | p2_story | 0.0 | 99 | 99 | 1.0 | 1 |  |  |  |  |
| 1 | P1-gpu-vllm | p2_story | 0.7 | 99 | 99 | 1.0 | 1 |  |  |  |  |
| 1 | P1-gpu-vllm | p3_code | 0.0 | 99 | 99 | 1.0 | 1 |  |  |  |  |
| 1 | P1-gpu-vllm | p3_code | 0.7 | 99 | 99 | 1.0 | 1 |  |  |  |  |

分岐ペア数: 0


## 補足（Phase 1）

- 比較は、各条件の trial 1〜99 を trial 0 と比べたもの。各条件 100 回、合計 1,200 件。
- テキストだけでなく、記録した logprob と top-5 候補の値も、12条件すべてで 100 回とも同一。
- seed の対照確認（CPU・p1_fact・温度0.7、先頭64トークン）: seed=42 は保存済み出力と一致、seed=43 / 44 は不一致。GPU 側は未確認。
- 1位と2位の logprob 差の最小値: CPU は 0.003〜0.041、GPU は 6条件すべてで 0.00000（完全な同点が存在する）。GPU・温度0で差が 0.01 未満の位置は、p1_fact 3、p2_story 4、p3_code 4 か所。
- GPU（vLLM・bf16）と CPU（llama.cpp・fp16）の温度0の出力は、3プロンプトとも異なる。最初に異なるトークン位置は 6 / 17 / 55（0始まり）。エンジンも数値精度も違うため、原因は切り分けられない。
- CPU 経路の p2_story・温度0は、trial 57 以降がコンテナ再起動後の測定。
- 多くの条件で max_tokens に達して出力が途中で切れている（比較は切れた範囲まで）。
