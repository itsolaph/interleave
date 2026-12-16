# Interleave — 07:00 Shift Handover

- **Generated:** 2026-12-16T22:32:20.729Z
- **Shift scale:** `demo`
- **Completed seed chunks:** 20
- **Async interleaving schedules explored:** 51
- **Stale leases reaped after crash:** 0
- **Duplicated work across crashes:** 0
- **SonarQube Quality Gate (7ce74823):** `AWAITING_LIVE_GATE` — SONAR_TOKEN not set; judge-local replay mode refuses to fabricate a green SonarQube Quality Gate.

## 1. Verified Fixes (1,000 Unseen Schedules + Omega Proof Receipt + SonarQube PASS)
_None yet (requires live SonarQube Cloud Quality Gate PASS)._

## 2. Patched Locally — Awaiting Live SonarQube Gate (1,000 Unseen Schedules + Omega Receipt)
### `race:debitCreditTransfer:lost_update` — `debitCreditTransfer` (PATCHED_UNVERIFIED)
- **Broken invariant:** `balance_conservation`
- **Deterministic seed:** `1000`
- **Repro test:** `tests/repro/race_debitCreditTransfer_lost_update.test.ts`
- **Patch diff:** `.omega/patches/debitcredittransfer-1000.patch`
- **Omega Proof Receipt:** `opr-6b1dd21a0323a5bc` (`.omega/proof-receipts.json`)
- **Detail:** Balance conservation broken: total 150 -> 210
```text
[debitCreditTransfer] Interleaving trace (8 seams):
  Task A: getBalance:alice -> getBalance:bob -> setBalance:bob
  Task B: getBalance:alice -> setBalance:alice -> getBalance:bob
```

### `race:processWebhookEvent:double_charge` — `processWebhookEvent` (PATCHED_UNVERIFIED)
- **Broken invariant:** `idempotent_webhook_charge`
- **Deterministic seed:** `1000`
- **Repro test:** `tests/repro/race_processWebhookEvent_double_charge.test.ts`
- **Patch diff:** `.omega/patches/processwebhookevent-1000.patch`
- **Omega Proof Receipt:** `opr-9d4df0c45d2d3c1a` (`.omega/proof-receipts.json`)
- **Detail:** Webhook evt_retry_99 charged 2 times under concurrent retry
```text
[processWebhookEvent] Interleaving trace (10 seams):
  Task A: hasWebhook:evt_retry_99 -> hasWebhook:evt_retry_99 -> setBalance:acct1
  Task B: getBalance:acct1 -> getBalance:acct1 -> setBalance:acct1
```

### `race:refreshSessionToken:stale_resurrection` — `refreshSessionToken` (PATCHED_UNVERIFIED)
- **Broken invariant:** `revocation_irreversible`
- **Deterministic seed:** `1000`
- **Repro test:** `tests/repro/race_refreshSessionToken_stale_resurrection.test.ts`
- **Patch diff:** `.omega/patches/refreshsessiontoken-1000.patch`
- **Omega Proof Receipt:** `opr-5cebeeab4ed118f9` (`.omega/proof-receipts.json`)
- **Detail:** Session s1 was revoked but resurrected with token=tok_fresh (version=2)
```text
[refreshSessionToken] Interleaving trace (4 seams):
  Task A: getSession:s1 -> setSession:s1
  Task B: getSession:s1 -> setSession:s1
```

### `race:reserveReleaseInventory:lost_update` — `reserveReleaseInventory` (PATCHED_UNVERIFIED)
- **Broken invariant:** `inventory_conservation`
- **Deterministic seed:** `1000`
- **Repro test:** `tests/repro/race_reserveReleaseInventory_lost_update.test.ts`
- **Patch diff:** `.omega/patches/reservereleaseinventory-1000.patch`
- **Omega Proof Receipt:** `opr-ca5d204a09d5cdb8` (`.omega/proof-receipts.json`)
- **Detail:** SKU tea conservation broken: 14 -> 21 (avail=6, holds=15)
```text
[reserveReleaseInventory] Interleaving trace (12 seams):
  Task A: getHold:h0 -> getHold:h2 -> getInventory:tea
  Task B: getHold:h1 -> getInventory:tea -> setInventory:tea
```

## 3. Captured Deterministic Races (Pending Patch)
_None pending._

## 4. Refused to Guess (Policy Ambiguities Escalated to Human)
- **race:cancelVsCaptureOrder:policy_ambiguous_dual_win** (`cancelVsCaptureOrder`): Both cancelOrder and captureOrder returned ok=true on ord1 (final=CAPTURED); cancel-wins vs capture-wins policy is undeclared
  - **Decision needed (1 line):** Declare whether `cancelOrder` or `captureOrder` wins when both race on an `AUTHORIZED` order.
  - **Failing repro preserved:** `tests/repro/race_cancelVsCaptureOrder_policy_ambiguous_dual_win.test.ts`

## 5. Overnight Obituaries (Rejected Patches & Quarantined Attempts)
- `[REFUSED_TO_GUESS]` **race:cancelVsCaptureOrder:policy_ambiguous_dual_win** (2026-12-16T22:29:45.060Z): Both cancelOrder and captureOrder returned ok=true on ord1 (final=CAPTURED); cancel-wins vs capture-wins policy is undeclared

## 6. Do Not Trust This (Known Uninstrumented Blind Spots)
- External network I/O, OS filesystem race windows outside `AsyncLedgerStore.seam()`, and third-party webhook clock skew are NOT modeled in this harness.
- Any run executed without `SONAR_TOKEN` stays at `AWAITING_LIVE_GATE` (`PATCHED_UNVERIFIED`) and is never promoted to a green SonarQube Quality Gate.
