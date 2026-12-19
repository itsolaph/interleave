import { describe, expect, it } from "vitest";
import { renderMorningReportHtml } from "../src/engine/chronicler-html.js";
import type { MorningReportData } from "../src/engine/chronicler.js";

function sampleData(overrides?: Partial<MorningReportData>): MorningReportData {
  return {
    generatedAt: "2026-12-17T05:15:15.980Z",
    shiftScale: "full",
    totalChunksCompleted: 1000,
    totalSchedulesTested: 2894,
    reapedStaleLeases: 1,
    duplicatedWork: 0,
    verifiedCount: 1,
    patchedUnverifiedCount: 1,
    discoveredCount: 1,
    refusedCount: 1,
    sonarGate: {
      status: "PASS",
      commitSha: "4e3db38500000000",
      ceTaskId: "task-1",
      detail: "Quality Gate PASS",
    },
    races: [
      {
        signature: "race:debitCreditTransfer:lost_update",
        handler: "debitCreditTransfer",
        invariant: "balance_conservation",
        seed: 1000,
        timeline: "[debitCreditTransfer] Interleaving trace (8 seams):\n  Task A: getBalance:alice -> getBalance:bob -> setBalance:bob\n  Task B: getBalance:alice -> getBalance:alice -> setBalance:bob",
        detail: "Balance conservation broken <script>alert(1)</script>",
        policy_ambiguous: 0,
        status: "VERIFIED",
        repro_path: "tests/repro/debit.test.ts",
        receipt_id: "opr-123",
        patch_path: ".omega/patches/debit.patch",
        updated_at: "2026-12-17T05:13:24.428Z",
      },
      {
        signature: "race:processWebhookEvent:double_charge",
        handler: "processWebhookEvent",
        invariant: "idempotent_webhook_charge",
        seed: 1000,
        timeline: "No Task lines here",
        detail: "Webhook evt_retry_99 charged twice",
        policy_ambiguous: 0,
        status: "PATCHED_UNVERIFIED",
        repro_path: null,
        receipt_id: null,
        patch_path: null,
        updated_at: "2026-12-17T05:14:00.000Z",
      },
      {
        signature: "race:refreshSessionToken:stale_resurrection",
        handler: "refreshSessionToken",
        invariant: "revocation_irreversible",
        seed: 1000,
        timeline: "  Task A: \n  Task B: getSession:s1 -> setSession:s1\n  NoColonLine",
        detail: "Revoked session resurrected",
        policy_ambiguous: 0,
        status: "DISCOVERED",
        repro_path: "tests/repro/session.test.ts",
        receipt_id: null,
        patch_path: null,
        updated_at: "2026-12-17T05:14:30.000Z",
      },
      {
        signature: "race:cancelVsCaptureOrder:policy_ambiguous_dual_win",
        handler: "cancelVsCaptureOrder",
        invariant: "order_terminal_exclusivity",
        seed: 1000,
        timeline: "",
        detail: "Ambiguous dual win",
        policy_ambiguous: 1,
        status: "REFUSED_TO_GUESS",
        repro_path: "tests/repro/cancel.test.ts",
        receipt_id: null,
        patch_path: null,
        updated_at: "2026-12-16T23:04:22.040Z",
      },
    ],
    obituaries: [
      {
        timestamp: "2026-12-16T23:04:22.040Z",
        signature: "race:cancelVsCaptureOrder:policy_ambiguous_dual_win",
        handler: "cancelVsCaptureOrder",
        reason: "Undeclared policy",
        kind: "REFUSED_TO_GUESS",
      },
    ],
    ...overrides,
  };
}

describe("renderMorningReportHtml", () => {
  it("renders verified, patched, discovered, refused, and obituary bands with escaped HTML", () => {
    const html = renderMorningReportHtml(sampleData());
    expect(html).toContain("07:00 Shift Handover");
    expect(html).toContain("opr-123");
    expect(html).toContain("alice");
    expect(html).toContain("evt");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("Refused to guess");
    expect(html).toContain("Undeclared policy");
  });

  it("handles empty races/obituaries and non-PASS SonarQube gate", () => {
    const html = renderMorningReportHtml(
      sampleData({
        races: [],
        obituaries: [],
        sonarGate: {
          status: "AWAITING_LIVE_GATE",
          commitSha: "abcdef12",
          ceTaskId: null,
          detail: "Offline replay",
        },
      }),
      "custom/hero.webp"
    );
    expect(html).toContain("No races verified yet");
    expect(html).toContain("No policy ambiguities escalated");
    expect(html).toContain("No rejected patches");
    expect(html).toContain("custom/hero.webp");
  });
});
