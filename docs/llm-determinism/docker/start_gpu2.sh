#!/usr/bin/env bash
# 同一GPUに vLLM を2つ、1台ずつ起動する（起動時のメモリ測定が互いに影響しないように）
# 使い方: GPU_UTIL=0.3 MAX_NUM_SEQS=1 ./start_gpu2.sh
cd "$(dirname "$0")"
export GPU_UTIL=${GPU_UTIL:-0.3}
for s in a b; do
  port=$([ $s = a ] && echo 8001 || echo 8002)
  docker compose -p det --profile gpu2 up -d --no-deps vllm-$s 2>&1 | tail -1
  for i in $(seq 1 200); do
    curl -sf localhost:$port/health >/dev/null && { echo "READY $s"; break; }
    [ "$(docker inspect -f '{{.State.Running}}' det-vllm-$s)" = true ] || { echo "EXITED $s"; docker logs --tail 5 det-vllm-$s 2>&1 | cut -c1-300; exit 1; }
    sleep 3
  done
  curl -sf localhost:$port/health >/dev/null || { echo "TIMEOUT $s"; exit 1; }
done
echo BOTH_READY
