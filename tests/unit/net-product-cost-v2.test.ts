import { describe, expect, it } from 'vitest';
import { calculateNetProductUnitCostMyr, roundStoredProductUnitCostMyr } from '@/lib/net-product-cost';

describe('net product cost v2', () => {
  it('uses line amount, purchase quantity, and CNY per MYR without intermediate rounding', () => {
    const raw = calculateNetProductUnitCostMyr({ lineAmountRmb: 55, purchaseQuantity: 20, cnyPerMyr: 1.6 });
    expect(raw).toBe(1.71875);
    expect(roundStoredProductUnitCostMyr(raw)).toBe(1.72);
  });

  it('rejects invalid source facts', () => {
    expect(() => calculateNetProductUnitCostMyr({ lineAmountRmb: 55, purchaseQuantity: 0, cnyPerMyr: 1.6 })).toThrow();
    expect(() => calculateNetProductUnitCostMyr({ lineAmountRmb: 55, purchaseQuantity: 20, cnyPerMyr: 0 })).toThrow();
  });
});
