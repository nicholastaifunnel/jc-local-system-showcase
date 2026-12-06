import { normalizeOrderNo } from './tracking';

/**
 * Process-local locks so concurrent import/repair requests for the same 1688
 * order number cannot both pass pre-checks and write. DB transactions still
 * re-check completion facts under BEGIN IMMEDIATE.
 */
const held = new Map<string, string>();

export class OrderImportLockError extends Error {
  readonly orderNo: string;
  readonly owner: string;

  constructor(orderNo: string, owner: string) {
    super(`ORDER_ALREADY_IMPORTED: order ${orderNo} is locked by ${owner}`);
    this.name = 'OrderImportLockError';
    this.orderNo = orderNo;
    this.owner = owner;
  }
}

export function withOrderImportLocks<T>(
  orderNos: string[],
  owner: 'import' | 'repair',
  fn: () => T,
): T {
  const keys = [...new Set(orderNos.map((value) => normalizeOrderNo(String(value ?? ''))).filter(Boolean))];
  const acquired: string[] = [];
  try {
    for (const key of keys) {
      const existing = held.get(key);
      if (existing) throw new OrderImportLockError(key, existing);
      held.set(key, owner);
      acquired.push(key);
    }
    return fn();
  } finally {
    for (const key of acquired) {
      if (held.get(key) === owner) held.delete(key);
    }
  }
}

export async function withOrderImportLocksAsync<T>(
  orderNos: string[],
  owner: 'import' | 'repair',
  fn: () => Promise<T>,
): Promise<T> {
  const keys = [...new Set(orderNos.map((value) => normalizeOrderNo(String(value ?? ''))).filter(Boolean))];
  const acquired: string[] = [];
  try {
    for (const key of keys) {
      const existing = held.get(key);
      if (existing) throw new OrderImportLockError(key, existing);
      held.set(key, owner);
      acquired.push(key);
    }
    return await fn();
  } finally {
    for (const key of acquired) {
      if (held.get(key) === owner) held.delete(key);
    }
  }
}

/** Test helper only. */
export function resetOrderImportLocksForTests(): void {
  held.clear();
}
