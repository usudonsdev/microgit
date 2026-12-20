"""Phase 1: 単一コンテナに同じプロンプトを N 回、逐次で送る。"""
import argparse, asyncio, json, httpx
from common import PROMPTS, build_body, get_model, send, parse, record, parse_temps, ROOT


async def main(a):
    out = ROOT / "results" / a.out
    done = set()  # 再開用: 保存済みの試行は飛ばす
    if out.exists():
        for line in out.read_text(encoding="utf-8").splitlines():
            r = json.loads(line)
            done.add((r["condition"], r["prompt_id"], r["temperature"], r["trial"]))
        print(f"resume: {len(done)} trials already saved", flush=True)
    async with httpx.AsyncClient() as client:
        model = await get_model(client, a.url)
        with out.open("a", encoding="utf-8") as fh:
            for temp in parse_temps(a.temps):
                for p in PROMPTS:
                    if a.prompts and p["id"] not in a.prompts.split(","):
                        continue
                    for i in range(a.n):
                        if (a.condition, p["id"], temp, i) in done:
                            continue
                        resp, t0, t1 = await send(client, a.url, build_body(model, p, temp))
                        text, toks, lps, top, fin = parse(resp)
                        record(fh, phase=a.phase, condition=a.condition, prompt_id=p["id"],
                               temperature=temp, trial=i, container=a.container, engine=a.engine,
                               t_send=t0, t_recv=t1, text=text, tokens=toks, logprobs=lps,
                               top_logprobs=top, finish_reason=fin)
                        if i % 20 == 0:
                            print(f"[{a.condition}] T={temp} {p['id']} trial {i}/{a.n}", flush=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", required=True)
    ap.add_argument("--phase", default="1")
    ap.add_argument("--condition", required=True)
    ap.add_argument("--container", default="A")
    ap.add_argument("--engine", required=True)
    ap.add_argument("--n", type=int, default=100)
    ap.add_argument("--temps", default="0,0.7")
    ap.add_argument("--prompts", default="")
    ap.add_argument("--out", required=True)
    asyncio.run(main(ap.parse_args()))
