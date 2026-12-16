import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { InterleaveLedger } from "../src/engine/ledger.js";
import { exploreSeedChunk } from "../src/engine/weaver.js";

describe("Interleave Schedule Weaver & Boot Reaper", () => {
  it("catches all 5 real async race conditions deterministically", async () => {
    const r1 = await exploreSeedChunk("debitCreditTransfer", 1000, 1050);
    const r2 = await exploreSeedChunk("reserveReleaseInventory", 1000, 1050);
    const r3 = await exploreSeedChunk("processWebhookEvent", 1000, 1050);
    const r4 = await exploreSeedChunk("refreshSessionToken", 1000, 1050);
    const r5 = await exploreSeedChunk("cancelVsCaptureOrder", 1000, 1050);

    expect(r1.discovery?.violation.signature).toContain("debitCreditTransfer");
    expect(r2.discovery?.violation.signature).toContain("reserveReleaseInventory");
    expect(r3.discovery?.violation.signature).toBe("race:processWebhookEvent:double_charge");
    expect(r4.discovery?.violation.signature).toBe("race:refreshSessionToken:stale_resurrection");
    expect(r5.discovery?.violation.policyAmbiguous).toBe(true);
  });

  it("reaps stale leases and resets interrupted RUNNING chunks without duplicating COMPLETED ones", () => {
    const dir = mkdtempSync(join(tmpdir(), "interleave-test-"));
    try {
      const ledger = new InterleaveLedger(join(dir, "runs.sqlite"));
      ledger.upsertSeedChunk({
        id: "c1",
        handler: "debitCreditTransfer",
        seedStart: 1,
        seedEnd: 10,
        status: "COMPLETED",
        schedulesTested: 10,
      });
      ledger.upsertSeedChunk({
        id: "c2",
        handler: "debitCreditTransfer",
        seedStart: 11,
        seedEnd: 20,
        status: "RUNNING",
        schedulesTested: 3,
      });
      // Inject a stale lease belonging to a non-existent PID
      (ledger as unknown as { db: { prepare: (s: string) => { run: (...a: unknown[]) => void } } }).db
        .prepare("INSERT INTO leases (lease_id, pid, pgid, worktree_path, task_key, acquired_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run("stale-1", 999999, 999999, null, "shift:demo", new Date().toISOString());

      const res = ledger.reapStaleLeases(dir);
      expect(res.reapedLeases).toBe(1);
      expect(res.resetRunningChunks).toBe(1);
      expect(ledger.listSeedChunks("COMPLETED").length).toBe(1);
      expect(ledger.listSeedChunks("PENDING").length).toBe(1);
      ledger.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
