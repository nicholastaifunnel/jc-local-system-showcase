/** Shipment-scoped receiving product code display helpers (read-only UI). */

export function shouldShowConfirmedProductCodeSummary(
  receivingStatus: string | null | undefined,
  productCode: string | null | undefined,
): boolean {
  if (receivingStatus !== 'confirmed') return false;
  return Boolean(productCode?.trim());
}

export function formatConfirmedProductCodeSummary(
  productCode: string | null | undefined,
): string {
  return (productCode ?? '').trim();
}
