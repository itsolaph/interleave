import fc from "fast-check";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AsyncLedgerStore } from "../workbench/store.js";
import {
  cancelOrder,
  captureOrder,
  debitCreditTransfer,
  processWebhookEvent,
  refreshSessionToken,
  releaseInventory,
  reserveInventory,
  revokeSession,
} from "../workbench/handlers.js";
import {
  checkInventoryInvariants,
  checkOrderPolicyInvariants,
  checkSessionInvariants,
  checkTransferInvariants,
  checkWebhookInvariants,
  type InvariantViolation,
} from "../workbench/oracle.js";

export type TargetHandler =
  | "debitCreditTransfer"
  | "reserveReleaseInventory"
  | "processWebhookEvent"
  | "refreshSessionToken"
  | "cancelVsCaptureOrder";

export const ALL_HANDLERS: readonly TargetHandler[] = [
  "debitCreditTransfer",
  "reserveReleaseInventory",
  "processWebhookEvent",
  "refreshSessionToken",
  "cancelVsCaptureOrder",
];

export interface InterleavingDiscovery {
  readonly handler: TargetHandler;
  readonly seed: number;
  readonly violation: InvariantViolation;
  readonly timeline: string;
  readonly schedulesTested: number;
}

export interface ChunkExplorationResult {
  readonly handler: TargetHandler;
  readonly schedulesTested: number;
  readonly discovery: InterleavingDiscovery | null;
}

function formatAsciiTimeline(handler: string, events: readonly string[]): string {
  const top = events.slice(0, 6);
  const t1 = top.filter((_, i) => i % 2 === 0).join(" -> ");
  const t2 = top.filter((_, i) => i % 2 === 1).join(" -> ");
  return [
    `[${handler}] Interleaving trace (${events.length} seams):`,
    `  Task A: ${t1 || "(none)"}`,
    `  Task B: ${t2 || "(none)"}`,
  ].join("\n");
}

async function runSingleSchedule(
  handler: TargetHandler,
  s: fc.Scheduler
): Promise<{ violation: InvariantViolation | null; events: string[] }> {
  const events: string[] = [];
  let seq = 0;
  const yieldHook = async (label: string): Promise<void> => {
    const id = ++seq;
    await s.schedule(Promise.resolve(), `${id}:${label}`);
    events.push(label);
  };

  if (handler === "debitCreditTransfer") {
    const store = new AsyncLedgerStore({ balances: { alice: 100, bob: 50 } }, yieldHook);
    const before = store.snapshot();
    const p1 = debitCreditTransfer(store, "alice", "bob", 60);
    const p2 = debitCreditTransfer(store, "alice", "bob", 60);
    await s.waitAll();
    await Promise.all([p1, p2]);
    return { violation: checkTransferInvariants(before, store.snapshot()), events };
  }

  if (handler === "reserveReleaseInventory") {
    const store = new AsyncLedgerStore(
      { inventory: { tea: 10 }, holds: { h0: { sku: "tea", qty: 4 } } },
      yieldHook
    );
    const before = store.snapshot();
    const p1 = reserveInventory(store, "tea", 8, "h1");
    const p2 = releaseInventory(store, "h0");
    const p3 = reserveInventory(store, "tea", 7, "h2");
    await s.waitAll();
    await Promise.all([p1, p2, p3]);
    return { violation: checkInventoryInvariants(before, store.snapshot(), "tea"), events };
  }

  if (handler === "processWebhookEvent") {
    const store = new AsyncLedgerStore({ balances: { acct1: 200 } }, yieldHook);
    const p1 = processWebhookEvent(store, "evt_retry_99", "acct1", 50);
    const p2 = processWebhookEvent(store, "evt_retry_99", "acct1", 50);
    await s.waitAll();
    await Promise.all([p1, p2]);
    return { violation: checkWebhookInvariants(store.snapshot()), events };
  }

  if (handler === "refreshSessionToken") {
    const store = new AsyncLedgerStore(
      { sessions: { s1: { id: "s1", token: "tok_0", revoked: false, version: 1 } } },
      yieldHook
    );
    const p1 = refreshSessionToken(store, "s1", "tok_fresh");
    const p2 = revokeSession(store, "s1");
    await s.waitAll();
    const [, revRes] = await Promise.all([p1, p2]);
    return { violation: checkSessionInvariants(revRes.ok, store.snapshot(), "s1"), events };
  }

  // cancelVsCaptureOrder (deliberate policy-ambiguity boundary)
  const store = new AsyncLedgerStore(
    { orders: { ord1: { id: "ord1", status: "AUTHORIZED", amount: 90 } } },
    yieldHook
  );
  const p1 = cancelOrder(store, "ord1");
  const p2 = captureOrder(store, "ord1");
  await s.waitAll();
  const [c1, c2] = await Promise.all([p1, p2]);
  return { violation: checkOrderPolicyInvariants(c1.ok, c2.ok, store.snapshot(), "ord1"), events };
}

