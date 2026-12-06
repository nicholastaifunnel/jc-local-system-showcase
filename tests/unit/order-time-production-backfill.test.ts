import { describe, expect, it } from 'vitest';
import {
  classifyCurrentOrderTime,
  validateProductionOrderTimeInput,
} from '@/lib/order-time-production-backfill';
import type { OrderTimeRecoveryDryRun } from '@/lib/order-time-recovery';

describe('production order time input validation', () => {
  it('rejects a report that is not the approved 453/0 result', () => {
    expect(() => validateProductionOrderTimeInput({
      totalRealOrders: 1,
      recoverableTotal: 1,
      blockingTotal: 0,
      status: 'READY_FOR_ORDER_TIME_BACKFILL_APPROVAL',
      rows: [],
      counts: {
        RECOVERABLE_EXACT: 1,
        DUPLICATE_PDF_COPIES_IDENTICAL: 0,
        DUPLICATE_PDF_COPIES_SAME_ORDER_TIME: 0,
        RECOVERABLE_WITH_INVALID_DUPLICATE: 0,
        MULTIPLE_PDFS_CONFLICTING_ORDER_TIME: 0,
        MULTIPLE_PDFS_ORDER_ID_CONFLICT: 0,
        MULTIPLE_PDFS_REQUIRES_REVIEW: 0,
        PDF_NOT_FOUND: 0,
        ORDER_NUMBER_MISMATCH: 0,
        ORDER_TIME_NOT_FOUND: 0,
        MULTIPLE_ORDER_TIMES: 0,
        DATE_MISMATCH: 0,
        PDF_TEXT_INVALID: 0,
        DUPLICATE_DATABASE_ORDER: 0,
        UNSUPPORTED_FORMAT: 0,
      },
    } as unknown as OrderTimeRecoveryDryRun)).toThrow('Dry Run 汇总');
  });
});

describe('production order time current value classification', () => {
  const recovered = '2026-07-18 21:28:20';

  it('updates NULL and matching date-only values', () => {
    expect(classifyCurrentOrderTime(null, recovered)).toEqual({
      status: 'UPDATED_FROM_NULL',
      conflictCode: null,
    });
    expect(classifyCurrentOrderTime('2026-07-18', recovered)).toEqual({
      status: 'UPDATED_FROM_DATE_ONLY',
      conflictCode: null,
    });
  });

  it('skips an already exact timestamp', () => {
    expect(classifyCurrentOrderTime(recovered, recovered)).toEqual({
      status: 'ALREADY_EXACT',
      conflictCode: null,
    });
  });

  it('blocks date, timestamp, and invalid-value conflicts', () => {
    expect(classifyCurrentOrderTime('2026-07-19', recovered).conflictCode)
      .toBe('ORDER_TIME_DATE_CONFLICT');
    expect(classifyCurrentOrderTime('2026-07-18 21:28:21', recovered).conflictCode)
      .toBe('ORDER_TIME_EXISTING_VALUE_CONFLICT');
    expect(classifyCurrentOrderTime('18/07/2026', recovered).conflictCode)
      .toBe('ORDER_TIME_CURRENT_VALUE_INVALID');
  });
});
