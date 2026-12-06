import {
  splitProduct as splitProductCore,
  createBundle as createBundleCore,
  type SplitChildInput,
  type BundleComponentInput,
} from './product-transformation';

export type { OperationScope, SplitChildInput, BundleComponentInput } from './product-transformation';
export { assertNoConfirmedForBundle } from './product-transformation';

/** @deprecated use SplitInput from product-transformation with scope */
export interface SplitInput {
  parentProductId: number;
  children: SplitChildInput[];
}

/** @deprecated use BundleInput from product-transformation with scope */
export interface BundleInput {
  shortName?: string;
  bundleQuantity: number;
  components: BundleComponentInput[];
  notes?: string;
}

export function splitProduct(input: SplitInput): number[] {
  return splitProductCore({
    ...input,
    scope: 'global_product_transformation',
  });
}

export function createBundle(input: BundleInput): number {
  return createBundleCore({
    ...input,
    scope: 'global_product_transformation',
  });
}
