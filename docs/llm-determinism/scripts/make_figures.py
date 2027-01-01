"""REPORT.md 用のグラフを results/figures/ に作る。"""
import collections, json
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from common import ROOT
from analyze import first_div, margin_at

RES = ROOT / "results"; OUT = RES / "figures"; OUT.mkdir(exist_ok=True)
INK, SUB, GRID, AXIS = "#191919", "#666666", "#e7e7e7", "#c2c2c2"
BLUE, ORANGE = "#257de0", "#f47230"
plt.rcParams.update({"font.family": ["Meiryo", "Yu Gothic"], "font.size": 11, "text.color": INK, "axes.labelcolor": SUB,
                     "xtick.color": SUB, "ytick.color": INK, "axes.edgecolor": AXIS, "axes.spines.top": False, "axes.spines.right": False})

def load(f):
    return [json.loads(l) for l in open(RES / f, encoding="utf-8") if l.strip()]

def pairs(f):
    g = collections.defaultdict(dict)
    for r in load(f):
        g[r["prompt_id"], r["temperature"], r["trial"]][r["container"]] = r
    return [(k, d["A"], d["B"]) for k, d in g.items() if len(d) == 2]

def seq(f):
    g = collections.defaultdict(list)
    for r in load(f):
        g[r["prompt_id"], r["temperature"]].append(r)
    c = [r["text"] == v[0]["text"] for v in g.values() for r in v[1:]]
    return sum(c), len(c)

def con(f):
    c = [a["text"] == b["text"] for _, a, b in pairs(f)]
    return sum(c), len(c)

# 図1: 条件ごとの一致率
data = [("Phase 1: 1コンテナ・逐次（CPU）", seq("phase1_cpu.jsonl")), ("Phase 1: 1コンテナ・逐次（GPU）", seq("phase1_gpu.jsonl")),
        ("Phase 2: 2コンテナ同時（CPU）", con("phase2_cpu.jsonl")), ("Phase 3: 2コンテナでGPU共有", con("phase3_gpu.jsonl")),
        ("Phase 4a: 負荷あり・1件ずつ処理", con("phase4a.jsonl")), ("Phase 4b: 負荷あり・まとめて処理", con("phase4b.jsonl")),
        ("Phase 5: 4b の条件＋バッチ不変モード", con("phase5.jsonl"))]
fig, ax = plt.subplots(figsize=(8.6, 4.2))
for i, (n, (s, t)) in enumerate(data):
    ax.barh(i, s / t * 100, height=.55, color=BLUE)
    ax.text(s / t * 100 + 1.2, i, f"{s / t:.0%}（{s}/{t}）", va="center")
ax.set_yticks(range(len(data)), [d[0] for d in data]); ax.invert_yaxis(); ax.tick_params(length=0)
ax.set_xlim(0, 138); ax.set_xticks([0, 25, 50, 75, 100]); ax.set_xlabel("出力が完全に一致した割合（%）")
ax.xaxis.grid(True, color=GRID); ax.set_axisbelow(True); ax.spines["left"].set_visible(False)
ax.set_title("割れたのは「ほかの質問とまとめて処理」したときだけ", loc="left", fontsize=13, pad=12)
fig.tight_layout(); fig.savefig(OUT / "fig1_match_rate.png", dpi=150); plt.close(fig)

# 図2: 4b と 5
P = [("p1_fact", "事実質問"), ("p2_story", "創作"), ("p3_code", "コード生成")]
def rate(f):
    g = collections.defaultdict(list)
    for (p, t, _), a, b in pairs(f):
        g[p, t].append(a["text"] == b["text"])
    return {k: 100 * sum(v) / len(v) for k, v in g.items()}
r4, r5 = rate("phase4b.jsonl"), rate("phase5.jsonl")
fig, axs = plt.subplots(1, 2, figsize=(8.6, 3.9), sharey=True)
for ax, (t, name) in zip(axs, [(0.0, "温度 0"), (0.7, "温度 0.7＋seed 固定")]):
    for i, (p, _) in enumerate(P):
        for dx, r, c in ((-.2, r4, ORANGE), (.2, r5, BLUE)):
            ax.bar(i + dx, r[p, t], width=.36, color=c); ax.text(i + dx, r[p, t] + 2, f"{r[p, t]:.0f}%", ha="center")
    ax.set_xticks(range(3), [n for _, n in P]); ax.tick_params(length=0); ax.set_title(name, loc="left", fontsize=12)
    ax.set_ylim(0, 115); ax.set_yticks([0, 50, 100]); ax.yaxis.grid(True, color=GRID); ax.set_axisbelow(True); ax.spines["left"].set_visible(False)
axs[0].set_ylabel("A と B が一致した割合（%）")
h = [plt.Rectangle((0, 0), 1, 1, color=c) for c in (ORANGE, BLUE)]
fig.legend(h, ["4b: 通常のモード", "5: バッチ不変モード"], loc="upper left", bbox_to_anchor=(.07, 1), ncol=2, frameon=False)
fig.tight_layout(rect=(0, 0, 1, .92)); fig.savefig(OUT / "fig2_4b_vs_5.png", dpi=150); plt.close(fig)

# 図3: 最初の分岐位置 / 図4: 分岐点の差
div = collections.defaultdict(list); mar = collections.defaultdict(list)
for (p, t, _), a, b in pairs("phase4b.jsonl"):
    i = first_div(a["tokens"], b["tokens"])
    if i is None: continue
    div[p, t].append(i)
    if i < min(len(a["tokens"]), len(b["tokens"])): mar[t].append(max(margin_at(a, i), margin_at(b, i)))
fig, axs = plt.subplots(2, 3, figsize=(9, 4.8), sharex=True, sharey=True)
for r, t in enumerate((0.0, 0.7)):
    for c, (p, n) in enumerate(P):
        ax = axs[r, c]; ax.hist(div[p, t], bins=range(0, 401, 20), color=BLUE, edgecolor="white", linewidth=1)
        ax.set_title(f"{n}・温度{t:g}（{len(div[p, t])}組）", loc="left", fontsize=10.5)
        ax.yaxis.grid(True, color=GRID); ax.set_axisbelow(True); ax.tick_params(length=0)
        if r: ax.set_xlabel("最初に分かれたトークンの位置")
    axs[r, 0].set_ylabel("組数")
fig.tight_layout(); fig.savefig(OUT / "fig3_divergence_position.png", dpi=150); plt.close(fig)
fig, axs = plt.subplots(1, 2, figsize=(8.6, 3.5), sharex=True, sharey=True)
for ax, t in zip(axs, (0.0, 0.7)):
    bins = [x * .25 + .0001 for x in range(0, 32)]; bins[0] = -.0001
    ax.hist(mar[t], bins=bins, color=BLUE, edgecolor="white", linewidth=1)
    k = sum(m <= .2501 for m in mar[t])
    ax.set_title(f"温度{t:g}: {len(mar[t])}組中 {k}組が差0.25以下", loc="left", fontsize=11.5)
    ax.set_xlabel("分かれた場所での1位と2位の logprob の差"); ax.yaxis.grid(True, color=GRID); ax.set_axisbelow(True); ax.tick_params(length=0)
axs[0].set_ylabel("組数")
fig.tight_layout(); fig.savefig(OUT / "fig4_margin.png", dpi=150); plt.close(fig)
print(data, max(map(max, div.values())), {t: max(v) for t, v in mar.items()})
