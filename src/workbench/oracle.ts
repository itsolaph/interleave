import type { StoreSnapshot } from "./store.js";

export interface InvariantViolation {
  readonly handler: string;
  readonly invariant: string;
  readonly signature: string;
  readonly detail: string;
  readonly policyAmbiguous: boolean;
}

export function checkTransferInvariants(
  before: StoreSnapshot,
  after: StoreSnapshot
): InvariantViolation | null {
  const sumBefore = Object.values(before.balances).reduce((a, b) => a + b, 0);
  const sumAfter = Object.values(after.balances).reduce((a, b) => a + b, 0);
  for (const [acct, bal] of Object.entries(after.balances)) {
    if (bal < 0) {
      return {
        handler: "debitCreditTransfer",
        invariant: "non_negative_balance",
        signature: "race:debitCreditTransfer:overdraft",
        detail: `Account ${acct} overdrafted to ${bal} (total ${sumBefore} -> ${sumAfter})`,
        policyAmbiguous: false,
      };
    }
  }
  if (sumBefore !== sumAfter) {
    return {
      handler: "debitCreditTransfer",
      invariant: "balance_conservation",
      signature: "race:debitCreditTransfer:lost_update",
      detail: `Balance conservation broken: total ${sumBefore} -> ${sumAfter}`,
      policyAmbiguous: false,
    };
  }
  return null;
}

export function checkInventoryInvariants(
  before: StoreSnapshot,
  after: StoreSnapshot,
  sku: string
): InvariantViolation | null {
  const holdsBefore = Object.values(before.holds)
    .filter((h) => h.sku === sku)
    .reduce((a, h) => a + h.qty, 0);
  const holdsAfter = Object.values(after.holds)
    .filter((h) => h.sku === sku)
    .reduce((a, h) => a + h.qty, 0);
  const totalBefore = (before.inventory[sku] ?? 0) + holdsBefore;
  const totalAfter = (after.inventory[sku] ?? 0) + holdsAfter;
  if ((after.inventory[sku] ?? 0) < 0) {
    return {
      handler: "reserveReleaseInventory",
      invariant: "no_oversell",
      signature: "race:reserveReleaseInventory:oversell",
      detail: `SKU ${sku} oversold: available=${after.inventory[sku]}`,
      policyAmbiguous: false,
    };
  }
  if (totalBefore !== totalAfter) {
    return {
      handler: "reserveReleaseInventory",
      invariant: "inventory_conservation",
      signature: "race:reserveReleaseInventory:lost_update",
      detail: `SKU ${sku} conservation broken: ${totalBefore} -> ${totalAfter} (avail=${after.inventory[sku]}, holds=${holdsAfter})`,
      policyAmbiguous: false,
    };
  }
  return null;
}

export function checkWebhookInvariants(after: StoreSnapshot): InvariantViolation | null {
  const counts = new Map<string, number>();
  for (const c of after.charges) {
    counts.set(c.eventId, (counts.get(c.eventId) ?? 0) + 1);
  }
  for (const [eventId, count] of counts.entries()) {
    if (count > 1) {
      return {
        handler: "processWebhookEvent",
        invariant: "idempotent_webhook_charge",
        signature: "race:processWebhookEvent:double_charge",
        detail: `Webhook ${eventId} charged ${count} times under concurrent retry`,
        policyAmbiguous: false,
      };
    }
  }
  return null;
}

export function checkSessionInvariants(
  revokeSucceeded: boolean,
  after: StoreSnapshot,
  sessionId: string
): InvariantViolation | null {
  const sess = after.sessions[sessionId];
  if (revokeSucceeded && sess && !sess.revoked) {
    return {
      handler: "refreshSessionToken",
      invariant: "revocation_irreversible",
      signature: "race:refreshSessionToken:stale_resurrection",
      detail: `Session ${sessionId} was revoked but resurrected with token=${sess.token} (version=${sess.version})`,
      policyAmbiguous: false,
    };
  }
  return null;
}

export function checkOrderPolicyInvariants(
  cancelOk: boolean,
  captureOk: boolean,
  after: StoreSnapshot,
  orderId: string
): InvariantViolation | null {
  if (cancelOk && captureOk) {
    return {
      handler: "cancelVsCaptureOrder",
      invariant: "single_terminal_transition_policy",
      signature: "race:cancelVsCaptureOrder:policy_ambiguous_dual_win",
      detail: `Both cancelOrder and captureOrder returned ok=true on ${orderId} (final=${after.orders[orderId]?.status}); cancel-wins vs capture-wins policy is undeclared`,
      policyAmbiguous: true,
    };
  }
  return null;
}
