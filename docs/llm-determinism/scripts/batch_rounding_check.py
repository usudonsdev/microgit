"""同じ入力を「1件だけ」と「ほかの入力と一緒」で計算し、結果がビット単位で同じかを調べる。

モデルの実際の重みを使う（入力は乱数）。vLLM のコンテナ内で実行する。
"""
import os, torch
from safetensors import safe_open
import torch.nn.functional as F

W = {}
with safe_open("/models/Qwen2.5-0.5B-Instruct/model.safetensors", "pt") as f:
    W["lm_head（最後の出力層）"] = f.get_tensor("model.embed_tokens.weight")
    W["layer0 q_proj"] = f.get_tensor("model.layers.0.self_attn.q_proj.weight")
    W["layer0 down_proj"] = f.get_tensor("model.layers.0.mlp.down_proj.weight")
print("mode:", os.environ.get("MODE", "normal"), "| torch", torch.__version__, "|", torch.cuda.get_device_name(0))
if os.environ.get("MODE") == "invariant":
    from vllm.model_executor.determinism.batch_invariant import linear_batch_invariant as linear
else:
    linear = F.linear
torch.manual_seed(0)
TR = 200
print("| 層 | 一緒に計算した件数 | 1件だけの結果と違った入力 | 違った出力値の割合 | 同じ計算の繰り返しで違った回数 | 相手だけ変えて違った回数 |")
print("|---|---|---|---|---|---|")
for name, w in W.items():
    w = w.to("cuda", torch.bfloat16); d = w.shape[1]
    for b in (2, 5, 8):
        diff = rep = nb = 0; frac = 0.0
        for _ in range(TR):
            x = torch.randn(1, d, device="cuda", dtype=torch.bfloat16)
            n1 = torch.randn(b - 1, d, device="cuda", dtype=torch.bfloat16)
            n2 = torch.randn(b - 1, d, device="cuda", dtype=torch.bfloat16)
            alone = linear(x, w, None)[0]
            m1 = linear(torch.cat([x, n1]), w, None)[0]
            m1b = linear(torch.cat([x, n1]), w, None)[0]
            m2 = linear(torch.cat([x, n2]), w, None)[0]
            ne = (alone != m1); diff += bool(ne.any()); frac += ne.float().mean().item()
            rep += not torch.equal(m1, m1b); nb += not torch.equal(m1, m2)
        print(f"| {name} | {b} | {diff}/{TR} | {frac / TR:.3%} | {rep}/{TR} | {nb}/{TR} |")

print("\n| 層 | 比べた件数 | 同じ入力の結果が違った回数 | 違った出力値の割合 |")
print("|---|---|---|---|")
for name, w in W.items():
    w = w.to("cuda", torch.bfloat16); d = w.shape[1]
    for p, q in ((3, 4), (4, 5), (5, 30)):  # 30: 質問の読み込み（複数トークン）が混ざった場合を想定
        diff = 0; frac = 0.0
        for _ in range(TR):
            x = torch.randn(q, d, device="cuda", dtype=torch.bfloat16)
            ne = linear(x[:p], w, None)[0] != linear(x, w, None)[0]
            diff += bool(ne.any()); frac += ne.float().mean().item()
        print(f"| {name} | {p} と {q} | {diff}/{TR} | {frac / TR:.3%} |")
