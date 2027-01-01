"""Phase 4: 無関係なプロンプトを流し続けて、GPU とバッチ構成に負荷をかける。

--duration 秒経つか、Ctrl+C で止まる。各 URL に --concurrency 本の並行ストリームを張る。
"""
import argparse, asyncio, json, random, time, httpx
from common import ROOT

BG = json.loads((ROOT / "prompts" / "background.json").read_text(encoding="utf-8"))


async def worker(client, url, model, stop_at, stats, rng):
    while time.time() < stop_at:
        body = {"model": model, "messages": [{"role": "user", "content": rng.choice(BG)}],
                "max_tokens": rng.randint(64, 512), "temperature": 1.0}
        try:
            r = await client.post(f"{url}/v1/chat/completions", json=body, timeout=600)
            stats["ok" if r.status_code == 200 else "err"] += 1
        except Exception:
            stats["err"] += 1
            await asyncio.sleep(1)


async def report(stats):
    while True:
        await asyncio.sleep(30)
        print(time.strftime("%H:%M:%S"), stats, flush=True)


async def main(a):
    stop_at = time.time() + a.duration
    stats = {"ok": 0, "err": 0}
    rng = random.Random(a.seed)
    async with httpx.AsyncClient(limits=httpx.Limits(max_connections=200)) as client:
        tasks = []
        for url in a.urls.split(","):
            model = (await client.get(f"{url}/v1/models")).json()["data"][0]["id"]
            tasks += [worker(client, url, model, stop_at, stats, rng) for _ in range(a.concurrency)]
        rep = asyncio.create_task(report(stats))
        await asyncio.gather(*tasks)
        rep.cancel()
    print("background done", stats)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--urls", required=True, help="カンマ区切り")
    ap.add_argument("--concurrency", type=int, default=4)
    ap.add_argument("--duration", type=float, default=3600)
    ap.add_argument("--seed", type=int, default=0)
    asyncio.run(main(ap.parse_args()))
