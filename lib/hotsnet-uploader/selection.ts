import { productSafetyForPrepare } from './large-job-store';
import { readyItemsForPrepare } from './preflight-policy';
import type { PrepareDocument } from './types';

/** Read-only selection hints for the integrated UI; startup validates again. */
export function preparedSelectionView(prepared: PrepareDocument) {
  const prior = productSafetyForPrepare(prepared.prepareId);
  const successfulProductCodesForPrepare: string[] = [];
  const blockedProductCodesForPrepare: string[] = [];
  const eligibleProductCodes: string[] = [];
  const ready = new Set(readyItemsForPrepare(prepared.items).map((item) => item.productCode));
  for (const item of prepared.items) {
    const code = item.productCode;
    const previous = prior.get(code);
    if (previous?.status === 'SUCCESS' || previous?.status === 'MANUALLY_CONFIRMED_SUCCESS') {
      successfulProductCodesForPrepare.push(code);
    } else if (previous?.status === 'SAVED_UNVERIFIED' || previous?.saveAttempted === true) {
      blockedProductCodesForPrepare.push(code);
    } else if (ready.has(code)) {
      eligibleProductCodes.push(code);
    }
  }
  return {
    ...prepared,
    eligibleProductCodes,
    successfulProductCodesForPrepare,
    blockedProductCodesForPrepare,
  };
}
