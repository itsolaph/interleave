#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

DATE_TAG="$(date -u +%Y-%m-%d)"
LOG_FILE="runs/night-shift-${DATE_TAG}.log"
mkdir -p runs

if [[ -f "$HOME/.hermes/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  . "$HOME/.hermes/.env"
  set +a
fi

rm -rf .omega tests/repro

{
  echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [overnight] Starting genuine >=6h unattended Interleave shift (1,000 chunks x 22s pacing + mid-run SIGKILL recovery + live Tirion surgeon + live SonarQube Cloud gate)"
} | tee -a "$LOG_FILE"

SHIFT_SCALE=full CHUNK_DELAY_MS=22000 RUN_SURGEON=1 npx tsx src/cli.ts >> "$LOG_FILE" 2>&1 &
FIRST_PID=$!
echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [overnight] Phase 1 started pid=$FIRST_PID; letting it run 180s before injecting real SIGKILL (kill -9)..." >> "$LOG_FILE"

sleep 180
if kill -0 "$FIRST_PID" 2>/dev/null; then
  echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [overnight] Injecting real SIGKILL (kill -9 $FIRST_PID) mid-shift to prove crash recovery!" >> "$LOG_FILE"
  kill -9 "$FIRST_PID" 2>/dev/null || true
  wait "$FIRST_PID" 2>/dev/null || true
fi

sleep 3
echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [overnight] Phase 2 restarting unattended shift (Boot Reaper must reap stale lease and resume with duplicated_work=0)..." >> "$LOG_FILE"
SHIFT_SCALE=full CHUNK_DELAY_MS=22000 RUN_SURGEON=1 npx tsx src/cli.ts >> "$LOG_FILE" 2>&1

echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [overnight] Shift COMPLETE!" >> "$LOG_FILE"
