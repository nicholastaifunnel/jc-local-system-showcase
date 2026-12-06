export interface BundleQuantityComponent {
  availableQuantity: number;
  unitsPerBundle: number;
}

/** Returns the largest whole number of bundles that can be formed. */
export function calculateMaxBundleQuantity(components: BundleQuantityComponent[]): number {
  if (components.length === 0) return 0;

  const capacities = components.map(({ availableQuantity, unitsPerBundle }) => {
    if (!Number.isFinite(availableQuantity) || !Number.isFinite(unitsPerBundle) || unitsPerBundle <= 0) {
      return 0;
    }
    return Math.max(0, Math.floor(availableQuantity / unitsPerBundle));
  });

  return Math.min(...capacities);
}
