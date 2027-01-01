"""results/*.jsonl を集計して、表・グラフを出す。

比較の単位:
  - 逐次（1コンテナ）: 各試行を、その条件の trial 0 の出力（基準）と比べる
  - 同時（2コンテナ）: 同じ trial 番号の A と B を比べる
"""
import argparse, collections, csv, glob, json, math, pathlib
from common import ROOT

RES = ROOT / "results"


def load(paths):
    rows = []
    for p in paths:
        with open(p, encoding="utf-8") as f:
            rows += [json.loads(l) for l in f if l.strip()]
    return rows


def first_div(a, b):
    for i, (x, y) in enumerate(zip(a, b)):
        if x != y:
            return i
    return None if len(a) == len(b) else min(len(a), len(b))


def margin_at(row, i):
    """i 番目のトークン位置での 1位と2位の logprob 差（その行の top_logprobs から）。"""
    if i is None or i >= len(row["top_logprobs"]):
        return None
    top = sorted((lp for _, lp in row["top_logprobs"][i]), reverse=True)
    return top[0] - top[1] if len(top) >= 2 else None


def compare(ref, other):
    same = ref["text"] == other["text"]
    d = None if same else first_div(ref["tokens"], other["tokens"])
    info = {"same": same, "div": d, "margin": None, "tok_ref": None, "tok_other": None, "ref_len": len(ref["tokens"])}
    if d is not None:
        info["margin"] = margin_at(ref, d)
        info["tok_ref"] = ref["tokens"][d] if d < len(ref["tokens"]) else "<EOS>"
        info["tok_other"] = other["tokens"][d] if d < len(other["tokens"]) else "<EOS>"
    return info


def analyze(rows):
    groups = collections.defaultdict(list)
    for r in rows:
        groups[(str(r["phase"]), r["condition"], r["prompt_id"], r["temperature"])].append(r)
    summary, divs = [], []
    for key, rs in sorted(groups.items()):
        phase, cond, pid, temp = key
        containers = sorted({r["container"] for r in rs})
        comps = []
        if len(containers) == 1:
            rs.sort(key=lambda r: r["trial"])
            ref = rs[0]
            comps = [(r["trial"], compare(ref, r)) for r in rs[1:]]
            mode = "sequential vs trial0"
        else:
            by = collections.defaultdict(dict)
            for r in rs:
                by[r["trial"]][r["container"]] = r
            for t, d in sorted(by.items()):
                if len(d) == 2:
                    a, b = d[containers[0]], d[containers[1]]
                    comps.append((t, compare(a, b)))
            mode = "A vs B (same trial)"
        n_pairs = len(comps)
        n_same = sum(c["same"] for _, c in comps)
        uniq = len({r["text"] for r in rs})
        dpos = [c["div"] for _, c in comps if not c["same"]]
        margins = [c["margin"] for _, c in comps if c["margin"] is not None]
        summary.append({
            "phase": phase, "condition": cond, "prompt": pid, "temperature": temp,
            "mode": mode, "trials": len(rs), "pairs": n_pairs, "identical": n_same,
            "match_rate": round(n_same / n_pairs, 4) if n_pairs else None,
            "unique_outputs": uniq,
            "div_pos_min": min(dpos) if dpos else None,
            "div_pos_median": sorted(dpos)[len(dpos) // 2] if dpos else None,
            "margin_median": round(sorted(margins)[len(margins) // 2], 4) if margins else None,
            "margin_max": round(max(margins), 4) if margins else None,
        })
        for t, c in comps:
            if not c["same"]:
                divs.append({"phase": phase, "condition": cond, "prompt": pid, "temperature": temp,
                             "trial": t, "div_pos": c["div"], "ref_len": c["ref_len"],
                             "margin": c["margin"], "tok_ref": c["tok_ref"], "tok_other": c["tok_other"]})
    return summary, divs


def write_csv(path, rows):
    if not rows:
        path.write_text("", encoding="utf-8"); return
    with open(path, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader(); w.writerows(rows)


def write_md(path, summary, divs):
    cols = ["phase", "condition", "prompt", "temperature", "pairs", "identical", "match_rate",
            "unique_outputs", "div_pos_min", "div_pos_median", "margin_median", "margin_max"]
    lines = ["| " + " | ".join(cols) + " |", "|" + "---|" * len(cols)]
    for s in summary:
        lines.append("| " + " | ".join("" if s[c] is None else str(s[c]) for c in cols) + " |")
    lines += ["", f"分岐ペア数: {len(divs)}", ""]
    if divs:
        lines += ["| phase | condition | prompt | T | trial | 分岐位置 | margin | 基準側トークン | 相手側トークン |", "|---|---|---|---|---|---|---|---|---|"]
        for d in divs[:60]:
            m = "" if d["margin"] is None else f"{d['margin']:.4f}"
            lines.append(f"| {d['phase']} | {d['condition']} | {d['prompt']} | {d['temperature']} | {d['trial']} | {d['div_pos']} | {m} | `{d['tok_ref']!r}` | `{d['tok_other']!r}` |")
        if len(divs) > 60:
            lines.append(f"\n（ほか {len(divs) - 60} 件は divergences.csv を参照）")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def plot(divs, tag):
    if not divs:
        return []
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    files = []
    fig, ax = plt.subplots(figsize=(7, 4))
    ax.hist([d["div_pos"] for d in divs], bins=30, color="#4a7bb7")
    ax.set_xlabel("first divergence token index"); ax.set_ylabel("pairs")
    ax.set_title(f"First divergence position ({tag})")
    p = RES / f"hist_divpos_{tag}.png"; fig.tight_layout(); fig.savefig(p, dpi=120); plt.close(fig); files.append(p)
    ms = [d["margin"] for d in divs if d["margin"] is not None]
    if ms:
        fig, ax = plt.subplots(figsize=(7, 4))
        ax.hist(ms, bins=30, color="#c0504d")
        ax.set_xlabel("logprob(top1) - logprob(top2) at divergence"); ax.set_ylabel("pairs")
        ax.set_title(f"Margin at divergence ({tag})")
        p = RES / f"hist_margin_{tag}.png"; fig.tight_layout(); fig.savefig(p, dpi=120); plt.close(fig); files.append(p)
    return files


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--glob", default="*.jsonl")
    ap.add_argument("--tag", default="all")
    a = ap.parse_args()
    paths = sorted(glob.glob(str(RES / a.glob)))
    summary, divs = analyze(load(paths))
    write_csv(RES / f"summary_{a.tag}.csv", summary)
    write_csv(RES / f"divergences_{a.tag}.csv", divs)
    write_md(RES / f"summary_{a.tag}.md", summary, divs)
    plot(divs, a.tag)
    print((RES / f"summary_{a.tag}.md").read_text(encoding="utf-8"))
