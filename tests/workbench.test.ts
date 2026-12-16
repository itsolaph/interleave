import { describe, expect, it } from "vitest";
import { AsyncLedgerStore } from "../src/workbench/store.js";
import {
  cancelOrder,
  captureOrder,
  debitCreditTransfer,
  processWebhookEvent,
  refreshSessionToken,
  releaseInventory,
  reserveInventory,
  revokeSession,
} from "../src/workbench/handlers.js";
import {
  checkInventoryInvariants,
  checkOrderPolicyInvariants,
  checkSessionInvariants,
  checkTransferInvariants,
  checkWebhookInvariants,
} from "../src/workbench/oracle.js";

describe("Workbench sequential baseline (passes single-threaded)", () => {
  it("conserves balance on sequential transfers", async () => {
    const store = new AsyncLedgerStore({ balances: { alice: 100, bob: 50 } });
    const before = store.snapshot();
    const r1 = await debitCreditTransfer(store, "alice", "bob", 60);
    const r2 = await debitCreditTransfer(store, "alice", "bob", 60);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(false);
    expect(checkTransferInvariants(before, store.snapshot())).toBeNull();
  });

  it("preserves inventory on sequential reserve and release", async () => {
    const store = new AsyncLedgerStore({ inventory: { tea: 10 } });
    const before = store.snapshot();
    expect((await reserveInventory(store, "tea", 6, "h1")).ok).toBe(true);
    expect((await reserveInventory(store, "tea", 6, "h2")).ok).toBe(false);
    expect((await releaseInventory(store, "h1")).ok).toBe(true);
    expect(checkInventoryInvariants(before, store.snapshot(), "tea")).toBeNull();
  });

  it("deduplicates sequential webhook deliveries", async () => {
    const store = new AsyncLedgerStore({ balances: { acct1: 200 } });
    expect((await processWebhookEvent(store, "evt_1", "acct1", 50)).ok).toBe(true);
    expect((await processWebhookEvent(store, "evt_1", "acct1", 50)).ok).toBe(false);
    expect(checkWebhookInvariants(store.snapshot())).toBeNull();
  });

  it("blocks refresh after sequential revoke", async () => {
    const store = new AsyncLedgerStore({
      sessions: { s1: { id: "s1", token: "tok_0", revoked: false, version: 1 } },
    });
    const rev = await revokeSession(store, "s1");
    const ref = await refreshSessionToken(store, "s1", "tok_1");
    expect(rev.ok).toBe(true);
    expect(ref.ok).toBe(false);
    expect(checkSessionInvariants(rev.ok, store.snapshot(), "s1")).toBeNull();
  });

  it("allows only one terminal state sequentially for order cancel vs capture", async () => {
    const store = new AsyncLedgerStore({
      orders: { ord1: { id: "ord1", status: "AUTHORIZED", amount: 90 } },
    });
    const c1 = await cancelOrder(store, "ord1");
    const c2 = await captureOrder(store, "ord1");
    expect(c1.ok).toBe(true);
    expect(c2.ok).toBe(false);
    expect(checkOrderPolicyInvariants(c1.ok, c2.ok, store.snapshot(), "ord1")).toBeNull();
  });
});
