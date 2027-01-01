"""分岐点の詳細: 1位と2位の差、上位2つの入れ替わりか、分岐前の logprob のずれ、分岐が多い場所。
使い方: analyze_margin.py phase4b.jsonl"""
import collections, json, statistics as st, sys
from common import ROOT
from analyze import first_div, margin_at

g = collections.defaultdict(dict)
for l in open(ROOT / "results" / sys.argv[1], encoding="utf-8"):
    r = json.loads(l); g[r["prompt_id"], r["temperature"], r["trial"]][r["container"]] = r
top2 = lambda r, i: {t for t, _ in sorted(r["top_logprobs"][i], key=lambda x: -x[1])[:2]}
for T in sorted({k[1] for k in g}):
    n = swap = total = same = 0; ms, allm, noise = [], [], []; spots = collections.defaultdict(list)
    for (p, t, _), d in g.items():
        if t != T or len(d) < 2: continue
        total += 1; a, b = d["A"], d["B"]; i = first_div(a["tokens"], b["tokens"])
        end = len(a["tokens"]) if i is None else i
        noise += [abs(x - y) for x, y in zip(a["logprobs"][:end], b["logprobs"][:end])]
        allm += [margin_at(a, j) for j in range(len(a["tokens"]))]
        if i is None: same += 1; continue
        if i >= min(len(a["tokens"]), len(b["tokens"])): continue
        n += 1; m = max(margin_at(a, i), margin_at(b, i)); ms.append(m)
        swap += b["tokens"][i] in top2(a, i) and a["tokens"][i] in top2(b, i)
        spots[p, i].append((a["tokens"][i], b["tokens"][i], m, "".join(a["tokens"][max(0, i - 6):i])))
    print(f"\n### 温度 {T}\n\n- 一致 {same}/{total} 組、分岐 {n} 組")
    if not n: continue
    ms.sort(); noise.sort()
    print(f"- 分岐点の1位と2位の差（A・B の大きい方）: 中央値 {st.median(ms):.4f}、90%点 {ms[int(.9 * n)]:.4f}、最大 {ms[-1]:.4f}")
    print(f"- 差が 0.251 以下: 分岐点 {sum(m <= .251 for m in ms)}/{n}、全トークン位置では {sum(m <= .251 for m in allm) / len(allm):.1%}")
    print(f"- A と B が互いの上位2つから選んでいた分岐: {swap}/{n}")
    print(f"- 分岐前の、選ばれたトークンの logprob のずれ: 中央値 {st.median(noise):.5f}、99%点 {noise[int(.99 * len(noise))]:.4f}")
    print("\n| プロンプト | 位置 | 組数 | 直前の文字列 | A / B の例 | 差 |\n|---|---|---|---|---|---|")
    for (p, i), v in sorted(spots.items(), key=lambda x: -len(x[1]))[:6]:
        print(f"| {p} | {i} | {len(v)} | `{v[0][3]!r}` | `{v[0][0]!r}` / `{v[0][1]!r}` | {min(x[2] for x in v):.3f}〜{max(x[2] for x in v):.3f} |")
