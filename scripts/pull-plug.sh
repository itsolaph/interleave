#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

rm -rf .omega runs/resume-proof.json
mkdir -p runs

echo "[pull-plug] Starting Interleave demo shift..."
SHIFT_SCALE=demo CHUNK_DELAY_MS=250 npx tsx src/cli.ts > runs/pull-plug-run1.log 2>&1 &
PID=$!

for _ in $(seq 1 60); do
  if [ -f .omega/runs.sqlite ]; then
    DONE=$(node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('.omega/runs.sqlite');console.log(db.prepare(\"SELECT COUNT(*) c FROM seed_chunks WHERE status = 'COMPLETED'\").get().c);" 2>/dev/null || echo 0)
    if [ "${DONE:-0}" -ge 3 ]; then
      echo "[pull-plug] Completed $DONE chunks; sending kill -9 $PID mid-shift!"
      kill -9 "$PID" 2>/dev/null || true
      wait "$PID" 2>/dev/null || true
      break
    fi
  fi
  sleep 0.25
done

echo "[pull-plug] Restarting Interleave to verify Boot Reaper & zero duplicate work..."
SHIFT_SCALE=demo CHUNK_DELAY_MS=10 npx tsx src/cli.ts > runs/pull-plug-run2.log 2>&1

node -e "
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('.omega/runs.sqlite');
const completed = db.prepare(\"SELECT COUNT(*) c FROM seed_chunks WHERE status = 'COMPLETED'\").get().c;
const pending = db.prepare(\"SELECT COUNT(*) c FROM seed_chunks WHERE status != 'COMPLETED'\").get().c;
const races = db.prepare('SELECT COUNT(*) c FROM races').get().c;
const meta = Object.fromEntries(db.prepare('SELECT key, value FROM meta').all().map(r => [r.key, Number(r.value)]));
const proof = {
  verified_at: new Date().toISOString(),
  signal: 'SIGKILL (kill -9)',
  completed_chunks: completed,
  remaining_chunks: pending,
  races_captured: races,
  reaped_stale_leases: meta.reaped_stale_leases || 0,
  duplicated_work: meta.duplicated_work || 0,
  pass: pending === 0 && (meta.reaped_stale_leases || 0) >= 1 && (meta.duplicated_work || 0) === 0
};
fs.writeFileSync('runs/resume-proof.json', JSON.stringify(proof, null, 2) + '\n');
console.log(JSON.stringify(proof, null, 2));
if (!proof.pass) process.exit(1);
"
