import type { StoredOrder } from './database.js';
import { parseOrderTime } from './core.js';
import type { CollectionQueueEntry, OrderSummary } from './types.js';

export interface OneOrderCandidateEvidence {
  stored: StoredOrder | null;
  successfulManifest: boolean;
  verifiedStaging: boolean;
}

export type OneOrderExclusionReason =
  | 'STATUS_NOT_ELIGIBLE'
  | 'MANUALLY_IGNORED'
  | 'LEGACY_IMPORTED'
  | 'SYSTEM_ORDER_ALLOCATED'
  | 'COLLECTOR_COMPLETE'
  | 'SUCCESSFUL_MANIFEST'
  | 'VERIFIED_STAGING';

const ELIGIBLE = new Set(['READY_TO_COLLECT', 'COMPLETED', 'WAITING_REVIEW']);

export function oneOrderExclusionReason(
  candidate: OrderSummary,
  evidence: OneOrderCandidateEvidence
): OneOrderExclusionReason | null {
  if (!ELIGIBLE.has(candidate.normalizedStatus)) return 'STATUS_NOT_ELIGIBLE';
  if (evidence.stored?.manual_ignored) return 'MANUALLY_IGNORED';
  if (evidence.stored?.handled_status === 'LEGACY_IMPORTED') return 'LEGACY_IMPORTED';
  if (evidence.stored?.system_order_number != null) return 'SYSTEM_ORDER_ALLOCATED';
  if (evidence.stored?.complete || evidence.stored?.collection_status === 'COLLECTED_COMPLETE') {
    return 'COLLECTOR_COMPLETE';
  }
  if (evidence.successfulManifest) return 'SUCCESSFUL_MANIFEST';
  if (evidence.verifiedStaging) return 'VERIFIED_STAGING';
  return null;
}

function compareStableSource(left: OrderSummary, right: OrderSummary): number {
  if (left.sourcePage != null && right.sourcePage != null && left.sourcePage !== right.sourcePage) {
    return left.sourcePage - right.sourcePage;
  }
  if (
    left.sourceCardIndex != null &&
    right.sourceCardIndex != null &&
    left.sourceCardIndex !== right.sourceCardIndex
  ) {
    return right.sourceCardIndex - left.sourceCardIndex;
  }
  return left.orderNumber.localeCompare(right.orderNumber);
}

export function sortCollectionCandidatesOldestFirst(candidates: OrderSummary[]): OrderSummary[] {
  return [...candidates]
    .filter((candidate) => parseOrderTime(candidate.orderTime) != null)
    .sort((left, right) => {
      const leftTime = parseOrderTime(left.orderTime)!.getTime();
      const rightTime = parseOrderTime(right.orderTime)!.getTime();
      return leftTime - rightTime || compareStableSource(left, right);
    });
}

export function buildCollectionQueue(candidates: OrderSummary[]): CollectionQueueEntry[] {
  return sortCollectionCandidatesOldestFirst(candidates).map((candidate, index) => ({
    ...candidate,
    queuePosition: index + 1
  }));
}

export function sortOneOrderCandidates(candidates: OrderSummary[]): OrderSummary[] {
  return sortCollectionCandidatesOldestFirst(candidates);
}
