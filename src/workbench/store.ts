export type YieldHook = (label: string) => Promise<void>;

export interface SessionRecord {
  readonly id: string;
  token: string;
  revoked: boolean;
  version: number;
}

export interface OrderRecord {
  readonly id: string;
  status: "AUTHORIZED" | "CAPTURED" | "CANCELLED";
  amount: number;
}

export interface StoreSnapshot {
  balances: Record<string, number>;
  inventory: Record<string, number>;
  holds: Record<string, { sku: string; qty: number }>;
  processedWebhooks: string[];
  charges: Array<{ eventId: string; accountId: string; amount: number }>;
  sessions: Record<string, SessionRecord>;
  orders: Record<string, OrderRecord>;
}

/**
 * Instrumented async in-memory store with deterministic yield seams.
 * Under normal execution each seam is a single microtask; under Interleave's
 * fast-check scheduler, every seam is an arbitrary interleaving point.
 */
export class AsyncLedgerStore {
  private readonly balances = new Map<string, number>();
  private readonly inventory = new Map<string, number>();
  private readonly holds = new Map<string, { sku: string; qty: number }>();
  private readonly processedWebhooks = new Set<string>();
  private readonly charges: Array<{ eventId: string; accountId: string; amount: number }> = [];
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly orders = new Map<string, OrderRecord>();
  private readonly locks = new Map<string, Promise<void>>();
  private readonly yieldHook: YieldHook;

  constructor(initial?: Partial<StoreSnapshot>, yieldHook?: YieldHook) {
    this.yieldHook = yieldHook ?? (async () => { await Promise.resolve(); });
    if (initial?.balances) {
      for (const [k, v] of Object.entries(initial.balances)) this.balances.set(k, v);
    }
    if (initial?.inventory) {
      for (const [k, v] of Object.entries(initial.inventory)) this.inventory.set(k, v);
    }
    if (initial?.holds) {
      for (const [k, v] of Object.entries(initial.holds)) this.holds.set(k, { ...v });
    }
    if (initial?.processedWebhooks) {
      for (const id of initial.processedWebhooks) this.processedWebhooks.add(id);
    }
    if (initial?.charges) {
      for (const c of initial.charges) this.charges.push({ ...c });
    }
    if (initial?.sessions) {
      for (const [k, v] of Object.entries(initial.sessions)) this.sessions.set(k, { ...v });
    }
    if (initial?.orders) {
      for (const [k, v] of Object.entries(initial.orders)) this.orders.set(k, { ...v });
    }
  }

  async seam(label: string): Promise<void> {
    await this.yieldHook(label);
  }

  /**
   * Key-scoped async mutex helper available for concurrency patches.
   */
  async withKeyLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => next);
    this.locks.set(key, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(key) === chained) {
        this.locks.delete(key);
      }
    }
  }

  async getBalance(accountId: string): Promise<number> {
    await this.seam(`getBalance:${accountId}`);
    return this.balances.get(accountId) ?? 0;
  }

  async setBalance(accountId: string, amount: number): Promise<void> {
    await this.seam(`setBalance:${accountId}`);
    this.balances.set(accountId, amount);
  }

  async getInventory(sku: string): Promise<number> {
    await this.seam(`getInventory:${sku}`);
    return this.inventory.get(sku) ?? 0;
  }

  async setInventory(sku: string, qty: number): Promise<void> {
    await this.seam(`setInventory:${sku}`);
    this.inventory.set(sku, qty);
  }

  async getHold(holdId: string): Promise<{ sku: string; qty: number } | undefined> {
    await this.seam(`getHold:${holdId}`);
    const h = this.holds.get(holdId);
    return h ? { ...h } : undefined;
  }

  async setHold(holdId: string, hold: { sku: string; qty: number }): Promise<void> {
    await this.seam(`setHold:${holdId}`);
    this.holds.set(holdId, { ...hold });
  }

  async deleteHold(holdId: string): Promise<void> {
    await this.seam(`deleteHold:${holdId}`);
    this.holds.delete(holdId);
  }

  async hasWebhook(eventId: string): Promise<boolean> {
    await this.seam(`hasWebhook:${eventId}`);
    return this.processedWebhooks.has(eventId);
  }

  async markWebhook(eventId: string): Promise<void> {
    await this.seam(`markWebhook:${eventId}`);
    this.processedWebhooks.add(eventId);
  }

  async recordCharge(eventId: string, accountId: string, amount: number): Promise<void> {
    await this.seam(`recordCharge:${eventId}`);
    this.charges.push({ eventId, accountId, amount });
  }

  async getSession(sessionId: string): Promise<SessionRecord | undefined> {
    await this.seam(`getSession:${sessionId}`);
    const s = this.sessions.get(sessionId);
    return s ? { ...s } : undefined;
  }

  async setSession(session: SessionRecord): Promise<void> {
    await this.seam(`setSession:${session.id}`);
    this.sessions.set(session.id, { ...session });
  }

  async getOrder(orderId: string): Promise<OrderRecord | undefined> {
    await this.seam(`getOrder:${orderId}`);
    const o = this.orders.get(orderId);
    return o ? { ...o } : undefined;
  }

  async setOrder(order: OrderRecord): Promise<void> {
    await this.seam(`setOrder:${order.id}`);
    this.orders.set(order.id, { ...order });
  }

  snapshot(): StoreSnapshot {
    const balances: Record<string, number> = {};
    for (const [k, v] of this.balances.entries()) balances[k] = v;
    const inventory: Record<string, number> = {};
    for (const [k, v] of this.inventory.entries()) inventory[k] = v;
    const holds: Record<string, { sku: string; qty: number }> = {};
    for (const [k, v] of this.holds.entries()) holds[k] = { ...v };
    const sessions: Record<string, SessionRecord> = {};
    for (const [k, v] of this.sessions.entries()) sessions[k] = { ...v };
    const orders: Record<string, OrderRecord> = {};
    for (const [k, v] of this.orders.entries()) orders[k] = { ...v };
    return {
      balances,
      inventory,
      holds,
      processedWebhooks: [...this.processedWebhooks].sort((a, b) => a.localeCompare(b)),
      charges: this.charges.map((c) => ({ ...c })),
      sessions,
      orders,
    };
  }
}
