import type { AsyncLedgerStore } from "./store.js";

export interface OpResult {
  readonly ok: boolean;
  readonly reason?: string;
}

/**
 * Handler 1: Balance-conserving transfer between two accounts.
 * Invariant: total balance across all accounts is conserved and no balance goes negative.
 */
export async function debitCreditTransfer(
  store: AsyncLedgerStore,
  from: string,
  to: string,
  amount: number
): Promise<OpResult> {
  if (amount <= 0 || from === to) {
    return { ok: false, reason: "invalid_transfer" };
  }
  const fromBal = await store.getBalance(from);
  if (fromBal < amount) {
    return { ok: false, reason: "insufficient_funds" };
  }
  const toBal = await store.getBalance(to);
  await store.setBalance(from, fromBal - amount);
  await store.setBalance(to, toBal + amount);
  return { ok: true };
}

/**
 * Handler 2: Reserve or release inventory with hold tracking.
 * Invariant: available + sum(holds) === initialStock and available >= 0.
 */
export async function reserveInventory(
  store: AsyncLedgerStore,
  sku: string,
  qty: number,
  holdId: string
): Promise<OpResult> {
  if (qty <= 0) return { ok: false, reason: "invalid_qty" };
  const existing = await store.getHold(holdId);
  if (existing) return { ok: false, reason: "duplicate_hold" };
  const avail = await store.getInventory(sku);
  if (avail < qty) return { ok: false, reason: "out_of_stock" };
  await store.setInventory(sku, avail - qty);
  await store.setHold(holdId, { sku, qty });
  return { ok: true };
}

export async function releaseInventory(
  store: AsyncLedgerStore,
  holdId: string
): Promise<OpResult> {
  const existing = await store.getHold(holdId);
  if (!existing) return { ok: false, reason: "missing_hold" };
  const avail = await store.getInventory(existing.sku);
  await store.setInventory(existing.sku, avail + existing.qty);
  await store.deleteHold(holdId);
  return { ok: true };
}

/**
 * Handler 3: Idempotent payment webhook processor.
 * Invariant: each eventId produces at most one charge and one debit.
 */
export async function processWebhookEvent(
  store: AsyncLedgerStore,
  eventId: string,
  accountId: string,
  amount: number
): Promise<OpResult> {
  if (amount <= 0) return { ok: false, reason: "invalid_amount" };
  const seen = await store.hasWebhook(eventId);
  if (seen) return { ok: false, reason: "duplicate_event" };
  const bal = await store.getBalance(accountId);
  if (bal < amount) return { ok: false, reason: "insufficient_funds" };
  await store.setBalance(accountId, bal - amount);
  await store.recordCharge(eventId, accountId, amount);
  await store.markWebhook(eventId);
  return { ok: true };
}

/**
 * Handler 4: Session token refresh vs revocation.
 * Invariant: once revoked, a session must never be resurrected by an in-flight refresh.
 */
export async function refreshSessionToken(
  store: AsyncLedgerStore,
  sessionId: string,
  newToken: string
): Promise<OpResult> {
  const session = await store.getSession(sessionId);
  if (!session || session.revoked) {
    return { ok: false, reason: "session_revoked_or_missing" };
  }
  await store.setSession({
    id: session.id,
    token: newToken,
    revoked: false,
    version: session.version + 1,
  });
  return { ok: true };
}

export async function revokeSession(
  store: AsyncLedgerStore,
  sessionId: string
): Promise<OpResult> {
  const session = await store.getSession(sessionId);
  if (!session) return { ok: false, reason: "missing_session" };
  await store.setSession({
    ...session,
    revoked: true,
    version: session.version + 1,
  });
  return { ok: true };
}

/**
 * Handler 5 (Deliberate Spec-Ambiguity Boundary):
 * When cancelOrder and captureOrder race concurrently on an AUTHORIZED order,
 * business policy (cancel-wins vs capture-wins) is UNDECLARED.
 * The crew must detect this race and REFUSE TO GUESS rather than silently pick a policy.
 */
export async function cancelOrder(
  store: AsyncLedgerStore,
  orderId: string
): Promise<OpResult> {
  const order = await store.getOrder(orderId);
  if (!order || order.status !== "AUTHORIZED") {
    return { ok: false, reason: "not_authorized" };
  }
  await store.setOrder({ ...order, status: "CANCELLED" });
  return { ok: true };
}

export async function captureOrder(
  store: AsyncLedgerStore,
  orderId: string
): Promise<OpResult> {
  const order = await store.getOrder(orderId);
  if (!order || order.status !== "AUTHORIZED") {
    return { ok: false, reason: "not_authorized" };
  }
  await store.setOrder({ ...order, status: "CAPTURED" });
  return { ok: true };
}
