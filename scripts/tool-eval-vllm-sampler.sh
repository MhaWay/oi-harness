#!/usr/bin/env bash
# Samples the vLLM observability metrics for a campaign window.
# Usage: tool-eval-vllm-sampler.sh <endpoint-host:port> <out-log> [interval-seconds] [iterations]
# Records the FULL lines of the cache/memory/request counters (no
# truncation): kv cache usage, prefix cache hits/queries, running/waiting
# requests and process memory.
ENDPOINT="${1:?endpoint required}"
OUT="${2:?output log required}"
INTERVAL="${3:-5}"
ITERS="${4:-720}"
echo "# sampler start $(date -u +%FT%TZ) endpoint=$ENDPOINT interval=${INTERVAL}s iters=$ITERS" >> "$OUT"
for i in $(seq 1 "$ITERS"); do
  ts=$(date -u +%FT%TZ)
  metrics=$(curl -s -m 3 "http://$ENDPOINT/metrics" 2>/dev/null | grep -E "^vllm:(kv_cache_usage_perc|prefix_cache_hits_total|prefix_cache_queries_total|num_requests_running|num_requests_waiting|request_success_total|request_failure_total)|^process_resident_memory_bytes")
  echo "=== $ts" >> "$OUT"
  echo "$metrics" >> "$OUT"
  sleep "$INTERVAL"
done
echo "# sampler end $(date -u +%FT%TZ)" >> "$OUT"
