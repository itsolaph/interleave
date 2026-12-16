# Interleave — 07:00 Shift Handover & Overnight Obituaries

- **Generated:** 2026-12-16T22:06:13.840Z
- **Shift Scale:** `demo`
- **Schedules Explored:** **51** across 20 committed SQLite seed chunks
- **Crash Recovery:** `duplicated_work: 0` · stale leases reaped: `1`
- **SonarQube Quality Gate (35984ffd):** `AWAITING_LIVE_GATE` — SONAR_TOKEN not set; judge-local replay mode refuses to fabricate a green SonarQube Quality Gate.

## 1. Verified Concurrency Fixes (Recipe 59 Proof Receipts)
_No commits promoted yet (either awaiting live SonarQube Quality Gate or Tirion patch cycle)._

## 2. Deterministic Race Conditions Captured (Reproducible Replay Tests)
### `race:debitCreditTransfer:lost_update` (debitCreditTransfer)
- **Invariant violated:** `balance_conservation`
- **Detail:** Balance conservation broken: total 150 -> 210
- **Deterministic repro:** `tests/repro/race_debitCreditTransfer_lost_update.test.ts`
```text
[debitCreditTransfer] Interleaving trace (8 seams):
  Task A: getBalance:alice -> getBalance:bob -> setBalance:bob
  Task B: getBalance:alice -> setBalance:alice -> getBalance:bob
```

### `race:processWebhookEvent:double_charge` (processWebhookEvent)
- **Invariant violated:** `idempotent_webhook_charge`
- **Detail:** Webhook evt_retry_99 charged 2 times under concurrent retry
- **Deterministic repro:** `tests/repro/race_processWebhookEvent_double_charge.test.ts`
```text
[processWebhookEvent] Interleaving trace (10 seams):
  Task A: hasWebhook:evt_retry_99 -> hasWebhook:evt_retry_99 -> setBalance:acct1
  Task B: getBalance:acct1 -> getBalance:acct1 -> setBalance:acct1
```

### `race:refreshSessionToken:stale_resurrection` (refreshSessionToken)
- **Invariant violated:** `revocation_irreversible`
- **Detail:** Session s1 was revoked but resurrected with token=tok_fresh (version=2)
- **Deterministic repro:** `tests/repro/race_refreshSessionToken_stale_resurrection.test.ts`
```text
[refreshSessionToken] Interleaving trace (4 seams):
  Task A: getSession:s1 -> setSession:s1
  Task B: getSession:s1 -> setSession:s1
```

### `race:reserveReleaseInventory:lost_update` (reserveReleaseInventory)
- **Invariant violated:** `inventory_conservation`
- **Detail:** SKU tea conservation broken: 14 -> 21 (avail=6, holds=15)
- **Deterministic repro:** `tests/repro/race_reserveReleaseInventory_lost_update.test.ts`
```text
[reserveReleaseInventory] Interleaving trace (12 seams):
  Task A: getHold:h0 -> getHold:h2 -> getInventory:tea
  Task B: getHold:h1 -> getInventory:tea -> setInventory:tea
```

## 3. Refused to Guess (Policy Ambiguities Escalated to Human)
- **race:cancelVsCaptureOrder:policy_ambiguous_dual_win** (`cancelVsCaptureOrder`): Both cancelOrder and captureOrder returned ok=true on ord1 (final=CAPTURED); cancel-wins vs capture-wins policy is undeclared
  - **Decision needed (1 line):** Declare whether `cancelOrder` or `captureOrder` wins when both race on an `AUTHORIZED` order.
  - **Failing repro preserved:** `tests/repro/race_cancelVsCaptureOrder_policy_ambiguous_dual_win.test.ts`

## 4. Overnight Obituaries (Rejected Patches & Quarantined Attempts)
- `[REFUSED_TO_GUESS]` **race:cancelVsCaptureOrder:policy_ambiguous_dual_win** (2026-12-16T22:06:07.047Z): Both cancelOrder and captureOrder returned ok=true on ord1 (final=CAPTURED); cancel-wins vs capture-wins policy is undeclared
- `[REFUSED_TO_GUESS]` **race:cancelVsCaptureOrder:policy_ambiguous_dual_win** (2026-12-16T22:06:07.349Z): Both cancelOrder and captureOrder returned ok=true on ord1 (final=CAPTURED); cancel-wins vs capture-wins policy is undeclared
- `[REFUSED_TO_GUESS]` **race:cancelVsCaptureOrder:policy_ambiguous_dual_win** (2026-12-16T22:06:07.640Z): Both cancelOrder and captureOrder returned ok=true on ord1 (final=CAPTURED); cancel-wins vs capture-wins policy is undeclared
- `[REFUSED_TO_GUESS]` **race:cancelVsCaptureOrder:policy_ambiguous_dual_win** (2026-12-16T22:06:07.918Z): Both cancelOrder and captureOrder returned ok=true on ord1 (final=CANCELLED); cancel-wins vs capture-wins policy is undeclared

## 5. Do Not Trust This (Known Uninstrumented Blind Spots)
- External network I/O, OS filesystem race windows outside `AsyncLedgerStore.seam()`, and third-party webhook clock skew are NOT modeled in this harness.
- Any run executed without `SONAR_TOKEN` stays at `AWAITING_LIVE_GATE` and is never promoted to a green Quality Gate.
