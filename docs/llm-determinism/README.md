# LLM の決定性の実験（記事のデータ）

記事「[LLMも本質的にプログラムであることを実験で確かめてみた](https://zenn.dev/usudonsdev/articles/llm-determinism-experiment)」（`articles/llm-determinism-experiment.md`）の計画書・測定スクリプト・生データ。測定は 2026-12-18〜19。

| 場所 | 内容 |
|---|---|
| `experiment-plan.md` | 測定前に書いた計画書（原文のまま） |
| `docker/`、`prompts/`、`scripts/` | コンテナの構成、質問、測定と集計のスクリプト |
| `data/*.jsonl.xz` | 生データ。1行が1回の応答で、文章・トークン列・logprob・上位5候補を含む |
| `summary/` | Phase ごとの集計と、行列計算だけの確認（`batch_rounding_check.md`） |

`phase4b_control` と `phase5_control` は、負荷をかけない対照（各30組）。

`summary/batch_rounding_check.md` の「件」は、1回にまとめて計算する行（トークン）の数で、質問の件数ではない。記事では「行」と書いている。

## 計画書との違い

- GPU のメモリの都合で、モデルは 3B ではなく Qwen2.5-0.5B-Instruct を使った
- GPU が1枚のため、Phase 2 は CPU（llama.cpp）で行った
- vLLM のオプションは `--no-enable-prefix-caching` の代わりに `--disable-prefix-caching`。`--generation-config vllm` を付けて、モデル同梱の既定値（top_p など）を使わない
- Phase 5 では Phase 3 全体を再実行せず、負荷なしの対照30組で代えた

## 使ったモデル

| 経路 | ファイル | SHA256 |
|---|---|---|
| vLLM 0.35.0 | `models/Qwen2.5-0.5B-Instruct/model.safetensors` | `fdf756fa7fcbe7404d5c60e26bff1a0c8b8aa1f72ced49e7dd0210fe288fb7fe` |
| llama.cpp build 13409 | `models/gguf/qwen2.5-0.5b-instruct-fp16.gguf` | `8e0ae26000627ed62de0e78e41860af70094558b9d2913385c842a6aa06cf3fc` |

モデルは含めていない。イメージの digest は `docker/docker-compose.yml` にある。

## 図を作り直す

スクリプトは `results/` を読むので、生データをそこに展開する（展開後は約 470 MB。`results/` は Git に入れない）。

```sh
mkdir results && for f in data/*.xz; do xz -dkc "$f" > "results/$(basename "$f" .xz)"; done
pip install matplotlib httpx
cd scripts && python make_figures.py   # results/figures/ に出る
```

図の文字は Windows の日本語フォント（Meiryo / Yu Gothic）を指定している。
