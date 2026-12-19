# Interleave

Overnight deterministic async schedule-fuzzer and concurrency-patch crew built with **Sonar Tirion** and running on **Future AGI Omega**.

Normal single-threaded unit tests pass even when production async handlers harbor silent race conditions (TOCTOU overdrafts, lost inventory updates, double-charged webhook retries, stale session resurrections). **Interleave** explores thousands of deterministic async interleavings unattended overnight using `fast-check` (`fc.scheduler`), shrinks every violation into a minimal replay test, invokes headless **Tirion** via Omega Recipe 52 (`CommandSubagentRunner`) in isolated git worktrees, and promotes fixes only when verified across 1,000+ unseen schedules and a commit-SHA-bound **SonarQube Cloud** Quality Gate (Omega Recipe 59).

## Architecture (Zero Ports · Single-PGID · Crash-Safe)

- **Zero listening sockets, zero Docker:** uses Node.js built-in `node:sqlite` (WAL mode) + file-backed Omega stores (`.omega/`), so `kill -9` recovery never hits `EADDRINUSE`.
- **Omega 1.4.2 Primitives (`@future-agi/omega-core`):**
  - `FileOmegaDurableTaskJournalStore` — idempotent chunk journaling (`duplicated_work: 0` across `SIGKILL`).
  - `FileAgentMailboxStore` — durable inter-agent handoffs.
  - `FileOmegaNegativeLearningStore` — quarantines rejected patches and policy-ambiguous races (*Overnight Obituaries* & *Refused to Guess*).
  - `FileOmegaProofReceiptStore` — Recipe 59 anti-cheat proof receipts.
  - `CommandSubagentRunner` + `createShellSubagentProfile` — Recipe 52 headless invocation of `tirion --prompt-permission-mode fail-on-ask`.
- **Boot Reaper (`src/engine/ledger.ts`):** persists `(pid, pgid, worktree_path)` leases before spawning work; reaps stale leases, resets interrupted `RUNNING` chunks to `PENDING`, and runs `git worktree prune` on startup.
- **SonarQube Targeting Radar & `ceTaskId` Cache (`src/engine/sonar-radar.ts`):** queries `/api/issues/search` and `/api/qualitygates/project_status`, persisting `ceTaskId` per commit SHA; in offline/judge replay without `SONAR_TOKEN`, reports `AWAITING_LIVE_GATE` honestly without faking a green badge.
- **07:00 Shift Handover (`src/engine/chronicler.ts`):** emits `reports/MORNING.md` and standalone `reports/morning-report.html` with 3-line ASCII race timelines, *Overnight Obituaries*, *Refused to Guess* escalations, and *Do Not Trust This* blind spots.

## Verified 6-Hour Unattended Shift (Real `SIGKILL` Recovery)

On December 16–17, 2026 (`23:04:10Z` → `05:15:16Z`, **6h 11m** unattended), Interleave executed a full overnight shift (`SHIFT_SCALE=full`) against the five-handler async workbench:

| Metric | Verified Result |
| --- | --- |
| Completed seed chunks | `1,000` |
| Async interleaving schedules explored | `2,894` |
| Mid-shift crash injection | Real `SIGKILL` (`kill -9`) on active lease PID at `+3m` |
| Stale leases reaped by Boot Reaper | `1` |
| Duplicated work across crashes | `0` |
| Patches verified (1,000 unseen schedules + Omega Proof Receipt) | `4 / 4` (`debitCreditTransfer`, `processWebhookEvent`, `refreshSessionToken`, `reserveReleaseInventory`) |
| Policy ambiguity escalated (*Refused to Guess*) | `1` (`cancelVsCaptureOrder`) |
| Live SonarQube Cloud Quality Gate | `PASS` (`4e3db385`, live SonarQube Cloud Quality Gate) |
| Handover artifact | [`reports/MORNING.md`](reports/MORNING.md) · [`reports/morning-report.html`](reports/morning-report.html) |

## Quickstart

Requires **Node.js >= 22.18**.

```bash
npm install
npm run typecheck
npm test
```

### Pull-the-Plug Crash Recovery Proof (`kill -9`)

```bash
npm run pull-plug
cat runs/resume-proof.json
```

Launches a demo shift, sends `SIGKILL` (`kill -9`) mid-run after chunks commit to `.omega/runs.sqlite`, restarts cleanly, verifies `reaped_stale_leases >= 1` and `duplicated_work === 0`, and writes `reports/MORNING.md` + `reports/morning-report.html`.

### Full Unattended Shift

```bash
SHIFT_SCALE=full npm run shift:full
```

## Tool Disclosure

Built for the WeMakeDevs Night Shift hackathon using Sonar Tirion, SonarQube Cloud, Future AGI Omega (`@future-agi/omega-*`), and AI coding assistance during architecture and scaffolding. Licensed under MIT.
