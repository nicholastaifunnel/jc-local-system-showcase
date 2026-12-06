export interface NetProductUnitCostInput {
  lineAmountRmb: number;
  purchaseQuantity: number;
  cnyPerMyr: number;
}

/** Uses immutable PDF line facts and the order's CNY-per-MYR snapshot. */
export function calculateNetProductUnitCostMyr({
  lineAmountRmb,
  purchaseQuantity,
  cnyPerMyr,
}: NetProductUnitCostInput): number {
  if (![lineAmountRmb, purchaseQuantity, cnyPerMyr].every(Number.isFinite)) {
    throw new Error('商品成本输入必须是有限数字');
  }
  if (lineAmountRmb < 0 || purchaseQuantity <= 0 || cnyPerMyr <= 0) {
    throw new Error('商品成本输入无效');
  }
  return lineAmountRmb / purchaseQuantity / cnyPerMyr;
}

export function roundStoredProductUnitCostMyr(value: number): number {
  if (!Number.isFinite(value)) throw new Error('商品成本计算结果无效');
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
