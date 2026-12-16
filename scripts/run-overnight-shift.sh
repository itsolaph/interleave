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
: > "$LOG_FILE"

{
  echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [overnight] Starting genuine >=6h unattended Interleave shift (1,000 chunks x 22s pacing + mid-run SIGKILL recovery + live Tirion surgeon + live SonarQube Cloud gate)"
} >> "$LOG_FILE"

SHIFT_SCALE=full CHUNK_DELAY_MS=22000 RUN_SURGEON=1 ./node_modules/.bin/tsx src/cli.ts >> "$LOG_FILE" 2>&1 &
FIRST_PID=$!
echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [overnight] Phase 1 started wrapper_pid=$FIRST_PID; letting it run 180s before injecting real SIGKILL (kill -9) on active lease PID..." >> "$LOG_FILE"

sleep 180
LEASE_PID="$(node -e 'const {DatabaseSync}=require("node:sqlite"); const db=new DatabaseSync(".omega/runs.sqlite"); const r=db.prepare("SELECT pid FROM leases LIMIT 1").get(); console.log(r ? r.pid : ""); db.close();' 2>/dev/null || true)"
TARGET_PID="${LEASE_PID:-$FIRST_PID}"
echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [overnight] Injecting real SIGKILL (kill -9 $TARGET_PID) mid-shift to prove crash recovery!" >> "$LOG_FILE"
kill -9 "$TARGET_PID" "$FIRST_PID" 2>/dev/null || true
wait "$FIRST_PID" 2>/dev/null || true

sleep 3
echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [overnight] Phase 2 restarting unattended shift (Boot Reaper must reap stale lease and resume with duplicated_work=0)..." >> "$LOG_FILE"
SHIFT_SCALE=full CHUNK_DELAY_MS=22000 RUN_SURGEON=1 ./node_modules/.bin/tsx src/cli.ts >> "$LOG_FILE" 2>&1

echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [overnight] Shift COMPLETE!" >> "$LOG_FILE"
