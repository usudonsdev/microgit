"""Phase 2〜4: 2コンテナへ同じリクエストを同時に発射し、N 回繰り返す。

各試行で、両方のリクエスト本文を組み立て、接続を温めた状態で
asyncio.Barrier を通過した瞬間に両方を送る。
"""
import argparse, asyncio, json, httpx
from common import PROMPTS, build_body, get_model, send, parse, record, parse_temps, ROOT


async def fire(client, url, body, barrier):
    await barrier.wait()
    return await send(client, url, body)


async def main(a):
    urls = {"A": a.url_a, "B": a.url_b}
    out = ROOT / "results" / a.out
    seen = {}  # 再開用: A と B の両方が保存済みの試行は飛ばす
    if out.exists():
        lines = out.read_text(encoding="utf-8").splitlines()
        for line in lines:
            r = json.loads(line)
            seen.setdefault((r["condition"], r["prompt_id"], r["temperature"], r["trial"]), set()).add(r["container"])
        half = [k for k, v in seen.items() if len(v) != 2]
        if half:
            raise SystemExit(f"片側だけ保存された試行があります: {half}")
        print(f"resume: {len(seen)} pairs already saved", flush=True)
    clients = {k: httpx.AsyncClient() for k in urls}
    try:
        models = {k: await get_model(clients[k], u) for k, u in urls.items()}
        with out.open("a", encoding="utf-8") as fh:
            for temp in parse_temps(a.temps):
                for p in PROMPTS:
                    if a.prompts and p["id"] not in a.prompts.split(","):
                        continue
                    for i in range(a.n):
                        if (a.condition, p["id"], temp, i) in seen:
                            continue
                        barrier = asyncio.Barrier(2)
                        bodies = {k: build_body(models[k], p, temp) for k in urls}
                        res = await asyncio.gather(*[fire(clients[k], urls[k], bodies[k], barrier) for k in urls])
                        for k, (resp, t0, t1) in zip(urls, res):
                            text, toks, lps, top, fin = parse(resp)
                            record(fh, phase=a.phase, condition=a.condition, prompt_id=p["id"],
                                   temperature=temp, trial=i, container=k, engine=a.engine,
                                   t_send=t0, t_recv=t1, text=text, tokens=toks, logprobs=lps,
                                   top_logprobs=top, finish_reason=fin)
                        if i % 20 == 0:
                            dt = abs(res[0][1] - res[1][1]) * 1000
                            print(f"[{a.condition}] T={temp} {p['id']} trial {i}/{a.n} send-skew={dt:.2f}ms", flush=True)
    finally:
        for c in clients.values():
            await c.aclose()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--url-a", required=True)
    ap.add_argument("--url-b", required=True)
    ap.add_argument("--phase", required=True)
    ap.add_argument("--condition", required=True)
    ap.add_argument("--engine", required=True)
    ap.add_argument("--n", type=int, default=100)
    ap.add_argument("--temps", default="0,0.7")
    ap.add_argument("--prompts", default="")
    ap.add_argument("--out", required=True)
    asyncio.run(main(ap.parse_args()))
