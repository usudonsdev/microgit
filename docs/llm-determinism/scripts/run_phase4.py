"""Phase 4: バックグラウンド負荷をかけながら run_concurrent.py を実行する。

負荷は background_load.py を別プロセスで動かし、測定が終わったら止める。
同時に vLLM の /metrics を2秒ごとに読み、処理中・待機中の件数を CSV に残す。
"""
import argparse, csv, re, subprocess, sys, threading, time, httpx
from common import ROOT

HERE = ROOT / "scripts"
RES = ROOT / "results"


def gauge(text, name):
    return sum(float(m) for m in re.findall(rf"^vllm:{name}(?:{{[^}}]*}})? ([0-9.eE+-]+)$", text, re.M))


def sample(urls, path, stop):
    with open(path, "a", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        if f.tell() == 0:
            w.writerow(["time", "container", "running", "waiting"])
        while not stop.wait(2):
            for k, u in urls.items():
                try:
                    t = httpx.get(u + "/metrics", timeout=10).text
                    w.writerow([time.time(), k, gauge(t, "num_requests_running"), gauge(t, "num_requests_waiting")])
                except httpx.HTTPError as e:
                    w.writerow([time.time(), k, "", type(e).__name__])
            f.flush()


ap = argparse.ArgumentParser()
ap.add_argument("--condition", required=True)
ap.add_argument("--phase", default="4")
ap.add_argument("--out", required=True)
ap.add_argument("--concurrency", type=int, required=True, help="コンテナごとの負荷の並行数")
ap.add_argument("--n", type=int, default=100)
ap.add_argument("--url-a", default="http://localhost:8001")
ap.add_argument("--url-b", default="http://localhost:8002")
a = ap.parse_args()

stem = a.out.removesuffix(".jsonl")
stop = threading.Event()
with open(RES / f"{stem}_load.log", "a", encoding="utf-8") as log:
    bg = subprocess.Popen([sys.executable, "-u", "background_load.py", "--urls", f"{a.url_a},{a.url_b}",
                           "--concurrency", str(a.concurrency), "--duration", "1000000"], cwd=HERE, stdout=log, stderr=log)
    th = threading.Thread(target=sample, args=({"A": a.url_a, "B": a.url_b}, RES / f"{stem}_metrics.csv", stop))
    th.start()
    try:
        time.sleep(8)  # 負荷が立ち上がるのを待つ
        run = subprocess.Popen([sys.executable, "-u", "run_concurrent.py", "--url-a", a.url_a, "--url-b", a.url_b,
                                "--phase", a.phase, "--condition", a.condition, "--engine", "vllm-0.35.0",
                                "--n", str(a.n), "--out", a.out], cwd=HERE)
        while run.poll() is None:
            if bg.poll() is not None:
                run.terminate()
                raise SystemExit("負荷プロセスが途中で終了したため、測定を止めました")
            time.sleep(1)
        rc = run.returncode
    finally:
        stop.set(); th.join()
        bg.terminate(); bg.wait()
raise SystemExit(rc)