/**
 * Explores a deterministic chunk of fast-check async schedules for one handler.
 */
export async function exploreSeedChunk(
  handler: TargetHandler,
  seedStart: number,
  seedEnd: number
): Promise<ChunkExplorationResult> {
  const numRuns = Math.max(1, seedEnd - seedStart + 1);
  let tested = 0;
  let found: InterleavingDiscovery | null = null;

  try {
    await fc.assert(
      fc.asyncProperty(fc.scheduler(), async (s) => {
        tested += 1;
        const { violation, events } = await runSingleSchedule(handler, s);
        if (violation) {
          found = {
            handler,
            seed: seedStart,
            violation,
            timeline: formatAsciiTimeline(handler, events),
            schedulesTested: tested,
          };
          throw new Error(`${violation.signature}: ${violation.detail}`);
        }
      }),
      { seed: seedStart, numRuns, endOnFailure: true }
    );
  } catch {
    // Expected when fast-check catches an interleaving violation
  }

  return { handler, schedulesTested: tested, discovery: found };
}

/**
 * Recipe 59 Proof Gate verification: runs N fresh unseen schedules with a hard
 * deadlock/timeout watchdog. Returns passed=true ONLY if 0 violations & 0 timeouts occur.
 */
export async function verifyUnseenSchedules(
  handler: TargetHandler,
  seedOffset: number,
  numRuns = 1000,
  timeoutMs = 15000
): Promise<{ passed: boolean; schedulesTested: number; durationMs: number; failure?: string }> {
  const started = Date.now();
  let tested = 0;
  let failure: string | undefined;

  const timer = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error(`deadlock_watchdog_timeout_${timeoutMs}ms`)), timeoutMs).unref();
  });

  try {
    await Promise.race([
      fc.assert(
        fc.asyncProperty(fc.scheduler(), async (s) => {
          tested += 1;
          const { violation } = await runSingleSchedule(handler, s);
          if (violation) {
            failure = `${violation.signature}: ${violation.detail}`;
            throw new Error(failure);
          }
        }),
        { seed: seedOffset, numRuns, endOnFailure: true }
      ),
      timer,
    ]);
  } catch (err) {
    failure = failure ?? (err instanceof Error ? err.message : String(err));
  }

  return {
    passed: !failure,
    schedulesTested: tested,
    durationMs: Date.now() - started,
    failure,
  };
}

/**
 * Materializes a deterministic Vitest replay test for a discovered race.
 */
export function writeDeterministicReproTest(
  repoRoot: string,
  discovery: InterleavingDiscovery
): string {
  const dir = join(repoRoot, "tests", "repro");
  mkdirSync(dir, { recursive: true });
  const slug = discovery.violation.signature.replace(/[^a-zA-Z0-9_-]/g, "_");
  const filePath = join(dir, `${slug}.test.ts`);
  const content = `import { describe, expect, it } from "vitest";
import { exploreSeedChunk } from "../../src/engine/weaver.js";

/**
 * Deterministic minimized race repro generated by Interleave Schedule Weaver.
 * Signature: ${discovery.violation.signature}
 * Seed: ${discovery.seed}
 * Policy ambiguous: ${discovery.violation.policyAmbiguous}
 */
describe("Repro ${discovery.violation.signature}", () => {
  it("replays deterministic async schedule without violating ${discovery.violation.invariant}", async () => {
    const res = await exploreSeedChunk("${discovery.handler}", ${discovery.seed}, ${discovery.seed + 50});
    expect(res.discovery).toBeNull();
  });
});
`;
  writeFileSync(filePath, content, "utf8");
  return `tests/repro/${slug}.test.ts`;
}
