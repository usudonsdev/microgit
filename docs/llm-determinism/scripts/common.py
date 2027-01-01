"""共通: プロンプト読み込み、1リクエスト送信、JSONL 保存。"""
import json, time, socket, pathlib, datetime

ROOT = pathlib.Path(__file__).resolve().parent.parent
PROMPTS = json.loads((ROOT / "prompts" / "prompts.json").read_text(encoding="utf-8"))
SEED = 42  # 温度0.7 条件でリクエストごとに固定する seed


def build_body(model, prompt, temperature):
    body = {
        "model": model,
        "messages": [{"role": "user", "content": prompt["text"]}],
        "max_tokens": prompt["max_tokens"],
        "temperature": temperature,
        "logprobs": True,
        "top_logprobs": 5,
        "stream": False,
    }
    if temperature > 0:
        body["seed"] = SEED
    # llama-server 用: プロンプトキャッシュを使わない（vLLM は未知キーを無視）
    body["cache_prompt"] = False
    return body


async def get_model(client, base_url):
    r = await client.get(f"{base_url}/v1/models", timeout=30)
    r.raise_for_status()
    return r.json()["data"][0]["id"]


async def send(client, base_url, body):
    t0 = time.time()
    r = await client.post(f"{base_url}/v1/chat/completions", json=body, timeout=600)
    t1 = time.time()
    r.raise_for_status()
    return r.json(), t0, t1


def parse(resp):
    ch = resp["choices"][0]
    text = ch["message"]["content"]
    content = (ch.get("logprobs") or {}).get("content") or []
    tokens = [c["token"] for c in content]
    lps = [c["logprob"] for c in content]
    top = [[[t["token"], t["logprob"]] for t in (c.get("top_logprobs") or [])] for c in content]
    return text, tokens, lps, top, ch.get("finish_reason")


def record(fh, **kw):
    kw.setdefault("ts", datetime.datetime.now().isoformat(timespec="milliseconds"))
    kw.setdefault("client_host", socket.gethostname())
    fh.write(json.dumps(kw, ensure_ascii=False) + "\n")
    fh.flush()


def parse_temps(s):
    return [float(x) for x in s.split(",")]
