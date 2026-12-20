"""2コンテナの結果を、数値（logprob）まで含めて比べ、基準（Phase 1）とも比べる。
使い方: compare_baseline.py phase3_gpu.jsonl phase1_gpu.jsonl"""
import collections, json, statistics as st, sys
from common import ROOT

def rows(name):
    with open(ROOT / "results" / name, encoding="utf-8") as f:
        return [json.loads(l) for l in f if l.strip()]

num = lambda r: json.dumps([r["tokens"], r["logprobs"], r["top_logprobs"]])
base = {}
for r in rows(sys.argv[2]):
    base.setdefault((r["prompt_id"], r["temperature"]), r)
g = collections.defaultdict(lambda: collections.defaultdict(dict))
for r in rows(sys.argv[1]):
    g[r["condition"], r["prompt_id"], r["temperature"]][r["trial"]][r["container"]] = r
skew, overlap = [], []
print("| condition | prompt | T | pairs | A=B text | A=B logprob | unique text | unique logprob | =P1 text | =P1 logprob | median sec |")
print("|" + "---|" * 11)
for (cond, p, t), tr in sorted(g.items()):
    allr = [r for d in tr.values() for r in d.values()]
    pairs = [(d["A"], d["B"]) for d in tr.values() if len(d) == 2]
    b = base[p, t]
    for a, c in pairs:
        skew.append(abs(a["t_send"] - c["t_send"]) * 1000)
        overlap.append((min(a["t_recv"], c["t_recv"]) - max(a["t_send"], c["t_send"])) /
                       (max(a["t_recv"], c["t_recv"]) - min(a["t_send"], c["t_send"])))
    print("|", " | ".join(map(str, [cond, p, t, len(pairs), sum(a["text"] == c["text"] for a, c in pairs),
        sum(num(a) == num(c) for a, c in pairs), len({r["text"] for r in allr}), len({num(r) for r in allr}),
        f"{sum(r['text'] == b['text'] for r in allr)}/{len(allr)}", f"{sum(num(r) == num(b) for r in allr)}/{len(allr)}",
        round(st.median(r["t_recv"] - r["t_send"] for r in allr), 2)])), "|")
print(f"\nsend skew ms: median {st.median(skew):.2f}, max {max(skew):.2f} / overlap: median {st.median(overlap):.3f}, min {min(overlap):.3f}")
